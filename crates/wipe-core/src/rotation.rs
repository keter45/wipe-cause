//! Rotação base por spec (`rotations/<classe>-<spec>.yaml`) e a leitura dela no log do player.
//!
//! Cada spec tem a rotação escrita (pontos principais, prioridade por árvore de herói, abertura)
//! e uma lista de checagens objetivas, cada uma de um tipo:
//!   - `proc`: o buff (ex.: Precise Shots) precisa ser gasto por um dos spenders; saiu sem
//!     spender (expirou ou foi sobrescrito) = desperdício;
//!   - `requires_buff`: em AoE (N+ alvos), estes casts precisam do buff (ex.: Trick Shots);
//!   - `downtime`: tempo sem castar estando vivo;
//!   - `cooldown`: casts de cada cooldown vs. quantos cabiam no tempo vivo;
//!   - `resource_waste`: recurso ganho acima do máximo (ex.: Maelstrom), pelo overEnergize;
//!   - `dot_uptime`: tempo com o debuff do player no alvo (ex.: Flame Shock);
//!   - `aoe_swap`: com N+ alvos, este cast deveria ser outro (ex.: Lightning Bolt -> Chain Lightning);
//!   - `after_cast`: este cast precisa vir pouco depois de outro (ex.: Demonic Tyrant com os
//!     Dreadstalkers fora).
//!   - `ally_uptime` (healer): buff do player mantido em gente da raid (ex.: Beacon of Light), pelo
//!     tempo em pelo menos um alvo ou pela média de alvos ao mesmo tempo (ex.: Atonement).
//!
//! Healer (`role: healer`) não tem prioridade nem abertura; o tempo parado dele só conta nos segundos
//! em que alguém da raid precisava de cura.
//!
//! O `RotationTracker` acompanha um player durante o pull (casts, buffs nele, quantos inimigos
//! ele acertou nos últimos segundos) e no fim devolve os achados e o aproveitamento.

use serde::{Deserialize, Serialize};
use crate::{HashMap, HashSet};
use std::collections::BTreeMap;
use std::sync::OnceLock;
use crate::i18n::Text;
use crate::tx;

include!(concat!(env!("OUT_DIR"), "/rotations.rs"));

/// Spender que sai logo depois da remoção do buff ainda conta (a ordem dos eventos varia).
const SPEND_WINDOW_MS: i64 = 400;
/// Buff removido há pouco ainda vale para o cast (o cast consome o buff antes de aparecer).
const BUFF_GRACE_MS: i64 = 500;
/// Inimigos acertados nesta janela = alvos "ativos" (para AoE).
const TARGETS_WINDOW_MS: i64 = 3000;
/// Cast com START e SUCCESS a menos disso um do outro é instantâneo (ex.: Demonbolt com Demonic Core).
const INSTANT_START_MS: i64 = 200;
/// Começo do pull sem contar tempo parado (posicionamento, pré-cast).
const START_GRACE_MS: i64 = 2000;

#[derive(Debug, Clone, Deserialize)]
pub struct Source {
    pub title: String,
    pub url: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct HeroTree {
    pub key: String,
    pub name: String,
    /// spells que só essa árvore casta, ou buffs que só ela ganha
    pub markers: Vec<u32>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Ability {
    pub id: u32,
    pub name: String,
    #[serde(default)]
    pub cast_ms: Option<i64>,
    #[serde(default)]
    pub channel_ms: Option<i64>,
    #[serde(default)]
    pub cooldown_ms: Option<i64>,
    #[serde(default)]
    pub charges: Option<u32>,
    /// casts por cooldown (ex.: Explosive Shot sai duas vezes com Unstable Trigger)
    #[serde(default)]
    pub uses_per_cooldown: Option<u32>,
    /// só existe nesta árvore de herói (o cooldown não é cobrado das outras)
    #[serde(default)]
    pub tree: Option<String>,
    /// outros ids que contam como esta habilidade (ex.: Solar e Lunar Eclipse, mesmo cooldown)
    #[serde(default)]
    pub alt_ids: Vec<u32>,
    /// talento opcional: sem nenhum cast no pull, o cooldown não é cobrado
    #[serde(default)]
    pub optional: bool,
    /// abre uma janela de burst (bursts.rs)
    #[serde(default)]
    pub burst: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BuffDef {
    pub id: u32,
    pub name: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PrioItem {
    pub spell: String,
    #[serde(default)]
    pub note: Option<Text>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct Priority {
    #[serde(default)]
    pub st: Vec<PrioItem>,
    #[serde(default)]
    pub aoe: Vec<PrioItem>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct Opener {
    pub window_ms: i64,
    /// false = basta tudo sair dentro da janela, em qualquer ordem (ex.: empilhar cooldowns)
    #[serde(default = "yes")]
    pub ordered: bool,
    /// sequência por árvore de herói
    #[serde(flatten)]
    pub by_tree: BTreeMap<String, Vec<String>>,
}

fn default_burst_ms() -> i64 {
    20_000
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
pub struct Channel {
    pub spell: String,
    pub ms: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Check {
    Proc {
        id: String,
        buff: String,
        spenders: Vec<String>,
        #[serde(default)]
        channel: Option<Channel>,
        importance: String,
        title: Text,
        tip: Text,
    },
    RequiresBuff {
        id: String,
        casts: Vec<String>,
        buff: String,
        min_targets: usize,
        /// a checagem só vale se o buff veio destes casts ao menos uma vez (o player tem o
        /// talento); vazio = sempre vale
        #[serde(default)]
        applied_by: Vec<String>,
        importance: String,
        title: Text,
        tip: Text,
    },
    Downtime {
        id: String,
        gcd_ms: i64,
        min_gap_ms: i64,
        importance: String,
        title: Text,
        tip: Text,
    },
    Cooldown {
        id: String,
        spells: Vec<String>,
        min_usage: f32,
        importance: String,
        title: Text,
        tip: Text,
    },
    ResourceWaste {
        id: String,
        /// tipo de recurso do log (0 mana, 1 rage, 3 energy, 7 soul shards, 8 astral power, 11 maelstrom...)
        power_type: u32,
        resource: String,
        /// só conta o que vem destes geradores, castados pelo player (fora os procs automáticos)
        #[serde(default)]
        from: Vec<String>,
        importance: String,
        title: Text,
        tip: Text,
    },
    DotUptime {
        id: String,
        debuff: String,
        min_uptime: f32,
        importance: String,
        title: Text,
        tip: Text,
    },
    AoeSwap {
        id: String,
        casts: Vec<String>,
        instead: Vec<String>,
        min_targets: usize,
        /// com este buff o cast continua certo (ex.: Stormkeeper no Lightning Bolt)
        #[serde(default)]
        unless_buff: Option<String>,
        importance: String,
        title: Text,
        tip: Text,
    },
    AllyUptime {
        id: String,
        aura: String,
        /// meta: fração do tempo vivo com o buff em pelo menos um da raid
        #[serde(default)]
        min_uptime: Option<f32>,
        /// meta: média de alvos com o buff ao mesmo tempo (substitui a de tempo)
        #[serde(default)]
        min_targets: Option<f32>,
        importance: String,
        title: Text,
        tip: Text,
    },
    AfterCast {
        id: String,
        casts: Vec<String>,
        /// um destes precisa ter saído nos `within_ms` anteriores (ou seguintes, com `followed_by`)
        after: Vec<String>,
        within_ms: i64,
        /// o outro cast vem depois (ex.: Vanish seguido de Garrote)
        #[serde(default)]
        followed_by: bool,
        /// só vale para quem ganhou um destes buffs no pull (o talento que pede a combinação)
        #[serde(default)]
        only_with: Vec<String>,
        /// só vale nesta árvore de herói (ex.: Apotheosis com Halo, do Archon)
        #[serde(default)]
        tree: Option<String>,
        importance: String,
        title: Text,
        tip: Text,
    },
}

#[derive(Debug, Clone, Deserialize)]
pub struct RotationSpec {
    pub spec: u32,
    pub name: String,
    pub patch: String,
    pub sources: Vec<Source>,
    pub key_points: Vec<Text>,
    /// "healer" para as specs de cura (o resto é dps)
    #[serde(default)]
    pub role: Option<String>,
    pub hero_trees: Vec<HeroTree>,
    pub abilities: BTreeMap<String, Ability>,
    pub buffs: BTreeMap<String, BuffDef>,
    #[serde(default)]
    pub priority: BTreeMap<String, Priority>,
    #[serde(default)]
    pub opener: Opener,
    pub checks: Vec<Check>,
    /// casts no log que não são o player apertando um botão (procs, pegar alma): não contam como ação
    #[serde(default)]
    pub ignore_casts: Vec<u32>,
    /// buffs que abrem uma janela de burst sem um cast no log (Void Metamorphosis da Devourer)
    #[serde(default)]
    pub burst_buffs: Vec<BuffDef>,
    /// duração da janela de burst: a do buff principal da spec
    #[serde(default = "default_burst_ms")]
    pub burst_ms: i64,
}

impl RotationSpec {
    pub fn parse(file: &str, src: &str) -> Result<Self, String> {
        let spec: RotationSpec = yaml_serde::from_str(src).map_err(|e| format!("{file}: {e}"))?;
        spec.validate().map_err(|e| format!("{file}: {e}"))?;
        Ok(spec)
    }

    /// O cast é de uma habilidade do guia (e não um proc que o log registra como cast).
    pub fn in_guide(&self, spell_id: u32) -> bool {
        !self.ignore_casts.contains(&spell_id) && self.abilities.values().any(|a| a.id == spell_id || a.alt_ids.contains(&spell_id))
    }

    /// Toda referência (prioridade, abertura, checagens) aponta para habilidade/buff declarado.
    fn validate(&self) -> Result<(), String> {
        let ability = |k: &String| if self.abilities.contains_key(k) { Ok(()) } else { Err(format!("habilidade desconhecida: {k}")) };
        let buff = |k: &String| if self.buffs.contains_key(k) { Ok(()) } else { Err(format!("buff desconhecido: {k}")) };
        for p in self.priority.values() {
            p.st.iter().chain(&p.aoe).try_for_each(|i| ability(&i.spell))?;
        }
        self.opener.by_tree.values().flatten().try_for_each(ability)?;
        for c in &self.checks {
            match c {
                Check::Proc { buff: b, spenders, channel, .. } => {
                    buff(b)?;
                    spenders.iter().try_for_each(ability)?;
                    channel.iter().try_for_each(|ch| ability(&ch.spell))?;
                }
                Check::RequiresBuff { casts, buff: b, applied_by, .. } => {
                    buff(b)?;
                    casts.iter().chain(applied_by).try_for_each(ability)?;
                }
                Check::Downtime { .. } => {}
                Check::ResourceWaste { from, .. } => from.iter().try_for_each(ability)?,
                Check::DotUptime { debuff, .. } => buff(debuff)?,
                Check::AllyUptime { aura, min_uptime, min_targets, .. } => {
                    buff(aura)?;
                    if min_uptime.is_none() && min_targets.is_none() {
                        return Err(crate::i18n::pick(format!("{aura}: ally_uptime sem min_uptime nem min_targets"), format!("{aura}: ally_uptime without min_uptime or min_targets")));
                    }
                }
                Check::AoeSwap { casts, instead, unless_buff, .. } => {
                    casts.iter().chain(instead).try_for_each(ability)?;
                    unless_buff.iter().try_for_each(buff)?;
                }
                Check::AfterCast { casts, after, only_with, tree, .. } => {
                    if let Some(k) = tree {
                        if !self.hero_trees.iter().any(|t| &t.key == k) {
                            return Err(crate::i18n::pick(format!("árvore desconhecida: {k}"), format!("unknown hero tree: {k}")));
                        }
                    }
                    casts.iter().chain(after).try_for_each(ability)?;
                    only_with.iter().try_for_each(buff)?;
                }
                Check::Cooldown { spells, .. } => {
                    for s in spells {
                        ability(s)?;
                        if self.abilities[s].cooldown_ms.is_none() {
                            return Err(crate::i18n::pick(format!("{s} sem cooldown_ms"), format!("{s} without cooldown_ms")));
                        }
                    }
                }
            }
        }
        Ok(())
    }
}

/// Rotações embutidas, por spec id.
pub struct RotationBook {
    pub specs: HashMap<u32, RotationSpec>,
    pub errors: Vec<String>,
}

impl Check {
    /// Nome do tipo como no YAML (`kind`).
    pub fn kind_name(&self) -> &'static str {
        match self {
            Check::Proc { .. } => "proc",
            Check::RequiresBuff { .. } => "requires_buff",
            Check::Downtime { .. } => "downtime",
            Check::Cooldown { .. } => "cooldown",
            Check::ResourceWaste { .. } => "resource_waste",
            Check::DotUptime { .. } => "dot_uptime",
            Check::AllyUptime { .. } => "ally_uptime",
            Check::AoeSwap { .. } => "aoe_swap",
            Check::AfterCast { .. } => "after_cast",
        }
    }
}

impl RotationBook {
    pub fn embedded() -> &'static RotationBook {
        static BOOK: OnceLock<RotationBook> = OnceLock::new();
        BOOK.get_or_init(|| {
            let mut specs = HashMap::default();
            let mut errors = Vec::new();
            for (file, src) in EMBEDDED_ROTATIONS {
                match RotationSpec::parse(file, src) {
                    Ok(s) => {
                        specs.insert(s.spec, s);
                    }
                    Err(e) => errors.push(e),
                }
            }
            // ferramenta de desenvolvimento (scripts/rotation.mjs): YAMLs de uma pasta substituem os
            // embutidos da mesma spec, para calibrar um rascunho sem recompilar
            if let Some(dir) = std::env::var_os("WIPE_ROTATIONS") {
                for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
                    let path = e.path();
                    if path.extension().is_some_and(|x| x == "yaml") {
                        let file = path.display().to_string();
                        match std::fs::read_to_string(&path).map_err(|e| format!("{file}: {e}")).and_then(|src| RotationSpec::parse(&file, &src)) {
                            Ok(s) => {
                                specs.insert(s.spec, s);
                            }
                            Err(e) => errors.push(e),
                        }
                    }
                }
            }
            RotationBook { specs, errors }
        })
    }

    pub fn get(&self, spec_id: u32) -> Option<&RotationSpec> {
        self.specs.get(&spec_id)
    }
}

// ---------------------------------------------------------------- resultado

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpellRef {
    pub spell_id: u32,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrioView {
    pub spell_id: u32,
    pub name: String,
    pub note: Option<Text>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RotationFinding {
    pub id: String,
    /// tipo da checagem (proc, downtime, dot_uptime, cooldown...): o modo solo estima o dano perdido por ele
    pub kind: &'static str,
    pub title: Text,
    pub tip: Text,
    /// "high" | "medium" | "low"
    pub importance: String,
    /// quantas vezes errou (ou spells abaixo do esperado, no de cooldown)
    pub count: u32,
    /// aproveitamento 0–1 (1 = sem erro)
    pub rate: f32,
    /// quando (ms desde o início do pull), para pular na linha do tempo / vídeo
    pub times: Vec<i64>,
    pub detail: Text,
    /// spell para o ícone
    pub spell_id: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenerResult {
    pub expected: Vec<SpellRef>,
    /// primeiros casts das habilidades da rotação, na ordem em que saíram
    pub actual: Vec<SpellRef>,
    /// itens esperados que não saíram na ordem dentro da janela
    pub missing: Vec<SpellRef>,
    pub ok: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CooldownUse {
    pub spell_id: u32,
    pub name: String,
    pub casts: u32,
    pub possible: u32,
    pub usage: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RotationResult {
    pub spec_name: String,
    pub patch: String,
    /// árvore de herói reconhecida pelos casts
    pub tree: Option<String>,
    /// aproveitamento geral 0–100 (média das checagens pelo peso da importância)
    pub score: u32,
    pub findings: Vec<RotationFinding>,
    pub opener: Option<OpenerResult>,
    pub downtime_ms: i64,
    pub active_ms: i64,
    /// trechos parados (ms do pull): os que entram no tempo parado
    pub idle: Vec<[i64; 2]>,
    pub cooldowns: Vec<CooldownUse>,
    pub key_points: Vec<Text>,
    pub priority_st: Vec<PrioView>,
    pub priority_aoe: Vec<PrioView>,
    pub sources: Vec<SpellSource>,
    /// buffs curtos que o player pôs em si mesmo (procs, janelas de cooldown), para comparar com os
    /// tops: quem gasta cada proc, quantos se perdem, o que sai junto de cada cooldown
    pub buffs: Vec<BuffTrace>,
    /// buffs no player e debuffs dele nos inimigos mantidos boa parte da luta: fração do tempo vivo
    pub uptimes: Vec<Uptime>,
    /// inimigos diferentes que o player acertou em cada trecho de TARGET_BUCKET_MS (alvo único x AoE)
    pub targets: Vec<u8>,
}

/// Um buff curto do player no pull.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuffTrace {
    pub id: u32,
    pub name: String,
    pub max_stacks: u32,
    /// cargas ganhas
    pub gains: u32,
    /// quando esteve ativo (ms do pull)
    pub spans: Vec<[i64; 2]>,
    /// cada carga perdida: [ms, spellId do cast do player logo antes (0 = nenhum: acabou sozinho)]
    pub drops: Vec<[i64; 2]>,
}

/** Buff ou debuff mantido: `kind` = "buff" (no player), "debuff" (dele, em algum inimigo) ou "ally" (dele,
em alguém da raid: Atonement, Beacon of Light, HoTs). */
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Uptime {
    pub id: u32,
    pub name: String,
    pub kind: &'static str,
    pub uptime: f32,
    /// fração das aplicações logo depois de um cast da rotação (o player controla pela rotação; o
    /// resto é equipamento, encantamento, outro player)
    pub by_rotation: f32,
    /// "ally": em quantos da raid ao mesmo tempo, em média no tempo vivo
    #[serde(skip_serializing_if = "Option::is_none")]
    pub targets: Option<f32>,
}

/// Buff do player em gente da raid: em quem está agora, tempo em pelo menos um e soma alvo × tempo.
#[derive(Clone, Default)]
struct AllyAcc {
    name: String,
    on: HashSet<String>,
    since: Option<i64>,
    total: i64,
    last_t: i64,
    target_ms: i64,
    applied: u32,
    by_rotation: u32,
    /** alvos que já tiveram o buff aplicado ou removido no pull */
    seen: HashSet<String>,
}

/// Debuff do player em algum inimigo: em quantos está agora e o tempo com ele em pelo menos um.
#[derive(Clone, Default)]
struct DebuffAcc {
    name: String,
    on: HashSet<String>,
    since: Option<i64>,
    total: i64,
    applied: u32,
    by_rotation: u32,
}

/// Aplicação até isto depois de um cast da rotação = veio dele.
const APPLIED_BY_MS: i64 = 300;

/// Trecho da contagem de alvos.
pub const TARGET_BUCKET_MS: i64 = 2000;
/// Mantido "boa parte da luta": acima disso entra em `uptimes`.
const UPTIME_MIN: f64 = 0.4;

#[derive(Clone, Default)]
struct BuffAcc {
    applied: u32,
    by_rotation: u32,
    name: String,
    stacks: u32,
    since: Option<i64>,
    max: u32,
    gains: u32,
    spans: Vec<[i64; 2]>,
    drops: Vec<[i64; 2]>,
}

/// Carga perdida até isto depois de um cast = gasta por ele.
const CONSUME_MS: i64 = 200;
/// Buff ativo mais que esta fração do pull não é proc nem janela (buff de raid, postura...).
const BUFF_MAX_UPTIME: f64 = 0.4;
const MAX_BUFFS: usize = 40;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpellSource {
    pub title: String,
    pub url: String,
}

// ---------------------------------------------------------------- acompanhamento

/// Recurso ganho pelo player num momento: `amount` já sem o desperdício (`over`).
#[derive(Clone)]
struct Energize {
    t: i64,
    power_type: u32,
    spell_id: u32,
    amount: i64,
    over: i64,
}

#[derive(Clone)]
pub(crate) struct RotationTracker {
    spec: &'static RotationSpec,
    ability_by_id: HashMap<u32, String>,
    buff_by_id: HashMap<u32, String>,
    /// (ms do pull, habilidade) de todo cast de habilidade da rotação
    casts: Vec<(i64, String)>,
    /// spells que só uma árvore casta
    markers: HashSet<u32>,
    seen_markers: HashSet<u32>,
    active: HashSet<String>,
    /// cargas atuais de cada buff (Demonic Core vai até 4)
    stacks: HashMap<String, u32>,
    /// buffs que o player ganhou em algum momento do pull
    seen_buffs: HashSet<String>,
    removed_at: HashMap<String, i64>,
    /// remoções de buff de `proc` aguardando o spender: (índice da checagem, ms)
    pending: Vec<(usize, i64)>,
    proc_total: HashMap<usize, u32>,
    proc_waste: HashMap<usize, Vec<i64>>,
    /// casts que já justificaram o gasto de uma carga: (checagem, ms do cast)
    spent_by: HashSet<(usize, i64)>,
    req_total: HashMap<usize, u32>,
    req_miss: HashMap<usize, Vec<i64>>,
    /// checagens requires_buff cujo buff já veio de um dos casts de `applied_by` (tem o talento)
    req_talent: HashSet<usize>,
    /// inimigo -> último acerto
    hits: crate::GuidMap<i64>,
    /// livre para o próximo cast a partir de (ms); None = morto
    free_at: Option<i64>,
    casting_since: Option<i64>,
    gaps: Vec<(i64, i64)>,
    dead_since: Option<i64>,
    dead_ms: i64,
    /// intervalos morto (ms do pull), para o uptime de DoT
    dead_spans: Vec<(i64, i64)>,
    /// recurso ganho e desperdiçado, por tipo de recurso
    energize: Vec<Energize>,
    /// debuff do player em cada inimigo: (debuff, inimigo) -> aplicado em
    dots_on: HashMap<(String, String), i64>,
    /// intervalos com o debuff em algum inimigo, por debuff
    dot_spans: HashMap<String, Vec<(i64, i64)>>,
    swap_total: HashMap<usize, u32>,
    swap_miss: HashMap<usize, Vec<i64>>,
    /// buffs que o player pôs em si mesmo, e os últimos casts dele (para saber quem gastou a carga)
    self_buffs: HashMap<u32, BuffAcc>,
    /// todos os debuffs do player nos inimigos (não só os do YAML), e os alvos de cada trecho
    debuffs: HashMap<u32, DebuffAcc>,
    target_buckets: HashMap<i64, crate::GuidSet>,
    recent: Vec<(i64, u32)>,
    /// buffs do player em gente da raid, por spell
    allies: HashMap<u32, AllyAcc>,
}

impl RotationTracker {
    pub fn new(spec: &'static RotationSpec) -> Self {
        RotationTracker {
            spec,
            ability_by_id: spec.abilities.iter().flat_map(|(k, a)| std::iter::once(a.id).chain(a.alt_ids.iter().copied()).map(move |id| (id, k.clone()))).collect(),
            buff_by_id: spec.buffs.iter().map(|(k, b)| (b.id, k.clone())).collect(),
            casts: Vec::new(),
            markers: spec.hero_trees.iter().flat_map(|t| t.markers.iter().copied()).collect(),
            seen_markers: HashSet::default(),
            active: HashSet::default(),
            stacks: HashMap::default(),
            seen_buffs: HashSet::default(),
            removed_at: HashMap::default(),
            pending: Vec::new(),
            proc_total: HashMap::default(),
            proc_waste: HashMap::default(),
            spent_by: HashSet::default(),
            req_total: HashMap::default(),
            req_miss: HashMap::default(),
            req_talent: HashSet::default(),
            hits: crate::GuidMap::default(),
            free_at: Some(START_GRACE_MS),
            casting_since: None,
            gaps: Vec::new(),
            dead_since: None,
            dead_ms: 0,
            dead_spans: Vec::new(),
            energize: Vec::new(),
            dots_on: HashMap::default(),
            dot_spans: HashMap::default(),
            swap_total: HashMap::default(),
            swap_miss: HashMap::default(),
            self_buffs: HashMap::default(),
            debuffs: HashMap::default(),
            target_buckets: HashMap::default(),
            recent: Vec::new(),
            allies: HashMap::default(),
        }
    }

    fn downtime_cfg(&self) -> Option<(i64, i64)> {
        self.spec.checks.iter().find_map(|c| match c {
            Check::Downtime { gcd_ms, min_gap_ms, .. } => Some((*gcd_ms, *min_gap_ms)),
            _ => None,
        })
    }

    /// Começou a agir em `t`: fecha o intervalo parado desde que ficou livre.
    fn act(&mut self, t: i64) {
        if self.dead_since.is_some() {
            return;
        }
        let Some((_, min_gap)) = self.downtime_cfg() else { return };
        if let Some(free) = self.free_at {
            if t - free >= min_gap {
                self.gaps.push((free, t));
            }
        }
    }

    pub fn on_cast_start(&mut self, t: i64, spell_id: u32) {
        self.resolve(t);
        self.act(t);
        self.casting_since = Some(t);
        let cast = self.ability_by_id.get(&spell_id).and_then(|k| self.spec.abilities[k].cast_ms).unwrap_or(1500);
        self.free_at = Some(t + cast);
    }

    pub fn on_cast(&mut self, t: i64, spell_id: u32) {
        self.resolve(t);
        if self.spec.ignore_casts.contains(&spell_id) {
            return;
        }
        if self.recent.len() >= 8 {
            self.recent.remove(0);
        }
        self.recent.push((t, spell_id));
        if self.markers.contains(&spell_id) {
            self.seen_markers.insert(spell_id);
        }
        let gcd = self.downtime_cfg().map_or(1200, |(g, _)| g);
        let key = self.ability_by_id.get(&spell_id).cloned();
        // cast com tempo de cast terminou agora; instantâneo começa (e ocupa o GCD) agora
        let started = self.casting_since.take();
        let had_start = started.is_some_and(|s| t - s <= 4000 && t - s >= INSTANT_START_MS);
        if self.dead_since.is_some() {
            // voltou (battle rez)
            if let Some(d) = self.dead_since.take() {
                self.dead_ms += t - d;
                self.dead_spans.push((d, t));
            }
        } else if !had_start {
            // sem o começo do cast (o WCL não manda o begincast): estima pelo tempo de cast da habilidade
            let cast = if started.is_none() { key.as_ref().and_then(|k| self.spec.abilities[k].cast_ms).unwrap_or(0) } else { 0 };
            self.act(t - cast);
        }
        let busy = key.as_ref().and_then(|k| self.spec.abilities[k].channel_ms).unwrap_or(if had_start { 0 } else { gcd });
        self.free_at = Some((t + busy).max(if had_start { t } else { t + gcd }));
        let Some(key) = key else { return };

        // AoE: o cast precisava do buff?
        let targets = self.targets(t);
        for (i, c) in self.spec.checks.iter().enumerate() {
            if let Check::RequiresBuff { casts, buff, min_targets, .. } = c {
                if casts.contains(&key) && targets >= *min_targets && t >= START_GRACE_MS {
                    *self.req_total.entry(i).or_default() += 1;
                    let up = self.active.contains(buff) || self.removed_at.get(buff).is_some_and(|r| t - r <= BUFF_GRACE_MS);
                    if !up {
                        self.req_miss.entry(i).or_default().push(t);
                    }
                }
            }
        }
        for (i, c) in self.spec.checks.iter().enumerate() {
            if let Check::AoeSwap { casts, instead, min_targets, unless_buff, .. } = c {
                if targets >= *min_targets && (casts.contains(&key) || instead.contains(&key)) {
                    *self.swap_total.entry(i).or_default() += 1;
                    let excused = unless_buff.as_ref().is_some_and(|b| self.active.contains(b) || self.removed_at.get(b).is_some_and(|r| t - r <= BUFF_GRACE_MS));
                    if casts.contains(&key) && !excused {
                        self.swap_miss.entry(i).or_default().push(t);
                    }
                }
            }
        }
        self.casts.push((t, key));
    }

    /// Recurso ganho pelo player: `amount` o que entrou, `over` o que passou do máximo (desperdício).
    pub fn on_energize(&mut self, t: i64, power_type: u32, spell_id: u32, amount: i64, over: i64) {
        self.energize.push(Energize { t, power_type, spell_id, amount: amount.max(0), over: over.max(0) });
    }

    /// Inimigo morreu: os debuffs do player nele acabam aqui (não vem SPELL_AURA_REMOVED).
    pub fn on_enemy_died(&mut self, t: i64, enemy: &str) {
        let ids: Vec<u32> = self.debuffs.iter().filter(|(_, d)| d.on.contains(enemy)).map(|(id, _)| *id).collect();
        for id in ids {
            self.on_enemy_debuff(t, enemy, id, "", false);
        }
        let gone: Vec<(String, String)> = self.dots_on.keys().filter(|(_, e)| e == enemy).cloned().collect();
        for k in gone {
            if let Some(since) = self.dots_on.remove(&k) {
                self.dot_spans.entry(k.0).or_default().push((since, t));
            }
        }
    }

    /// Debuff do player num inimigo (aplicado / removido).
    pub fn on_target_aura(&mut self, t: i64, enemy: &str, spell_id: u32, applied: bool) {
        let Some(debuff) = self.buff_by_id.get(&spell_id).cloned() else { return };
        let key = (debuff.clone(), enemy.to_string());
        if applied {
            self.dots_on.entry(key).or_insert(t);
        } else if let Some(since) = self.dots_on.remove(&key) {
            self.dot_spans.entry(debuff).or_default().push((since, t));
        }
    }

    /// Buff no próprio player: `stacks` = cargas depois do evento (0 = removido).
    pub fn on_aura(&mut self, t: i64, spell_id: u32, stacks: u32) {
        self.resolve(t);
        // árvore de herói reconhecida por buff (ex.: Arcane Soul no Sunfury)
        if stacks > 0 && self.markers.contains(&spell_id) {
            self.seen_markers.insert(spell_id);
        }
        let Some(buff) = self.buff_by_id.get(&spell_id).cloned() else { return };
        let before = self.stacks.get(&buff).copied().unwrap_or(0);
        if stacks == 0 {
            self.stacks.remove(&buff);
        } else {
            self.stacks.insert(buff.clone(), stacks);
        }
        if stacks > before {
            self.seen_buffs.insert(buff.clone());
            self.active.insert(buff.clone());
            for (i, c) in self.spec.checks.iter().enumerate() {
                if let Check::RequiresBuff { buff: b, applied_by, .. } = c {
                    if *b == buff && self.casts.iter().rev().take_while(|(ct, _)| t - ct <= SPEND_WINDOW_MS + 100).any(|(_, k)| applied_by.contains(k)) {
                        self.req_talent.insert(i);
                    }
                }
            }
            for (i, c) in self.spec.checks.iter().enumerate() {
                if matches!(c, Check::Proc { buff: b, .. } if *b == buff) {
                    *self.proc_total.entry(i).or_default() += stacks - before;
                }
            }
        } else if stacks < before || (stacks == 0 && before == 0) {
            if stacks == 0 {
                self.active.remove(&buff);
                self.removed_at.insert(buff.clone(), t);
            }
            // cada carga perdida precisa de um spender (removido de vez: todas as que sobravam)
            let lost = before.saturating_sub(stacks).max(1);
            for (i, c) in self.spec.checks.iter().enumerate() {
                if matches!(c, Check::Proc { buff: b, .. } if *b == buff) {
                    self.pending.extend(std::iter::repeat_n((i, t), lost as usize));
                }
            }
        }
    }

    /// Buff que o próprio player se deu: `stacks` = cargas depois do evento (0 = removido).
    pub fn on_self_aura(&mut self, t: i64, spell_id: u32, name: &str, stacks: u32) {
        let by = self.recent.iter().rev().find(|(ct, _)| (0..=CONSUME_MS).contains(&(t - ct))).map_or(0, |&(_, id)| id as i64);
        let by_rot = stacks > 0 && self.after_rotation_cast(t);
        let b = self.self_buffs.entry(spell_id).or_insert_with(|| BuffAcc { name: name.to_string(), ..Default::default() });
        if stacks > b.stacks {
            b.applied += 1;
            b.by_rotation += by_rot as u32;
            b.gains += stacks - b.stacks;
            b.since.get_or_insert(t);
        } else if stacks < b.stacks {
            for _ in 0..b.stacks - stacks {
                b.drops.push([t, by]);
            }
        }
        if stacks == 0 {
            if let Some(s) = b.since.take() {
                b.spans.push([s, t]);
            }
        }
        b.max = b.max.max(stacks);
        b.stacks = stacks;
    }

    /// Dano do player num inimigo (conta os alvos ativos para AoE).
    pub fn on_damage(&mut self, t: i64, enemy: &str) {
        match self.hits.get_mut(enemy) {
            Some(last) => *last = t,
            None => {
                self.hits.insert(enemy.to_string(), t);
            }
        }
        let bucket = self.target_buckets.entry(t.max(0) / TARGET_BUCKET_MS).or_default();
        if !bucket.contains(enemy) {
            bucket.insert(enemy.to_string());
        }
    }

    /// Algum cast de habilidade da rotação nos APPLIED_BY_MS antes de `t`?
    fn after_rotation_cast(&self, t: i64) -> bool {
        self.recent.iter().any(|&(ct, id)| (0..=APPLIED_BY_MS).contains(&(t - ct)) && self.ability_by_id.contains_key(&id))
    }

    /// Debuff do player num inimigo, qualquer um (para o uptime do que ele mantém).
    pub fn on_enemy_debuff(&mut self, t: i64, enemy: &str, spell_id: u32, name: &str, applied: bool) {
        let by_rot = applied && self.after_rotation_cast(t);
        let d = self.debuffs.entry(spell_id).or_insert_with(|| DebuffAcc { name: name.to_string(), ..Default::default() });
        if applied {
            d.applied += 1;
            d.by_rotation += by_rot as u32;
            if d.on.insert(enemy.to_string()) && d.on.len() == 1 {
                d.since = Some(t);
            }
        } else if d.on.remove(enemy) && d.on.is_empty() {
            if let Some(s) = d.since.take() {
                d.total += t - s;
            }
        }
    }

    /// Buff do player em alguém da raid (aplicado / removido). Nele mesmo só conta o que o YAML declara
    /// (Lifebloom do Everbloom fica no próprio druid); o resto (runas, procs) já está em `buffs`.
    pub fn on_ally_aura(&mut self, t: i64, target: &str, spell_id: u32, name: &str, applied: bool, on_self: bool) {
        if on_self && !self.buff_by_id.contains_key(&spell_id) {
            return;
        }
        let by_rot = applied && self.after_rotation_cast(t);
        let a = self.allies.entry(spell_id).or_insert_with(|| AllyAcc { name: name.to_string(), last_t: t, ..Default::default() });
        a.target_ms += a.on.len() as i64 * (t - a.last_t).max(0);
        a.last_t = t;
        let first = a.seen.insert(target.to_string());
        if applied {
            a.applied += 1;
            a.by_rotation += by_rot as u32;
            if a.on.insert(target.to_string()) && a.on.len() == 1 {
                a.since = Some(t);
            }
        } else if a.on.remove(target) {
            if a.on.is_empty() {
                if let Some(s) = a.since.take() {
                    a.total += t - s;
                }
            }
        } else if first {
            // removido sem ter sido aplicado no pull: estava ativo desde antes do pull (Atonement,
            // Lifebloom e Rejuvenation pré-aplicados). Os trechos fechados até aqui cabem em [0, t].
            a.target_ms += t;
            match a.since {
                Some(_) => {
                    a.total = 0;
                    a.since = Some(0);
                }
                None => a.total = t,
            }
        }
    }

    pub fn on_death(&mut self, t: i64) {
        self.resolve(t);
        self.dead_since.get_or_insert(t);
        self.free_at = None;
        self.casting_since = None;
    }

    fn targets(&self, t: i64) -> usize {
        self.hits.values().filter(|&&h| t - h <= TARGETS_WINDOW_MS).count()
    }

    /// Classifica as remoções de proc que já passaram da janela do spender.
    fn resolve(&mut self, now: i64) {
        let mut keep = Vec::new();
        for (i, t) in std::mem::take(&mut self.pending) {
            if now - t <= SPEND_WINDOW_MS {
                keep.push((i, t));
                continue;
            }
            self.classify(i, t);
        }
        self.pending = keep;
    }

    fn classify(&mut self, i: usize, t: i64) {
        let Check::Proc { spenders, channel, .. } = &self.spec.checks[i] else { return };
        // cada cast de spender gasta uma carga só
        let cast = self.casts.iter().find(|(ct, k)| (ct - t).abs() <= SPEND_WINDOW_MS && spenders.contains(k) && !self.spent_by.contains(&(i, *ct))).map(|(ct, _)| *ct);
        if let Some(ct) = cast {
            self.spent_by.insert((i, ct));
        }
        let spent = cast.is_some() || channel.as_ref().is_some_and(|ch| self.casts.iter().any(|(ct, k)| *k == ch.spell && t >= *ct && t - ct <= ch.ms));
        if !spent {
            self.proc_waste.entry(i).or_default().push(t);
        }
    }

/// `raid_active[s]`: alguém da raid acertou um inimigo no segundo `s` do pull. Segundo em que
    /// ninguém acertava nada (intermissão, boss inatacável) não conta como tempo parado.
    pub fn finish(mut self, end_ms: i64, raid_active: &[bool]) -> RotationResult {
        // tempo parado só nos segundos em que a raid estava batendo
        let active_s = |s: i64| raid_active.get(s.max(0) as usize).copied().unwrap_or(false);
        self.gaps = std::mem::take(&mut self.gaps)
            .into_iter()
            .flat_map(|(a, b)| {
                // quebra o intervalo nos trechos com a raid ativa
                let mut parts = Vec::new();
                let mut start: Option<i64> = None;
                let mut t = a;
                while t < b {
                    let next = ((t / 1000) + 1) * 1000;
                    let end = next.min(b);
                    if active_s(t / 1000) {
                        start.get_or_insert(t);
                    } else if let Some(s0) = start.take() {
                        parts.push((s0, t));
                    }
                    t = end;
                }
                if let Some(s0) = start {
                    parts.push((s0, b));
                }
                parts
            })
            .filter(|(a, b)| b - a >= self.downtime_cfg().map_or(0, |(_, m)| m))
            .collect();
        for (i, t) in std::mem::take(&mut self.pending) {
            self.classify(i, t);
        }
        if let Some(d) = self.dead_since.take() {
            self.dead_ms += end_ms - d;
            self.dead_spans.push((d, end_ms));
        }
        // DoTs ainda ativos no fim
        for ((debuff, _), since) in std::mem::take(&mut self.dots_on) {
            self.dot_spans.entry(debuff).or_default().push((since, end_ms));
        }
        let spec = self.spec;
        let active_ms = (end_ms - START_GRACE_MS - self.dead_ms).max(1);
        let tree = spec
            .hero_trees
            .iter()
            .find(|t| t.markers.iter().any(|m| self.seen_markers.contains(m)))
            // sem marcador visto: a árvore sem marcador (a que se reconhece por não ter as outras)
            .or_else(|| spec.hero_trees.iter().find(|t| t.markers.is_empty()))
            .or_else(|| spec.hero_trees.first());
        let view = |items: &[PrioItem]| -> Vec<PrioView> {
            items.iter().map(|i| PrioView { spell_id: spec.abilities[&i.spell].id, name: spec.abilities[&i.spell].name.clone(), note: i.note.clone() }).collect()
        };
        let prio = tree.and_then(|t| spec.priority.get(&t.key));

        let mut findings = Vec::new();
        let mut cooldowns = Vec::new();
        let downtime_ms: i64 = self.gaps.iter().map(|(a, b)| b - a).sum();
        for (i, c) in spec.checks.iter().enumerate() {
            match c {
                Check::Proc { id, buff, importance, title, tip, .. } => {
                    let total = self.proc_total.get(&i).copied().unwrap_or(0);
                    let waste = self.proc_waste.remove(&i).unwrap_or_default();
                    if total == 0 {
                        continue;
                    }
                    let n = waste.len() as u32;
                    findings.push(RotationFinding {
                        id: id.clone(),
                        kind: c.kind_name(),
                        title: title.clone(),
                        tip: tip.clone(),
                        importance: importance.clone(),
                        count: n,
                        rate: 1.0 - n.min(total) as f32 / total as f32,
                        times: waste,
                        detail: {
                            let b = &spec.buffs[buff].name;
                            tx!("{n} de {total} {b} sem gastar", "{n} of {total} {b} not spent")
                        },
                        spell_id: Some(spec.buffs[buff].id),
                    });
                }
                Check::RequiresBuff { id, buff, importance, title, tip, casts, applied_by, min_targets } => {
                    // sem o talento (o buff nunca veio dos casts que o colocam), não se aplica
                    if !applied_by.is_empty() && !self.req_talent.contains(&i) {
                        continue;
                    }
                    let total = self.req_total.get(&i).copied().unwrap_or(0);
                    let miss = self.req_miss.remove(&i).unwrap_or_default();
                    if total == 0 {
                        continue;
                    }
                    let n = miss.len() as u32;
                    findings.push(RotationFinding {
                        id: id.clone(),
                        kind: c.kind_name(),
                        title: title.clone(),
                        tip: tip.clone(),
                        importance: importance.clone(),
                        count: n,
                        rate: 1.0 - n as f32 / total as f32,
                        times: miss,
                        detail: {
                            let b = &spec.buffs[buff].name;
                            let (aoe_pt, aoe_en) = if *min_targets > 1 { (" em AoE", " in AoE") } else { ("", "") }; // i18n-ignore: par pt/en
                            tx!("{n} de {total} casts{aoe_pt} sem {b}", "{n} of {total} casts{aoe_en} without {b}")
                        },
                        spell_id: casts.first().map(|k| spec.abilities[k].id),
                    });
                }
                Check::Downtime { id, importance, title, tip, .. } => {
                    let mut long: Vec<&(i64, i64)> = self.gaps.iter().filter(|(a, b)| b - a >= 2000).collect();
                    long.sort_by_key(|(a, b)| std::cmp::Reverse(b - a));
                    findings.push(RotationFinding {
                        id: id.clone(),
                        kind: c.kind_name(),
                        title: title.clone(),
                        tip: tip.clone(),
                        importance: importance.clone(),
                        count: self.gaps.len() as u32,
                        rate: 1.0 - (downtime_ms as f32 / active_ms as f32).min(1.0),
                        times: long.iter().take(10).map(|(a, _)| *a).collect(),
                        detail: {
                            let (secs, pct) = (downtime_ms as f32 / 1000.0, downtime_ms as f32 / active_ms as f32 * 100.0);
                            Text::new(format!("{secs:.1} s parado ({pct:.0}% do tempo vivo)").replace('.', ","), format!("{secs:.1} s idle ({pct:.0}% of time alive)"))
                        },
                        spell_id: None,
                    });
                }
                Check::ResourceWaste { id, power_type, resource, from, importance, title, tip } => {
                    // com `from`: só o recurso dos geradores castados pelo player (o cast sai junto do ganho)
                    let counts = |e: &&Energize| {
                        e.power_type == *power_type
                            && (from.is_empty()
                                || self.ability_by_id.get(&e.spell_id).is_some_and(|k| from.contains(k) && self.casts.iter().any(|(ct, ck)| ck == k && (ct - e.t).abs() <= 100)))
                    };
                    let mine: Vec<&Energize> = self.energize.iter().filter(counts).collect();
                    let waste: i64 = mine.iter().map(|e| e.over).sum();
                    let total: i64 = mine.iter().map(|e| e.amount).sum::<i64>() + waste;
                    if total <= 0 {
                        continue;
                    }
                    let moments: Vec<(i64, i64)> = mine.iter().filter(|e| e.over > 0).map(|e| (e.t, e.over)).collect();
                    let mut worst = moments.clone();
                    worst.sort_by_key(|(_, o)| std::cmp::Reverse(*o));
                    findings.push(RotationFinding {
                        id: id.clone(),
                        kind: c.kind_name(),
                        title: title.clone(),
                        tip: tip.clone(),
                        importance: importance.clone(),
                        count: moments.len() as u32,
                        rate: 1.0 - waste as f32 / total as f32,
                        times: worst.iter().take(10).map(|(t, _)| *t).collect(),
                        detail: {
                            let pct = waste as f32 / total as f32 * 100.0;
                            let (only_pt, only_en) = if from.is_empty() { ("", "") } else { (", só nos geradores castados", ", only from cast generators") }; // i18n-ignore: par pt/en
                            tx!("{waste} de {total} {resource} desperdiçado ({pct:.0}%){only_pt}", "{waste} of {total} {resource} wasted ({pct:.0}%){only_en}")
                        },
                        spell_id: None,
                    });
                }
                Check::AllyUptime { id, aura, min_uptime, min_targets, importance, title, tip } => {
                    let b = &spec.buffs[aura];
                    let Some(a) = self.allies.get(&b.id) else { continue };
                    let alive = (end_ms - START_GRACE_MS - self.dead_ms).max(1) as f64;
                    let total = a.total + a.since.map_or(0, |s| end_ms - s);
                    let target_ms = a.target_ms + a.on.len() as i64 * (end_ms - a.last_t).max(0);
                    let (up, avg) = ((total as f64 / alive).min(1.0) as f32, (target_ms as f64 / alive) as f32);
                    let (rate, detail) = match (min_targets, min_uptime) {
                        (Some(goal), _) => ((avg / goal).min(1.0), {
                            let name = &b.name;
                            Text::new(format!("{name} em {avg:.1} da raid em média (meta {goal:.1})").replace('.', ","), format!("{name} on {avg:.1} raid members on average (goal {goal:.1})"))
                        }),
                        (None, Some(goal)) => ((up / goal).min(1.0), {
                            let (name, pct, goal) = (&b.name, up * 100.0, goal * 100.0);
                            tx!("{name} em alguém da raid {pct:.0}% do tempo (meta {goal:.0}%)", "{name} on someone {pct:.0}% of the time (goal {goal:.0}%)")
                        }),
                        (None, None) => continue,
                    };
                    findings.push(RotationFinding {
                        id: id.clone(),
                        kind: c.kind_name(),
                        title: title.clone(),
                        tip: tip.clone(),
                        importance: importance.clone(),
                        count: (rate < 1.0) as u32,
                        rate,
                        times: Vec::new(),
                        detail,
                        spell_id: Some(b.id),
                    });
                }
                Check::DotUptime { id, debuff, min_uptime, importance, title, tip } => {
                    let spans = self.dot_spans.remove(debuff).unwrap_or_default();
                    if spans.is_empty() {
                        continue;
                    }
                    // segundo a segundo: só conta vivo e com a raid batendo, depois da primeira aplicação
                    let first = spans.iter().map(|(a, _)| *a).min().unwrap_or(0);
                    let alive = |ms: i64| !self.dead_spans.iter().any(|(a, b)| ms >= *a && ms < *b);
                    let covered = |ms: i64| spans.iter().any(|(a, b)| ms >= *a && ms < *b);
                    let (mut total, mut up) = (0u32, 0u32);
                    let mut drops = Vec::new();
                    let mut was_up = true;
                    let mut s = first / 1000;
                    while s * 1000 < end_ms {
                        let ms = s * 1000 + 500;
                        if raid_active.get(s as usize).copied().unwrap_or(false) && alive(ms) {
                            total += 1;
                            let c = covered(ms);
                            if c {
                                up += 1;
                            } else if was_up {
                                drops.push(s * 1000);
                            }
                            was_up = c;
                        }
                        s += 1;
                    }
                    if total == 0 {
                        continue;
                    }
                    let rate = up as f32 / total as f32;
                    findings.push(RotationFinding {
                        id: id.clone(),
                        kind: c.kind_name(),
                        title: title.clone(),
                        tip: tip.clone(),
                        importance: importance.clone(),
                        count: if rate < *min_uptime { drops.len() as u32 } else { 0 },
                        rate,
                        times: drops.into_iter().take(10).collect(),
                        detail: {
                            let (b, up, goal) = (&spec.buffs[debuff].name, rate * 100.0, min_uptime * 100.0);
                            tx!("{b} no alvo {up:.0}% do tempo (meta {goal:.0}%)", "{b} on target {up:.0}% of the time (goal {goal:.0}%)")
                        },
                        spell_id: Some(spec.buffs[debuff].id),
                    });
                }
                Check::AoeSwap { id, casts, instead, importance, title, tip, .. } => {
                    let total = self.swap_total.get(&i).copied().unwrap_or(0);
                    let miss = self.swap_miss.remove(&i).unwrap_or_default();
                    if total == 0 {
                        continue;
                    }
                    let n = miss.len() as u32;
                    let names = |ks: &[String]| ks.iter().map(|k| spec.abilities[k].name.clone()).collect::<Vec<_>>().join("/");
                    findings.push(RotationFinding {
                        id: id.clone(),
                        kind: c.kind_name(),
                        title: title.clone(),
                        tip: tip.clone(),
                        importance: importance.clone(),
                        count: n,
                        rate: 1.0 - n as f32 / total as f32,
                        times: miss,
                        detail: {
                            let (a, b) = (names(casts), names(instead));
                            tx!("{n} {a} em AoE no lugar de {b}", "{n} {a} in AoE instead of {b}")
                        },
                        spell_id: casts.first().map(|k| spec.abilities[k].id),
                    });
                }
                Check::AfterCast { id, casts, after, within_ms, followed_by, only_with, tree: only_tree, importance, title, tip } => {
                    if !only_with.is_empty() && !only_with.iter().any(|b| self.seen_buffs.contains(b)) {
                        continue;
                    }
                    if only_tree.as_ref().is_some_and(|k| tree.is_none_or(|t| &t.key != k)) {
                        continue;
                    }
                    let mine: Vec<i64> = self.casts.iter().filter(|(_, k)| casts.contains(k)).map(|(t, _)| *t).collect();
                    if mine.is_empty() {
                        continue;
                    }
                    let miss: Vec<i64> = mine
                        .iter()
                        .copied()
                        .filter(|t| {
                            !self.casts.iter().any(|(ct, k)| {
                                let gap = if *followed_by { ct - t } else { t - ct };
                                after.contains(k) && (0..=*within_ms).contains(&gap)
                            })
                        })
                        .collect();
                    let n = miss.len() as u32;
                    let names = |ks: &[String]| ks.iter().map(|k| spec.abilities[k].name.clone()).collect::<Vec<_>>().join("/");
                    findings.push(RotationFinding {
                        id: id.clone(),
                        kind: c.kind_name(),
                        title: title.clone(),
                        tip: tip.clone(),
                        importance: importance.clone(),
                        count: n,
                        rate: 1.0 - n as f32 / mine.len() as f32,
                        times: miss,
                        detail: {
                            let (total, a, b, secs) = (mine.len(), names(casts), names(after), *within_ms as f32 / 1000.0);
                            if *followed_by {
                                tx!("{n} de {total} {a} sem {b} nos {secs}s seguintes", "{n} of {total} {a} without {b} in the next {secs}s")
                            } else {
                                tx!("{n} de {total} {a} sem {b} nos {secs}s antes", "{n} of {total} {a} without {b} in the {secs}s before")
                            }
                        },
                        spell_id: casts.first().map(|k| spec.abilities[k].id),
                    });
                }
                Check::Cooldown { id, spells, min_usage, importance, title, tip } => {
                    let mut low = Vec::new();
                    let mut rates = Vec::new();
                    for s in spells {
                        let a = &spec.abilities[s];
                        if a.tree.as_ref().is_some_and(|t| tree.is_some_and(|h| h.key != *t)) {
                            continue;
                        }
                        let cd = a.cooldown_ms.unwrap_or(1).max(1);
                        let per = a.uses_per_cooldown.unwrap_or(1);
                        let possible = (a.charges.unwrap_or(1) + (active_ms / cd) as u32) * per;
                        let casts = self.casts.iter().filter(|(_, k)| k == s).count() as u32;
                        if casts == 0 && a.optional {
                            continue;
                        }
                        let usage = (casts as f32 / possible.max(1) as f32).min(1.0);
                        rates.push(usage);
                        if usage < *min_usage {
                            low.push(format!("{} {casts}/{possible}", a.name));
                        }
                        cooldowns.push(CooldownUse { spell_id: a.id, name: a.name.clone(), casts, possible, usage });
                    }
                    findings.push(RotationFinding {
                        id: id.clone(),
                        kind: c.kind_name(),
                        title: title.clone(),
                        tip: tip.clone(),
                        importance: importance.clone(),
                        count: low.len() as u32,
                        rate: rates.iter().sum::<f32>() / rates.len().max(1) as f32,
                        times: Vec::new(),
                        detail: if low.is_empty() {
                            Text::new("todos no cooldown", "all on cooldown")
                        } else {
                            let l = low.join(", ");
                            tx!("abaixo do esperado: {l}", "below expected: {l}")
                        },
                        spell_id: None,
                    });
                }
            }
        }

        let opener = tree.and_then(|t| spec.opener.by_tree.get(&t.key)).map(|expected| {
            let firsts: Vec<&String> = self.casts.iter().filter(|(t, _)| *t <= spec.opener.window_ms).map(|(_, k)| k).collect();
            // em ordem: subsequência (cada item depois do anterior); sem ordem: cada item uma vez na janela
            let mut missing = Vec::new();
            if spec.opener.ordered {
                let mut pos = 0;
                for e in expected {
                    match firsts[pos..].iter().position(|k| *k == e) {
                        Some(p) => pos += p + 1,
                        None => missing.push(e),
                    }
                }
            } else {
                let mut left: Vec<&String> = firsts.clone();
                for e in expected {
                    match left.iter().position(|k| *k == e) {
                        Some(p) => {
                            left.remove(p);
                        }
                        None => missing.push(e),
                    }
                }
            }
            let r = |k: &String| SpellRef { spell_id: spec.abilities[k].id, name: spec.abilities[k].name.clone() };
            OpenerResult {
                expected: expected.iter().map(r).collect(),
                actual: firsts.iter().take(10).map(|k| r(k)).collect(),
                missing: missing.iter().map(|k| r(k)).collect(),
                ok: missing.is_empty(),
            }
        });

        let weight = |imp: &str| match imp {
            "high" => 3.0,
            "medium" => 2.0,
            _ => 1.0,
        };
        let (sum, w) = findings.iter().fold((0.0, 0.0), |(s, w), f| (s + f.rate * weight(&f.importance), w + weight(&f.importance)));
        // buffs curtos: fecha os ativos no fim; as cargas que caíram na morte não contam
        let deaths: Vec<i64> = self.dead_spans.iter().map(|&(d, _)| d).collect();
        let alive = (end_ms - self.dead_ms).max(1) as f64;
        let mut uptimes: Vec<Uptime> = Vec::new();
        let mut buffs: Vec<BuffTrace> = std::mem::take(&mut self.self_buffs)
            .into_iter()
            .filter_map(|(id, mut b)| {
                if let Some(s) = b.since.take() {
                    b.spans.push([s, end_ms]);
                }
                let up: i64 = b.spans.iter().map(|[a, z]| z - a).sum();
                if b.gains > 0 && up as f64 >= alive * UPTIME_MIN {
                    let by_rotation = b.by_rotation as f32 / b.applied.max(1) as f32;
                    uptimes.push(Uptime { id, name: b.name.clone(), kind: "buff", uptime: (up as f64 / alive).min(1.0) as f32, by_rotation, targets: None });
                }
                if b.gains == 0 || up as f64 > end_ms as f64 * BUFF_MAX_UPTIME {
                    return None;
                }
                b.drops.retain(|[t, _]| !deaths.iter().any(|&d| (d - 500..=d + 1000).contains(t)));
                Some(BuffTrace { id, name: b.name, max_stacks: b.max, gains: b.gains, spans: b.spans, drops: b.drops })
            })
            .collect();
        buffs.sort_by(|a, b| b.gains.cmp(&a.gains).then(a.id.cmp(&b.id)));
        buffs.truncate(MAX_BUFFS);
        for (id, mut d) in std::mem::take(&mut self.debuffs) {
            if let Some(s) = d.since.take() {
                d.total += end_ms - s;
            }
            if d.total as f64 >= alive * UPTIME_MIN {
                let by_rotation = d.by_rotation as f32 / d.applied.max(1) as f32;
                uptimes.push(Uptime { id, name: d.name, kind: "debuff", uptime: (d.total as f64 / alive).min(1.0) as f32, by_rotation, targets: None });
            }
        }
        for (id, mut a) in std::mem::take(&mut self.allies) {
            a.target_ms += a.on.len() as i64 * (end_ms - a.last_t).max(0);
            if let Some(s) = a.since.take() {
                a.total += end_ms - s;
            }
            if a.total as f64 >= alive * UPTIME_MIN {
                let by_rotation = a.by_rotation as f32 / a.applied.max(1) as f32;
                let targets = Some((a.target_ms as f64 / alive) as f32);
                uptimes.push(Uptime { id, name: a.name, kind: "ally", uptime: (a.total as f64 / alive).min(1.0) as f32, by_rotation, targets });
            }
        }
        uptimes.sort_by(|a, b| b.uptime.total_cmp(&a.uptime).then(a.id.cmp(&b.id)));
        let buckets = (end_ms.max(0) / TARGET_BUCKET_MS + 1) as usize;
        let mut targets = vec![0u8; buckets];
        for (b, set) in std::mem::take(&mut self.target_buckets) {
            if let Some(x) = targets.get_mut(b as usize) {
                *x = set.len().min(255) as u8;
            }
        }

        let score = if w > 0.0 { (sum / w * 100.0).round() as u32 } else { 100 };
        // o que mais pesa primeiro: importância, depois o pior aproveitamento
        findings.sort_by(|a, b| weight(&b.importance).partial_cmp(&weight(&a.importance)).unwrap().then(a.rate.partial_cmp(&b.rate).unwrap()));

        RotationResult {
            spec_name: spec.name.clone(),
            patch: spec.patch.clone(),
            tree: tree.map(|t| t.name.clone()),
            score,
            findings,
            opener,
            downtime_ms,
            active_ms,
            idle: self.gaps.iter().map(|(a, b)| [*a, *b]).collect(),
            cooldowns,
            key_points: spec.key_points.clone(),
            priority_st: prio.map(|p| view(&p.st)).unwrap_or_default(),
            priority_aoe: prio.map(|p| view(&p.aoe)).unwrap_or_default(),
            sources: spec.sources.iter().map(|s| SpellSource { title: s.title.clone(), url: s.url.clone() }).collect(),
            buffs,
            uptimes,
            targets,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mm() -> &'static RotationSpec {
        let book = RotationBook::embedded();
        assert!(book.errors.is_empty(), "{:?}", book.errors);
        book.get(254).expect("marksmanship")
    }

    #[test]
    fn ally_aura_counts_targets_and_pre_pull_buffs() {
        let disc = RotationBook::embedded().get(256).expect("discipline");
        let mut r = RotationTracker::new(disc);
        r.on_ally_aura(2000, "B", 194384, "Atonement", true, false);
        r.on_ally_aura(3000, "C", 194384, "Atonement", true, false);
        // removido sem ter sido aplicado no pull: estava no A desde antes do pull
        r.on_ally_aura(5000, "A", 194384, "Atonement", false, false);
        r.on_ally_aura(12000, "B", 194384, "Atonement", false, false);
        // nele mesmo só o que o YAML declara: uma runa qualquer fica de fora
        r.on_ally_aura(4000, "me", 1287771, "Rune", true, true);
        let res = r.finish(20000, &[true; 25]);
        let u = res.uptimes.iter().find(|u| u.kind == "ally" && u.id == 194384).unwrap();
        // A 0–5 s, B 2–12 s, C 3–20 s: alguém com Atonement o tempo todo, 1,6 alvos em média
        assert_eq!((u.uptime, (u.targets.unwrap() * 10.0).round()), (1.0, 16.0));
        assert!(res.uptimes.iter().all(|u| u.id != 1287771));
        // meta de 8 alvos no tempo vivo depois do começo (18 s): 32 / 18 = 1,78 alvos
        let f = res.findings.iter().find(|f| f.id == "atonement").unwrap();
        assert!((f.rate - 32.0 / 18.0 / 8.0).abs() < 0.01, "{}", f.rate);
    }

    #[test]
    fn embedded_rotations_parse() {
        let s = mm();
        assert_eq!(s.name, "Marksmanship Hunter");
        assert!(s.priority.contains_key("sentinel") && s.priority.contains_key("dark_ranger"));
    }

    #[test]
    fn precise_shots_spent_wasted_and_rapid_fire_needs_a_spender() {
        let mut r = RotationTracker::new(mm());
        // 1) Aimed -> Precise Shots -> Arcane Shot: gasto
        r.on_cast(3000, 19434);
        r.on_aura(3100, 260242, 1);
        r.on_cast(4000, 185358);
        r.on_aura(4000, 260242, 0);
        // 2) Aimed -> Precise Shots -> outro Aimed sem spender: sobrescrito
        r.on_cast(6000, 19434);
        r.on_aura(6100, 260242, 1);
        r.on_cast(9000, 19434);
        r.on_aura(9100, 260242, 0);
        // 3) Rapid Fire gera Precise Shots e o Arcane Shot gasta
        r.on_cast(12000, 257044);
        r.on_aura(12500, 260242, 1);
        r.on_cast(14500, 185358);
        r.on_aura(14500, 260242, 0);
        // 4) desde a 12.1.5 (sem Unload) o Rapid Fire não gasta sozinho: cair durante o canal é desperdício
        r.on_cast(17000, 257044);
        r.on_aura(17500, 260242, 1);
        r.on_aura(18500, 260242, 0);
        let res = r.finish(25000, &[true; 40]);
        let ps = res.findings.iter().find(|f| f.id == "precise_shots").unwrap();
        assert_eq!((ps.count, ps.times.clone()), (2, vec![9100, 18500]));
        assert!((ps.rate - 0.5).abs() < 0.01);
        assert_eq!(res.tree.as_deref(), Some("Sentinel"));
    }

    #[test]
    fn trick_shots_only_counts_in_aoe() {
        let mut r = RotationTracker::new(mm());
        for e in ["a", "b", "c"] {
            r.on_damage(5000, e);
        }
        r.on_cast(5500, 19434); // 3 alvos, sem Trick Shots: erro
        r.on_cast(5900, 257620); // Multi-Shot coloca o Trick Shots: o player tem o talento
        r.on_aura(6000, 257622, 1);
        r.on_cast(6500, 19434); // com Trick Shots: ok
        r.on_cast(20000, 19434); // alvos sumiram (sem acerto há 3 s): single target, não conta
        let res = r.finish(25000, &[true; 40]);
        let ts = res.findings.iter().find(|f| f.id == "trick_shots").unwrap();
        assert_eq!((ts.count, ts.times.clone()), (1, vec![5500]));
        assert!((ts.rate - 0.5).abs() < 0.01);

        // sem o talento: o Trick Shots só aparece pelo Volley; a checagem não vale
        let mut r = RotationTracker::new(mm());
        for e in ["a", "b", "c"] {
            r.on_damage(5000, e);
        }
        r.on_cast(5200, 260243); // Volley
        r.on_aura(5300, 257622, 1);
        r.on_cast(5500, 19434);
        r.on_cast(9000, 19434);
        assert!(r.finish(25000, &[true; 40]).findings.iter().all(|f| f.id != "trick_shots"));
    }

    #[test]
    fn downtime_counts_gaps_while_alive_only() {
        let mut r = RotationTracker::new(mm());
        r.on_cast_start(2000, 19434); // começa logo
        r.on_cast(4500, 19434);
        r.on_cast(9500, 185358); // 5 s parado (4500 -> 9500)
        r.on_death(11000);
        r.on_cast(30000, 185358); // rez: o tempo morto não conta
        let res = r.finish(31000, &[true; 40]);
        assert_eq!(res.downtime_ms, 5000);
        assert_eq!(res.active_ms, 31000 - 2000 - 19000);

        // intermissão: ninguém da raid batendo entre 6 s e 9 s -> conta 4500..6000; o pedaço
        // 9000..9500 é menor que o intervalo mínimo
        let mut r = RotationTracker::new(mm());
        r.on_cast_start(2000, 19434);
        r.on_cast(4500, 19434);
        r.on_cast(9500, 185358);
        let mut raid = [true; 40];
        raid[6..9].fill(false);
        let res = r.finish(12000, &raid);
        assert_eq!(res.downtime_ms, 1500);
    }

    #[test]
    fn opener_follows_the_tree_sequence() {
        // Sentinel: Aimed Shot, Explosive Shot, Trueshot e Rapid Fire na janela, em qualquer ordem
        let scrambled = [(500, 288613), (1700, 257044), (3900, 212431), (5100, 19434), (6500, 1264949)];
        let mut r = RotationTracker::new(mm());
        for (t, id) in scrambled {
            r.on_cast(t, id);
        }
        let o = r.finish(20000, &[true; 40]).opener.unwrap();
        assert!(o.ok, "{:?}", o.missing);
        let mut r = RotationTracker::new(mm());
        for (t, id) in [(500, 288613), (1700, 212431), (2900, 19434)] {
            r.on_cast(t, id); // sem Rapid Fire
        }
        let o = r.finish(20000, &[true; 40]).opener.unwrap();
        assert!(!o.ok);

        // em ordem: a mesma abertura embaralhada não vale
        let mut ordered = mm().clone();
        ordered.opener.ordered = true;
        let ordered: &'static RotationSpec = Box::leak(Box::new(ordered));
        let mut r = RotationTracker::new(ordered);
        for (t, id) in scrambled {
            r.on_cast(t, id);
        }
        assert!(!r.finish(20000, &[true; 40]).opener.unwrap().ok);
        let mut r = RotationTracker::new(ordered);
        for (t, id) in [(500, 19434), (1700, 212431), (2900, 288613), (4100, 257044)] {
            r.on_cast(t, id);
        }
        assert!(r.finish(20000, &[true; 40]).opener.unwrap().ok);
    }

    fn demo() -> &'static RotationSpec {
        RotationBook::embedded().get(266).expect("demonology")
    }

    #[test]
    fn stacked_proc_counts_each_charge() {
        let mut r = RotationTracker::new(demo());
        // 3 cargas de Demonic Core; um Demonbolt gasta uma, as outras duas expiram juntas
        r.on_aura(3000, 264173, 1);
        r.on_aura(3000, 264173, 2);
        r.on_aura(4000, 264173, 3);
        r.on_cast_start(5000, 264178);
        r.on_cast(5000, 264178);
        r.on_aura(5010, 264173, 2);
        r.on_aura(24000, 264173, 0);
        let res = r.finish(30000, &[true; 40]);
        let dc = res.findings.iter().find(|f| f.id == "demonic_core").unwrap();
        assert_eq!((dc.count, dc.times.clone()), (2, vec![24000, 24000]));
        // Demonbolt instantâneo (START e SUCCESS juntos) com Demonic Core: não é erro
        let nb = res.findings.iter().find(|f| f.id == "demonbolt_without_core").unwrap();
        assert_eq!(nb.count, 0);
    }

    #[test]
    fn tyrant_needs_dreadstalkers_before() {
        let mut r = RotationTracker::new(demo());
        r.on_cast(3000, 104316); // Dreadstalkers
        r.on_cast(6000, 265187); // Tyrant 3 s depois: ok
        r.on_cast(70000, 265187); // Tyrant sem Dreadstalkers nos 12 s antes
        let res = r.finish(80000, &[true; 90]);
        let f = res.findings.iter().find(|f| f.id == "tyrant_dreadstalkers").unwrap();
        assert_eq!((f.count, f.times.clone()), (1, vec![70000]));
        // Grimoire nunca usado conta; Doomguard e Power Siphon (opcionais) não aparecem
        assert!(res.cooldowns.iter().any(|c| c.name.starts_with("Grimoire") && c.casts == 0));
        assert!(!res.cooldowns.iter().any(|c| c.name == "Summon Doomguard" || c.name == "Power Siphon"));
    }

    #[test]
    fn cast_without_start_estimates_its_cast_time() {
        // fonte WCL: sem SPELL_CAST_START; o Aimed Shot (2,5s) começou ~4,2s, não em 6,7s
        let mut r = RotationTracker::new(mm());
        r.on_cast(2000, 185358); // Arcane Shot: livre a partir de 3,2s
        r.on_cast(6700, 19434); // Aimed Shot terminou em 6,7s
        r.on_cast(7900, 185358);
        let res = r.finish(9000, &[true; 20]);
        assert_eq!(res.downtime_ms, 1000);
    }

    #[test]
    fn vanish_followed_by_garrote() {
        let assa = RotationBook::embedded().get(259).expect("assassination");
        let mut r = RotationTracker::new(assa);
        r.on_cast(5000, 1856); // Vanish
        r.on_cast(5400, 703); // Garrote logo depois: ok
        r.on_cast(130000, 703); // Garrote antes do Vanish não conta
        r.on_cast(130500, 1856); // Vanish sem Garrote depois
        let res = r.finish(140000, &[true; 150]);
        let f = res.findings.iter().find(|f| f.id == "vanish_garrote").unwrap();
        assert_eq!((f.count, f.times.clone()), (1, vec![130500]));
    }

    #[test]
    fn resource_waste_only_from_cast_generators() {
        let ret = RotationBook::embedded().get(70).expect("retribution");
        let mut r = RotationTracker::new(ret);
        r.on_energize(3000, 9, 184575, 2, 0); // Blade of Justice castado: 2 ganhos
        r.on_cast(3000, 184575);
        r.on_energize(5000, 9, 184575, 0, 2); // Blade of Justice automático (sem cast): não conta
        r.on_energize(6000, 9, 408385, 0, 1); // Crusading Strikes: fora dos geradores
        r.on_cast(8000, 24275);
        r.on_energize(8000, 9, 24275, 0, 1); // Hammer of Wrath castado com 5: desperdício
        let res = r.finish(10000, &[true; 20]);
        let f = res.findings.iter().find(|f| f.id == "holy_power").unwrap();
        assert_eq!((f.count, f.times.clone()), (1, vec![8000]));
        assert!((f.rate - 2.0 / 3.0).abs() < 0.01);
    }

    #[test]
    fn hero_tree_by_buff_marker() {
        let arcane = RotationBook::embedded().get(62).expect("arcane");
        let mut r = RotationTracker::new(arcane);
        r.on_cast(3000, 44425);
        r.on_aura(3100, 451038, 1); // Arcane Soul: Sunfury
        assert_eq!(r.finish(10000, &[true; 20]).tree.as_deref(), Some("Sunfury"));
        let mut r = RotationTracker::new(arcane);
        r.on_cast(3000, 44425);
        assert_eq!(r.finish(10000, &[true; 20]).tree.as_deref(), Some("Spellslinger"));
    }

    #[test]
    fn maintained_auras_and_targets_per_bucket() {
        let mut r = RotationTracker::new(mm());
        // buff mantido 8s de 10s; debuff em dois inimigos que se sobrepõem conta uma vez
        r.on_self_aura(1000, 700, "Kept", 1);
        r.on_self_aura(9000, 700, "Kept", 0);
        r.on_enemy_debuff(0, "e1", 800, "Dot", true);
        r.on_enemy_debuff(3000, "e2", 800, "Dot", true);
        r.on_enemy_debuff(5000, "e1", 800, "Dot", false);
        r.on_enemy_died(7000, "e2");
        // 3 alvos no primeiro trecho, 1 no terceiro
        for e in ["a", "b", "c"] {
            r.on_damage(500, e);
        }
        r.on_damage(4500, "a");
        // debuff aplicado logo depois de um cast da rotação
        r.on_cast(5500, 185358);
        r.on_enemy_debuff(5600, "e3", 801, "Rot", true);
        let res = r.finish(10000, &[true; 10]);
        assert_eq!(res.uptimes.iter().find(|u| u.id == 801).map(|u| u.by_rotation), Some(1.0));
        assert_eq!(res.uptimes.iter().find(|u| u.id == 800).map(|u| u.by_rotation), Some(0.0));
        let up = |id: u32| res.uptimes.iter().find(|u| u.id == id).map(|u| (u.kind, (u.uptime * 100.0).round() as u32));
        assert_eq!(up(700), Some(("buff", 80)));
        assert_eq!(up(800), Some(("debuff", 70)));
        assert_eq!(&res.targets[..3], &[3, 0, 1]);
    }

    #[test]
    fn self_buffs_keep_who_spent_each_charge() {
        let mut r = RotationTracker::new(mm());
        // proc de 2 cargas: uma gasta pelo cast logo antes, a outra acaba sozinha
        r.on_self_aura(3000, 900, "Proc", 2);
        r.on_cast(4000, 185358);
        r.on_self_aura(4100, 900, "Proc", 1);
        r.on_self_aura(9000, 900, "Proc", 0);
        // buff que fica a luta toda não é proc nem janela
        r.on_self_aura(0, 901, "Long", 1);
        // carga que cai na morte não conta
        r.on_self_aura(12000, 902, "Other", 1);
        r.on_death(15000);
        r.on_self_aura(15000, 902, "Other", 0);
        let buffs = r.finish(20000, &[true; 20]).buffs;
        let proc = buffs.iter().find(|b| b.id == 900).unwrap();
        assert_eq!((proc.gains, proc.max_stacks), (2, 2));
        assert_eq!(proc.spans, vec![[3000, 9000]]);
        assert_eq!(proc.drops, vec![[4100, 185358], [9000, 0]]);
        assert!(buffs.iter().all(|b| b.id != 901));
        assert!(buffs.iter().find(|b| b.id == 902).unwrap().drops.is_empty());
    }
}
