//! Regras por boss (`encounters/*.yaml`) e avaliação delas durante o streaming do log.
//!
//! Formato documentado em `.claude/skills/boss-rules/references/schema.md`.

use crate::assign::{AssignDetect, AssignLog};
use crate::i18n::Text;
use crate::gaze::{GazeDetect, GazeLog};
use crate::orbs::{OrbDetect, OrbLog};
use crate::pairing::{PairDetect, PairLog};
use crate::tx;
use crate::report::{CastOutcome, ConeShape, DispelOutcome, MechanicEvent, MechanicPlayer, MechanicResult, PairFault, PhaseWindow, PlayerStackOrigins, Positions, ReplayMark, ReplayRef, StackOrigin};
use serde::{Deserialize, Serialize};
use crate::{HashMap, HashSet};
use std::collections::BTreeMap;
use std::path::Path;
use yaml_serde::Value;

mod embedded {
    include!(concat!(env!("OUT_DIR"), "/encounters.rs"));
}

/// Regras embutidas no binário: (caminho, conteúdo).
pub fn embedded_sources() -> &'static [(&'static str, &'static str)] {
    embedded::EMBEDDED
}

/// Hits do mesmo spell com menos que isso de intervalo são a mesma "rajada".
const BURST_MS: i64 = 1_500;
const MAX_EVENTS: usize = 60;
/// Fotos de posição guardadas por mecânica (as primeiras falhas bastam para ver o padrão).
const MAX_SNAPSHOTS: usize = 3;
/// SPELL_DISPEL chega logo depois do SPELL_AURA_REMOVED do mesmo debuff.
const DISPEL_AFTER_REMOVAL_MS: i64 = 250;
/// Aura aplicada no mesmo instante do hit (vulnerabilidade do próprio soak) não conta como
/// "já estava com a aura"; e aura removida logo antes do hit (a explosão consome o debuff do
/// portador ~20ms antes do dano) ainda conta como "tinha a aura".
const AURA_GRACE_MS: i64 = 500;
/// `requires_aura`: a aura que caiu até isto antes do golpe ainda conta. O log tira a aura antes do golpe
/// que a consome, no mesmo ms (a Caustic Waves no portador do ovo do Ula'tek tira o Noxious Shell).
const AURA_SAME_HIT_MS: i64 = 50;
/// Janela em volta do 1º hit de uma falha em que perder uma `culprit_auras` culpa o player.
/// Depois disso a remoção costuma ser pela morte na própria explosão.
const CULPRIT_BEFORE_MS: i64 = 500;
const CULPRIT_AFTER_MS: i64 = 50;
/// Fase que termina tão perto do fim de um wipe acabou pelo reset do boss, não pelo raid.
const PHASE_WIPE_SLACK_MS: i64 = 1_500;
/// Mortes dentro de uma fase que mostram que a mecânica deu errado (não só alguém azarado).
const PHASE_FAIL_DEATHS: u32 = 3;
/// exclusive_auras: pulso de outra aura do grupo há menos disso = o player estava nas duas
/// (as marcas da Entombed Sentinels pulsam a cada 5s em quem está perto do boss).
const EXCLUSIVE_ACTIVE_MS: i64 = 10_000;
/// exclusive_auras: EXCLUSIVE_MASS_MIN+ players pegando as duas dentro de EXCLUSIVE_MASS_MS (um
/// ciclo de pulso) é coletivo (um boss morreu com o outro vivo, raid desmoronando, buraco no log),
/// não erro de cada um.
const EXCLUSIVE_MASS_MS: i64 = 5_000;
const EXCLUSIVE_MASS_MIN: usize = 7;
/// confirm_aura: a mudança de stack chega até ~200ms antes ou ~60ms depois da aura de acerto.
const CONFIRM_MS: i64 = 250;
/// Acertos guardados por player (marcas no replay).
const MAX_HIT_TIMES: usize = 50;
/// Acertos do mesmo player com até isso entre eles são uma ocorrência só (ficar 3s no machado
/// são 12 ticks e um erro).
const INCIDENT_GAP_MS: i64 = 2_000;
/// Replays por mecânica (um por culpado, ou por falha coletiva).
const MAX_REPLAYS: usize = 12;
/// ... e um por culpado, até o tamanho de uma raid (o modo solo mostra o replay de cada um).
const MAX_PLAYER_REPLAYS: usize = 30;
/// Falha coletiva: culpado com acerto até isso do momento da falha entra no foco do replay.
const REPLAY_FOCUS_MS: i64 = 1_000;
const REPLAY_MAX_FOCUS: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MechanicType {
    AvoidableDamage,
    StackLimit,
    Soak,
    Interrupt,
    CcRequired,
    Spread,
    TankSoak,
    AddKill,
    HpBalance,
    TankRange,
    Positioning,
    Unavoidable,
    Enrage,
    FailureEvent,
    Dispel,
    PhaseDuration,
    ExclusiveAuras,
    Info,
}

impl MechanicType {
    fn as_str(self) -> &'static str {
        match self {
            Self::AvoidableDamage => "avoidable_damage",
            Self::StackLimit => "stack_limit",
            Self::Soak => "soak",
            Self::Interrupt => "interrupt",
            Self::CcRequired => "cc_required",
            Self::Spread => "spread",
            Self::TankSoak => "tank_soak",
            Self::AddKill => "add_kill",
            Self::HpBalance => "hp_balance",
            Self::TankRange => "tank_range",
            Self::Positioning => "positioning",
            Self::Unavoidable => "unavoidable",
            Self::Enrage => "enrage",
            Self::FailureEvent => "failure_event",
            Self::Dispel => "dispel",
            Self::PhaseDuration => "phase_duration",
            Self::ExclusiveAuras => "exclusive_auras",
            Self::Info => "info",
        }
    }

    /// Tipos que o motor sabe avaliar hoje.
    fn evaluated(self) -> bool {
        !matches!(self, Self::CcRequired | Self::Spread | Self::AddKill | Self::Info)
    }

    /// Dano do tipo "cada hit é erro de quem tomou".
    fn per_hit_blame(self) -> bool {
        matches!(self, Self::AvoidableDamage | Self::TankRange | Self::Positioning)
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct Detect {
    #[serde(default)]
    pub damage_ids: Vec<Option<u32>>,
    pub aura_id: Option<u32>,
    pub cast_id: Option<u32>,
    #[serde(default)]
    pub fail_ids: Vec<Option<u32>>,
    /// falha quando uma destas auras cai num player (a aura que a falha põe no raid, quando o dano dela
    /// vem tarde demais para achar o culpado: a Putrid Membrane cai no instante em que a Viper nasce, o
    /// dano 1 s depois)
    #[serde(default)]
    pub fail_aura_ids: Vec<u32>,
    pub soak_aura_id: Option<u32>,
    pub enrage_aura_id: Option<u32>,
    /// dano só conta se o player já estava com esta aura antes do hit (ex.: soak com Feasted)
    pub requires_aura: Option<u32>,
    /// dano não conta em quem tem (ou acabou de perder) esta aura: o portador da mecânica
    pub excludes_aura: Option<u32>,
    /// hits abaixo deste valor não contam (ex.: separar a explosão do tick normal do mesmo spell)
    pub min_amount: Option<i64>,
    /// falha coletiva: culpa quem perdeu uma destas auras no instante da falha (ex.: quem
    /// carregava o orb que explodiu); sem elas, a lista é de quem foi atingido
    #[serde(default)]
    pub culprit_auras: Vec<u32>,
    /// exclusive_auras: o player só pode estar tomando uma destas por vez
    #[serde(default)]
    pub aura_ids: Vec<u32>,
    /// acerto marcado por aura (aplicada em quem foi pego), para mecânica que quase não loga dano
    pub hit_aura_id: Option<u32>,
    /// o acerto só conta se esta aura mudou de stack no player em até CONFIRM_MS (ex.: a onda
    /// que dá stack de Eternal Venom, para não confundir com outro spell de mesmo nome)
    pub confirm_aura: Option<u32>,
    /// failure_event: orbs carregados e largados no chão; o culpado da explosão é quem levou um orb
    /// até outro parado (ver `orbs.rs`), em vez de quem perdeu uma `culprit_auras`
    pub orbs: Option<OrbDetect>,
    /// failure_event: debuff que os players somam encostando um no outro (ex.: Helical Toxins);
    /// a falha é o encontro com soma errada (ver `pairing.rs`)
    pub pairing: Option<PairDetect>,
    /// failure_event: fantasmas que só param com o alvo olhando para eles; o culpado da colisão é
    /// quem ficou de costas para o próprio fantasma (ver `gaze.rs`)
    pub gaze: Option<GazeDetect>,
    /// failure_event: alvos que nascem em lugares fixos e grupos que vão em cada um por prioridade; a
    /// falha é o alvo que ficou com a aura, e o culpado quem do grupo não estava no alcance (ver `assign.rs`)
    pub assign: Option<AssignDetect>,
}

/// Área de uma habilidade no replay: um círculo de `radius` jardas em volta de cada player com a
/// aura `aura` (ex.: quem carrega o orb roxo) ou de cada unidade `npc` (ex.: os machados).
#[derive(Debug, Clone, Deserialize)]
pub struct AreaSpec {
    pub aura: Option<u32>,
    pub npc: Option<u32>,
    pub radius: f32,
    /// a unidade some depois de `idle_s` sem acertar ninguém perto dela (a partir da fase `from`)
    #[serde(default)]
    pub vanish: Option<VanishSpec>,
    /// a unidade continua desenhada como sempre (ex.: o boss), com o círculo em volta
    #[serde(default)]
    pub keep_unit: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct VanishSpec {
    pub idle_s: f32,
    /// chave da fase a partir da qual vale (sem: o pull todo)
    #[serde(default)]
    pub from: Option<String>,
}

/// Linha do lançador até o alvo: o cast, a largura (jardas) e a aura que o lançador põe no alvo
/// (sem ela, o alvo é o do boss).
#[derive(Debug, Clone, Deserialize)]
pub struct LineSpec {
    pub cast_id: u32,
    pub width: f32,
    #[serde(default)]
    pub target_aura: Option<u32>,
}

/// Soak: raio do círculo e quantos players precisam entrar.
#[derive(Debug, Clone, Deserialize)]
pub struct SoakSpec {
    pub radius: f32,
    #[serde(default)]
    pub players: Option<u32>,
    /// o círculo fica a tantas jardas na frente de quem lançou (a direção dele no fim do cast `cast_id`):
    /// um por cast, mesmo sem ninguém dentro (o smash que ninguém pegou aparece)
    #[serde(default)]
    pub ahead: Option<f32>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BlastSpec {
    pub from_soak: String,
    pub radius: f32,
    pub delay_ms: i64,
    #[serde(default)]
    pub event_ids: Vec<u32>,
}

pub struct BlastInfo {
    pub key: String,
    pub name: String,
    pub spell_id: u32,
    pub spec: BlastSpec,
}

/// Soak de uma mecânica, para o replay: chave, nome, spell (ícone), cast que o anuncia, raio e quantos.
#[derive(Debug, Clone)]
pub struct SoakInfo {
    pub key: String,
    pub name: String,
    pub spell_id: u32,
    pub cast_id: Option<u32>,
    pub radius: f32,
    pub players: Option<u32>,
    /// jardas na frente de quem lançou (`SoakSpec::ahead`)
    pub ahead: Option<f32>,
}

/// Fragmentos para pegar: quem tem a `aura` pega um a cada acerto de `hit_ids` (onde ele estava ao
/// pegar é onde o fragmento estava); as stacks da aura são quantos faltam.
#[derive(Debug, Clone, Deserialize)]
pub struct PickupSpec {
    pub aura: u32,
    pub hit_ids: Vec<u32>,
}

/// Poça que um cast do boss abre em lugares fixos da sala (o log só mostra quem pisou nela): `delay_s`
/// depois do cast ela está no chão por `duration_s`, crescendo e recuando em `grow_s`. `shapes`: o
/// tamanho de cada vez que o cast sai (o último vale para as seguintes); centros nas coordenadas do log.
/// `ends_on_phase_change`: some quando a fase troca.
#[derive(Debug, Clone, Deserialize)]
pub struct PoolSpec {
    pub cast_id: u32,
    pub delay_s: f64,
    pub duration_s: f64,
    #[serde(default)]
    pub grow_s: f64,
    /// a poça some quando a fase troca (o boss que a abriu sai da luta)
    #[serde(default)]
    pub ends_on_phase_change: bool,
    pub shapes: Vec<PoolShape>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PoolShape {
    pub centers: Vec<(f32, f32)>,
    pub radius: f32,
}

/// Ondas que andam no mapa, a frente começando a `start` jardas e andando a `speed` jardas/s por até
/// `duration_s`; cada onda tem `width` jardas de largura. Um e só um gatilho:
/// - `aura`: saem de quem tinha a aura quando ela sai, em `directions` direções igualmente espaçadas a
///   partir de `angle` (graus, no sistema do log: 0 = +x, 90 = +y);
/// - `cast_id`: saem de quem lançou, no fim do cast, na direção dos acertos do dano da própria mecânica
///   (inferida; `directions` e `angle` não têm efeito). Ver `docs/designs/replay-cast-waves.md`.
#[derive(Debug, Clone, Deserialize)]
pub struct WaveSpec {
    #[serde(default)]
    pub aura: Option<u32>,
    #[serde(default)]
    pub cast_id: Option<u32>,
    #[serde(default = "four")]
    pub directions: u32,
    #[serde(default)]
    pub angle: f32,
    #[serde(default)]
    pub start: f32,
    pub speed: f32,
    pub width: f32,
    pub duration_s: f32,
}

fn four() -> u32 {
    4
}

impl WaveSpec {
    /// Um e só um gatilho (`aura` ou `cast_id`).
    pub fn check(&self, key: &str) -> Result<(), String> {
        if self.aura.is_some() == self.cast_id.is_some() {
            return Err(crate::i18n::pick(
                format!("mecânica {key}: waves precisa de exatamente um entre aura e cast_id"),
                format!("mechanic {key}: waves needs exactly one of aura and cast_id"),
            ));
        }
        Ok(())
    }
}

/// Onda de cast (`waves.cast_id`) para o passo do fim da análise.
#[derive(Debug, Clone)]
pub struct CastWaveInfo {
    pub index: usize,
    pub key: String,
    pub name: String,
    /// spell do acerto (o primeiro `damage_ids`), para o ícone
    pub spell_id: u32,
    pub cast_id: u32,
    pub start: f32,
    pub speed: f32,
    pub width: f32,
    pub duration_s: f32,
}

/// Aura num inimigo que o mapa mostra (o escudo do add, o véu do boss): anel com as stacks e, com
/// `absorb`, quanto ela já absorveu.
#[derive(Debug, Clone, Deserialize)]
pub struct UnitAuraSpec {
    pub aura: u32,
    #[serde(default)]
    pub absorb: bool,
    /// a aura tem stacks (o log põe as iniciais como vários APPLIED seguidos); `false` quando o log só
    /// repete a mesma linha (o escudo do orb sai duas vezes no mesmo ms)
    #[serde(default = "yes")]
    pub stacks: bool,
}

fn yes() -> bool {
    true
}

/// Frontal em cone: o cast que o solta e o tamanho.
#[derive(Debug, Clone, Deserialize)]
pub struct ConeSpec {
    pub cast_id: u32,
    /// meio ângulo (graus) e alcance (jardas)
    pub half_angle: f32,
    pub range: f32,
    /// spells do boss que só vão no alvo dele (marcam quem é o alvo, para boss que não bate corpo a corpo)
    #[serde(default)]
    pub target_spells: Vec<u32>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Mechanic {
    pub key: String,
    pub name: String,
    /// apelido padrão da mecânica (o que ela é, em palavras do raid); o usuário pode trocar
    #[serde(default)]
    pub callout: Option<Text>,
    #[serde(rename = "type")]
    pub kind: MechanicType,
    #[serde(default = "default_severity")]
    pub severity: String,
    /// importância dentro do boss: maior aparece antes das outras com falha (depois do foco do usuário)
    #[serde(default)]
    pub priority: u32,
    #[serde(default)]
    pub roles: Vec<String>,
    #[serde(default)]
    pub difficulty: Vec<String>,
    #[serde(default)]
    pub tip: Text,
    #[serde(default)]
    pub message: Text,
    /// texto por jogador numa falha coletiva (ex.: culpado da explosão); padrão = `message`
    pub blame_message: Option<Text>,
    #[serde(default)]
    pub detect: Detect,
    #[serde(default)]
    pub tolerance: u32,
    pub lethal_stacks: Option<u32>,
    pub warn_stacks: Option<u32>,
    /// stack_limit: keys das mecânicas que dão stack e das que tiram (para dizer de onde veio cada um)
    #[serde(default)]
    pub sources: Vec<String>,
    #[serde(default)]
    pub removed_by: Vec<String>,
    #[serde(default)]
    pub ignore_first_hit_in_burst: bool,
    /// dispel: segundos até o dispel antes de contar como atrasado
    pub max_delay: Option<f64>,
    /// phase_duration: segundos de uma fase bem feita, e acima de quanto conta como lenta
    pub target_s: Option<f64>,
    pub max_s: Option<f64>,
    /// exclusive_auras: `key` da regra phase_duration em que o raid troca de lado (vale durante
    /// a fase e até `grace_s` depois dela)
    pub swap_after: Option<String>,
    /// exclusive_auras: segundos de folga no começo do pull e depois de cada troca
    pub grace_s: Option<f64>,
    /// dano evitável que pesa inteiro para tank (o padrão é metade: tank toma de propósito)
    #[serde(default)]
    pub tank_full_weight: bool,
    /// replay: cada acerto marca o chão onde a vítima estava (gota, poça, soak, projétil). Sem o
    /// campo, vale para dano evitável, soak, posicionamento e spread; `false` desliga.
    pub ground: Option<GroundSpec>,
    /// replay: frontal do boss desenhado como triângulo, apontado para o alvo do boss durante o cast
    pub cone: Option<ConeSpec>,
    /// replay completo: área da habilidade (em volta de quem tem um debuff, ou de uma unidade do boss)
    pub area: Option<AreaSpec>,
    /// replay: linha do lançador até o alvo durante o cast (ex.: o cuspe do add até quem ele marcou)
    pub line: Option<LineSpec>,
    /// replay: o círculo do soak onde ele cai (no meio de quem foi atingido), com quantos entraram
    pub soak: Option<SoakSpec>,
    pub blast: Option<BlastSpec>,
    /// replay completo: fragmentos no chão até alguém pegar
    pub pickup: Option<PickupSpec>,
    /// replay completo: aura num inimigo (escudo, véu) desenhada em volta dele
    pub unit_aura: Option<UnitAuraSpec>,
    /// replay: poça que o cast abre em lugares fixos da sala, com o tamanho medido
    pub pool: Option<PoolSpec>,
    /// replay: ondas que saem de quem tinha uma aura quando ela sai
    pub waves: Option<WaveSpec>,
    /// ajustes do usuário (preenchidos pela camada de ajustes, não pelo YAML)
    #[serde(default)]
    pub focus: bool,
    #[serde(default)]
    pub tuned: Vec<String>,
    #[serde(default)]
    pub custom: bool,
}

fn default_severity() -> String {
    "minor".into()
}

/// `ground: true | false | { lingers_s: 6 }`
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum GroundSpec {
    On(bool),
    Spec {
        /// segundos que a marca fica no chão (poça que dura; gota some logo)
        lingers_s: Option<f64>,
        /// só nestas fases (keys de `phases`); vazio = o pull todo. Ex.: Axegrinder só tem machado no chão na P1
        #[serde(default)]
        phases: Vec<String>,
        /// o dano é um DoT que segue o player: os ticks não marcam o chão, só a aplicação do
        /// debuff (de mesmo ID), onde ele encostou na coisa
        #[serde(default)]
        dot: bool,
        contour_cell_yd: Option<f32>,
    },
}

/// Quanto a marca de um acerto fica no chão quando a regra não diz.
const GROUND_LINGER_MS: i64 = 2_000;

impl Mechanic {
    /// Acertos desta mecânica marcam o chão no replay? Quanto tempo (ms).
    pub fn ground_linger_ms(&self) -> Option<i64> {
        let only_tanks = !self.roles.is_empty() && self.roles.iter().all(|r| r == "tank");
        match &self.ground {
            Some(GroundSpec::On(false)) => None,
            Some(GroundSpec::On(true)) => Some(GROUND_LINGER_MS),
            Some(GroundSpec::Spec { lingers_s, .. }) => Some(lingers_s.map_or(GROUND_LINGER_MS, |s| (s * 1000.0) as i64)),
            None => (!only_tanks
                && matches!(self.kind, MechanicType::AvoidableDamage | MechanicType::Soak | MechanicType::Positioning | MechanicType::Spread))
            .then_some(GROUND_LINGER_MS),
        }
    }
}

#[derive(Debug, Clone)]
pub struct RuleSet {
    pub file: String,
    pub name: String,
    pub encounter_id: Option<u32>,
    /// `scope: global` = vale para todos os encontros
    pub global: bool,
    mechanics: Vec<Value>,
    /// fases do boss: (key, nome, mecânica cujo cast abre a fase; None = começa no pull)
    phases: Vec<PhaseDef>,
    /// npcs das unidades com `replay: true` (adds que importam: entram no replay mesmo sem HP de boss)
    replay_npcs: Vec<u32>,
    /// unidades que somem sem UNIT_DIED (o orb que alguém pegou): `cleared_by`, `lifetime_s`,
    /// `until_last_line` e `cleared_by_aura`
    unit_clears: Vec<UnitClearDef>,
    /// unidades vistas desde a primeira linha (`from_first_line`) e contadas vivas (`count`)
    seen_units: Vec<SeenUnit>,
    /// cara de cada tipo de unidade no mapa (`color`, `icon`)
    unit_looks: Vec<crate::report::UnitLook>,
}

/// Unidade que o replay acompanha pelas linhas do log, mesmo sem posição: `from_first_line` desenha desde a
/// primeira linha que a cita, no primeiro lugar que o log der (o tumor do Vashnik só tem posição no fim do
/// cast); `count` conta quantas estão vivas (da primeira linha ao UNIT_DIED).
#[derive(Debug, Clone)]
pub struct SeenUnit {
    pub npc: u32,
    pub name: String,
    pub from_first_line: bool,
    pub count: bool,
}

/// Unidade que o log nunca mata (o orb no chão, o ovo que alguém pega): sai do mapa no que vier antes:
/// a mecânica `cleared_by` acerta alguém perto dela (o soak que a limpou), `lifetime_s` depois de
/// aparecer, a última linha do log que a cita (`until_last_line`) ou um player perto ganha uma aura
/// (`cleared_by_aura`, quem pegou o ovo).
#[derive(Debug, Clone)]
struct UnitClearDef {
    npc: u32,
    cleared_by: Option<String>,
    lifetime_s: Option<f64>,
    until_last_line: bool,
    by_aura: Option<AuraClear>,
}

/// `cleared_by_aura: { aura, radius, within_s }`: a unidade sai quando um player a até `radius` jd dela
/// ganha `aura`, se a última linha do log que cita a unidade vem até `within_ms` depois (a aura não diz
/// qual unidade foi pega: a trava evita tirar do mapa um vizinho que ainda está no chão). Cada aura tira
/// uma unidade só, a mais perto.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AuraClear {
    pub aura: u32,
    pub radius: f32,
    pub within_ms: i64,
}

/// `UnitClearDef` do pull: a mecânica já como índice e o raio do soak/área dela.
#[derive(Debug, Clone)]
pub struct UnitClear {
    pub npc: u32,
    /// (índice da mecânica, raio em jardas)
    pub cleared_by: Option<(usize, f32)>,
    pub lifetime_ms: Option<i64>,
    pub until_last_line: bool,
    pub by_aura: Option<AuraClear>,
}

/// Fase da regra: (key, nome, cast que abre, npcs cuja vida é o progresso da fase, npc que abre a
/// fase ao zerar).
type PhaseDef = (String, String, Option<String>, Vec<u32>, Option<u32>);

impl RuleSet {
    pub fn parse(file: &str, src: &str) -> Result<Self, String> {
        let doc: Value = yaml_serde::from_str(src).map_err(|e| format!("{file}: {e}"))?;
        let name = doc.get("name").and_then(Value::as_str).unwrap_or(file).to_string();
        let encounter_id = doc.get("encounter_id").and_then(Value::as_u64).map(|v| v as u32);
        let mechanics = doc.get("mechanics").and_then(Value::as_sequence).cloned().unwrap_or_default();
        let global = doc.get("scope").and_then(Value::as_str) == Some("global");
        // unidade (key) -> npc, para o `hp` de cada fase
        let unit_npcs: HashMap<String, u32> = doc
            .get("units")
            .and_then(Value::as_sequence)
            .map(|us| us.iter().filter_map(|u| Some((u.get("key")?.as_str()?.to_string(), u.get("npc_id")?.as_u64()? as u32))).collect())
            .unwrap_or_default();
        let phases = doc
            .get("phases")
            .and_then(Value::as_sequence)
            .map(|ps| {
                ps.iter()
                    .filter_map(|p| {
                        let key = p.get("key")?.as_str()?.to_string();
                        let name = p.get("name").and_then(Value::as_str).unwrap_or(&key).to_string();
                        let cast = p.get("start").and_then(|s| s.get("cast")).and_then(Value::as_str).map(str::to_string);
                        // os bosses cuja vida (somada) é o progresso da fase, como no Warcraft Logs
                        let hp = p
                            .get("hp")
                            .and_then(Value::as_sequence)
                            .map(|us| us.iter().filter_map(|u| u.as_str().and_then(|k| unit_npcs.get(k)).copied()).collect())
                            .unwrap_or_default();
                        // ou o boss da fase anterior zerou (o Warcraft Logs troca de fase aí)
                        let zero = p.get("start").and_then(|s| s.get("zero")).and_then(Value::as_str).and_then(|k| unit_npcs.get(k)).copied();
                        Some((key, name, cast, hp, zero))
                    })
                    .collect()
            })
            .unwrap_or_default();
        let replay_npcs = doc
            .get("units")
            .and_then(Value::as_sequence)
            .map(|us| {
                us.iter()
                    .filter(|u| u.get("replay").and_then(Value::as_bool) == Some(true))
                    .filter_map(|u| u.get("npc_id").and_then(Value::as_u64).map(|n| n as u32))
                    .collect()
            })
            .unwrap_or_default();
        let unit_clears = doc
            .get("units")
            .and_then(Value::as_sequence)
            .map(|us| {
                us.iter()
                    .filter_map(|u| {
                        let npc = u.get("npc_id").and_then(Value::as_u64)? as u32;
                        let cleared_by = u.get("cleared_by").and_then(Value::as_str).map(str::to_string);
                        let lifetime_s = u.get("lifetime_s").and_then(Value::as_f64);
                        let until_last_line = u.get("until_last_line").and_then(Value::as_bool) == Some(true);
                        let by_aura = u.get("cleared_by_aura").and_then(|a| {
                            Some(AuraClear {
                                aura: a.get("aura").and_then(Value::as_u64)? as u32,
                                radius: a.get("radius").and_then(Value::as_f64)? as f32,
                                within_ms: (a.get("within_s").and_then(Value::as_f64)? * 1000.0) as i64,
                            })
                        });
                        (cleared_by.is_some() || lifetime_s.is_some() || until_last_line || by_aura.is_some())
                            .then_some(UnitClearDef { npc, cleared_by, lifetime_s, until_last_line, by_aura })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let seen_units = doc
            .get("units")
            .and_then(Value::as_sequence)
            .map(|us| {
                us.iter()
                    .filter_map(|u| {
                        let npc = u.get("npc_id").and_then(Value::as_u64)? as u32;
                        let from_first_line = u.get("from_first_line").and_then(Value::as_bool) == Some(true);
                        let count = u.get("count").and_then(Value::as_bool) == Some(true);
                        let name = u.get("name").and_then(Value::as_str).unwrap_or_default().to_string();
                        (from_first_line || count).then_some(SeenUnit { npc, name, from_first_line, count })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let unit_looks = doc
            .get("units")
            .and_then(Value::as_sequence)
            .map(|us| {
                us.iter()
                    .filter_map(|u| {
                        let npc = u.get("npc_id").and_then(Value::as_u64)? as u32;
                        let color = u.get("color").and_then(Value::as_str).map(str::to_string);
                        let icon = u.get("icon").and_then(Value::as_u64).map(|n| n as u32);
                        let name = u.get("name").and_then(Value::as_str).map(str::to_string);
                        (name.is_some() || color.is_some() || icon.is_some()).then_some(crate::report::UnitLook { npc, name, color, icon })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let set = RuleSet { file: file.to_string(), name, encounter_id, global, mechanics, phases, replay_npcs, unit_clears, seen_units, unit_looks };
        // valida já na carga, para erro de YAML aparecer cedo
        set.validate()?;
        Ok(set)
    }

    /// Mecânicas que valem para a dificuldade, com `overrides` e o `history` do pull aplicados.
    /// `start_ms`: início do pull (epoch ms, UTC); `i64::MAX` = sem histórico (a regra de hoje).
    pub fn mechanics_for(&self, difficulty_id: u32, start_ms: i64) -> Result<Vec<Mechanic>, String> {
        let diff = difficulty_key(difficulty_id);
        let mut out = Vec::new();
        for raw in &self.mechanics {
            let m = self.mechanic_for(raw, diff, start_ms)?;
            let applies = m.difficulty.is_empty() || diff.is_some_and(|d| m.difficulty.iter().any(|x| x == d));
            if applies {
                out.push(m);
            }
        }
        Ok(out)
    }

    /// Valida as três dificuldades. Sem `overrides` a mecânica é a mesma nas três: basta a primeira.
    fn validate(&self) -> Result<(), String> {
        self.mechanics_for(14, i64::MAX)?;
        for id in [15, 16] {
            for raw in &self.mechanics {
                if raw.as_mapping().is_some_and(|m| m.contains_key("overrides")) {
                    self.mechanic_for(raw, difficulty_key(id), i64::MAX)?;
                }
            }
        }
        Ok(())
    }

    fn mechanic_for(&self, raw: &Value, diff: Option<&str>, start_ms: i64) -> Result<Mechanic, String> {
        let mut v = raw.clone();
        // `history` sai do mapa: não é campo do Mechanic
        let history = v.as_mapping_mut().and_then(|map| map.remove("history"));
        if let (Some(diff), Some(map)) = (diff, v.as_mapping_mut()) {
            let ov = map.get("overrides").and_then(|o| o.get(diff)).and_then(Value::as_mapping).cloned();
            if let Some(ov) = ov {
                for (k, val) in ov {
                    map.insert(k, val);
                }
            }
        }
        if let (Some(h), Some(map)) = (history, v.as_mapping_mut()) {
            let key = map.get("key").and_then(Value::as_str).unwrap_or("?").to_string();
            if let Some(entry) = self.history_entry(&key, &h, start_ms)? {
                // depois dos overrides: a entrada vale sobre a dificuldade também
                for (k, val) in entry {
                    map.insert(k, val);
                }
            }
        }
        let m: Mechanic = yaml_serde::from_value(v).map_err(|e| format!("{}: {e}", self.file))?;
        if let Some(w) = &m.waves {
            w.check(&m.key).map_err(|e| format!("{}: {e}", self.file))?;
        }
        Ok(m)
    }

    /// Valida o `history` de uma mecânica e devolve os campos da entrada que vale no pull:
    /// a de menor `until` que ainda é maior que `start_ms`.
    fn history_entry(&self, key: &str, history: &Value, start_ms: i64) -> Result<Option<yaml_serde::Mapping>, String> {
        let file = &self.file;
        let err = |pt: String, en: String| crate::i18n::pick(format!("{file}: mecânica {key}: history {pt}"), format!("{file}: mechanic {key}: history {en}"));
        let entries = history.as_sequence().ok_or_else(|| err("deve ser uma lista".into(), "must be a list".into()))?; // i18n-ignore: par pt/en
        let mut best: Option<(i64, &yaml_serde::Mapping)> = None;
        for e in entries {
            let map = e.as_mapping().ok_or_else(|| err("entrada deve ser um mapa".into(), "entry must be a map".into()))?; // i18n-ignore: par pt/en
            for bad in ["key", "type", "history"] {
                if map.contains_key(bad) {
                    return Err(err(format!("não aceita `{bad}` numa entrada"), format!("does not accept `{bad}` in an entry"))); // i18n-ignore: par pt/en
                }
            }
            let until = map
                .get("until")
                .and_then(Value::as_str)
                .and_then(crate::timestamp::parse_utc)
                .ok_or_else(|| err("precisa de `until` com data ISO UTC (2026-11-07T15:00:00Z)".into(), "needs `until` with an ISO UTC date (2026-11-07T15:00:00Z)".into()))?; // i18n-ignore: par pt/en
            if until > start_ms && best.is_none_or(|(b, _)| until < b) {
                best = Some((until, map));
            }
        }
        Ok(best.map(|(_, map)| map.iter().filter(|(k, _)| k.as_str() != Some("until")).map(|(k, v)| (k.clone(), v.clone())).collect()))
    }
}

fn file_stem(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

fn difficulty_key(id: u32) -> Option<&'static str> {
    match id {
        14 | 17 => Some("normal"),
        15 => Some("heroic"),
        16 => Some("mythic"),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// Ajustes do usuário

/// Campos de uma mecânica que o usuário pode ajustar sem editar a regra.
pub const TUNABLE_FIELDS: &[&str] = &["severity", "tolerance", "warn_stacks", "lethal_stacks", "max_delay", "target_s", "max_s", "roles", "tip", "message", "focus"];

/// Ajustes de um boss: uma camada por cima da regra (só o que mudou), para os ajustes
/// continuarem valendo quando a regra do app for atualizada.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Tuning {
    pub encounter_id: u32,
    /// nome do boss (para regras criadas em bosses sem regra no app)
    #[serde(default)]
    pub name: Option<String>,
    /// key da mecânica -> campos ajustados (`enabled: false` desliga)
    #[serde(default)]
    pub mechanics: BTreeMap<String, serde_json::Map<String, serde_json::Value>>,
    /// mecânicas criadas pelo usuário, no mesmo formato do YAML
    #[serde(default)]
    pub custom: Vec<serde_json::Value>,
}

fn to_yaml(v: &serde_json::Value) -> Value {
    yaml_serde::to_value(v).unwrap_or(Value::Null)
}

impl RuleSet {
    /// Mecânicas como estão no arquivo (sem ajustes nem overrides), para a tela de ajustes.
    pub fn raw_mechanics(&self) -> &[Value] {
        &self.mechanics
    }

    /// Esta regra com os ajustes aplicados (e as mecânicas criadas pelo usuário no fim).
    fn tuned(&self, t: &Tuning) -> Result<RuleSet, String> {
        let mut mechanics = Vec::new();
        for raw in &self.mechanics {
            let key = raw.get("key").and_then(Value::as_str).unwrap_or_default();
            let Some(ov) = t.mechanics.get(key) else {
                mechanics.push(raw.clone());
                continue;
            };
            if ov.get("enabled").and_then(serde_json::Value::as_bool) == Some(false) {
                continue;
            }
            let mut m = raw.clone();
            let Some(map) = m.as_mapping_mut() else { continue };
            let mut changed = Vec::new();
            for field in TUNABLE_FIELDS {
                let Some(val) = ov.get(*field) else { continue };
                map.insert(Value::from(*field), to_yaml(val));
                // o ajuste vale em todas as dificuldades: sai dos `overrides` da regra
                if let Some(ovs) = map.get_mut("overrides").and_then(Value::as_mapping_mut) {
                    for (_, diff) in ovs.iter_mut() {
                        if let Some(d) = diff.as_mapping_mut() {
                            d.remove(*field);
                        }
                    }
                }
                if *field != "focus" {
                    changed.push(Value::from(*field));
                }
            }
            map.insert(Value::from("tuned"), Value::Sequence(changed));
            mechanics.push(m);
        }
        for c in &t.custom {
            let mut m = to_yaml(c);
            if let Some(map) = m.as_mapping_mut() {
                map.insert(Value::from("custom"), Value::Bool(true));
            }
            mechanics.push(m);
        }
        let set = RuleSet { file: format!("{} + ajustes", self.file), mechanics, ..self.clone() };
        set.validate()?;
        Ok(set)
    }
}

/// Conjunto de regras disponíveis (embutidas + pasta do usuário + ajustes).
#[derive(Debug, Clone, Default)]
pub struct RuleBook {
    pub sets: Vec<RuleSet>,
    pub errors: Vec<String>,
    /// regras de boss com os ajustes do usuário aplicados, por encounter_id
    tuned: HashMap<u32, RuleSet>,
}

impl RuleBook {
    /// Só as regras embutidas são compartilhadas. Quem aplica um ajuste recebe uma cópia.
    /// Erros de leitura são localizados, então não guardamos um livro com erros.
    pub fn embedded_shared() -> std::borrow::Cow<'static, Self> {
        use std::borrow::Cow;
        static BASE: std::sync::OnceLock<RuleBook> = std::sync::OnceLock::new();
        if let Some(book) = BASE.get() {
            return Cow::Borrowed(book);
        }
        let book = Self::embedded();
        if !book.errors.is_empty() {
            return Cow::Owned(book);
        }
        Cow::Borrowed(BASE.get_or_init(|| book))
    }

    pub fn embedded() -> Self {
        let mut book = RuleBook::default();
        for (file, src) in embedded::EMBEDDED {
            book.add(file, src);
        }
        book
    }

    /// Carrega `*.yaml` de uma pasta; regras com o mesmo `encounter_id` substituem as embutidas.
    pub fn load_dir(&mut self, dir: &Path) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for e in entries.flatten() {
            let p = e.path();
            if p.is_dir() {
                self.load_dir(&p);
            } else if p.extension().is_some_and(|x| x == "yaml" || x == "yml") {
                match std::fs::read_to_string(&p) {
                    Ok(src) => self.add(&p.display().to_string(), &src),
                    Err(err) => self.errors.push(format!("{}: {err}", p.display())),
                }
            }
        }
    }

    fn add(&mut self, file: &str, src: &str) {
        match RuleSet::parse(file, src) {
            Ok(set) => {
                // mesmo encounter_id (ou mesmo nome de arquivo global) substitui
                self.sets.retain(|s| {
                    if set.global {
                        !(s.global && file_stem(&s.file) == file_stem(&set.file))
                    } else {
                        s.encounter_id.is_none() || s.encounter_id != set.encounter_id
                    }
                });
                self.sets.push(set);
            }
            Err(e) => self.errors.push(e),
        }
    }

    /// Aplica os ajustes de um boss. Ajuste inválido vai para `errors` e o boss usa a regra padrão.
    pub fn apply_tuning(&mut self, t: &Tuning) -> Result<(), String> {
        let base = self.base(t.encounter_id).cloned().unwrap_or_else(|| RuleSet {
            file: format!("ajustes/{}", t.encounter_id),
            name: t.name.clone().unwrap_or_else(|| format!("encounter {}", t.encounter_id)),
            encounter_id: Some(t.encounter_id),
            global: false,
            mechanics: Vec::new(),
            phases: Vec::new(),
            replay_npcs: Vec::new(),
            unit_clears: Vec::new(),
            seen_units: Vec::new(),
            unit_looks: Vec::new(),
        });
        match base.tuned(t) {
            Ok(set) => {
                self.tuned.insert(t.encounter_id, set);
                Ok(())
            }
            Err(e) => {
                let msg = crate::i18n::pick(format!("ajustes do boss {}: {e}", t.encounter_id), format!("boss adjustments {}: {e}", t.encounter_id));
                self.errors.push(msg.clone());
                Err(msg)
            }
        }
    }

    /// Carrega os ajustes (`<encounter_id>.json`) de uma pasta.
    pub fn load_tuning_dir(&mut self, dir: &Path) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for e in entries.flatten() {
            let p = e.path();
            if p.extension().is_none_or(|x| x != "json") {
                continue;
            }
            let parsed = std::fs::read_to_string(&p).map_err(|e| e.to_string()).and_then(|s| serde_json::from_str::<Tuning>(&s).map_err(|e| e.to_string()));
            match parsed {
                Ok(t) => {
                    let _ = self.apply_tuning(&t);
                }
                Err(err) => self.errors.push(format!("{}: {err}", p.display())),
            }
        }
    }

    /// O padrão de cada mecânica para a camada de leitura da interface (nome, apelido do boss e
    /// gravidade, com a de cada dificuldade): `[{ encounterId, mechanics: [...] }]`. As regras
    /// globais vão com `encounterId` 0.
    pub fn view_base(&self) -> serde_json::Value {
        let sets = self.sets.iter().filter(|s| s.global || s.encounter_id.is_some()).map(|s| {
            let mechanics: Vec<serde_json::Value> = s
                .mechanics
                .iter()
                .filter_map(|raw| {
                    let m = serde_json::to_value(raw).ok()?;
                    let mut out = serde_json::Map::new();
                    for f in ["key", "name", "callout", "severity"] {
                        if let Some(v) = m.get(f) {
                            out.insert(f.into(), v.clone());
                        }
                    }
                    out.entry("severity").or_insert_with(|| default_severity().into());
                    // gravidade por dificuldade (`overrides: { mythic: { severity: wipe } }`)
                    let by: serde_json::Map<String, serde_json::Value> = m
                        .get("overrides")
                        .and_then(serde_json::Value::as_object)
                        .map(|o| o.iter().filter_map(|(d, v)| Some((d.clone(), v.get("severity")?.clone()))).collect())
                        .unwrap_or_default();
                    if !by.is_empty() {
                        out.insert("bySeverity".into(), by.into());
                    }
                    out.get("key")?;
                    Some(out.into())
                })
                .collect();
            serde_json::json!({ "encounterId": if s.global { 0 } else { s.encounter_id.unwrap_or(0) }, "mechanics": mechanics })
        });
        serde_json::Value::Array(sets.collect())
    }

    /// Regra do boss sem ajustes (o padrão, para a tela de ajustes).
    pub fn base(&self, encounter_id: u32) -> Option<&RuleSet> {
        self.sets.iter().find(|s| !s.global && s.encounter_id == Some(encounter_id))
    }

    pub fn find(&self, encounter_id: u32, name: &str) -> Option<&RuleSet> {
        if let Some(t) = self.tuned.get(&encounter_id) {
            return Some(t);
        }
        let boss = self.sets.iter().filter(|s| !s.global);
        boss.clone()
            .find(|s| s.encounter_id == Some(encounter_id))
            .or_else(|| boss.clone().find(|s| s.encounter_id.is_none() && s.name.eq_ignore_ascii_case(name)))
    }

    /// Regras do boss (se houver) + regras globais.
    pub fn for_encounter(&self, encounter_id: u32, name: &str) -> Vec<&RuleSet> {
        let mut out: Vec<&RuleSet> = self.find(encounter_id, name).into_iter().collect();
        out.extend(self.sets.iter().filter(|s| s.global));
        out
    }
}

// ---------------------------------------------------------------------------
// Avaliação

#[derive(Clone, Copy, PartialEq, Eq)]
enum Hook {
    Damage,
    Fail,
    Aura,
    SoakAura,
    Cast,
    Enrage,
    HitAura,
}

#[derive(Clone, Default)]
struct PlayerHits {
    name: String,
    count: u32,
    amount: i64,
    stacks: u32,
    max_stacks: u32,
    first_t: Option<i64>,
    /// momento de cada acerto (para marcar no replay)
    times: Vec<i64>,
    /// ocorrências: acertos separados por mais de INCIDENT_GAP_MS
    incidents: u32,
    last_t: Option<i64>,
}

#[derive(Clone, Default)]
struct MechState {
    players: HashMap<String, PlayerHits>,
    /// jogadores que cortaram (interrupt) ou soakaram
    credits: HashMap<String, PlayerHits>,
    failures: u32,
    /// momentos das falhas coletivas (explosão, cast não cortado, enrage)
    fail_times: Vec<i64>,
    last_fail_t: Option<i64>,
    last_burst_t: Option<i64>,
    events: Vec<MechanicEvent>,
    snapshots: Vec<Positions>,
    casts: Vec<CastOutcome>,
    dispels: Vec<DispelOutcome>,
    /// dispel: último debuff de cada player (índice em `dispels`), ainda sem veredito
    open_dispels: HashMap<String, usize>,
    /// dispel: quando o debuff saiu (o SPELL_DISPEL vem logo depois da remoção)
    dispel_removed: HashMap<usize, i64>,
    /// phase_duration: janelas da aura no boss (a última pode estar aberta)
    phases: Vec<PhaseWindow>,
    /// exclusive_auras: stacks atuais de cada (player, aura) e os pulsos (stack nova) em ordem
    aura_stacks: HashMap<(String, u32), u32>,
    pulses: Vec<(i64, u32, String, String)>,
    /// hit_aura_id com confirm_aura: acertos esperando a confirmação (t, guid, nome)
    pending_hits: Vec<(i64, String, String)>,
    /// stack_limit com sources: cada mudança de stack (t, guid, antes, depois)
    stack_changes: Vec<(i64, String, u32, u32)>,
    /// texto do culpado escrito pela própria análise (ex.: qual orb levou até onde)
    blame_texts: HashMap<String, Text>,
    /// pairing: encontros com soma errada
    pairings: Vec<PairFault>,
    /// stack_limit: stacks de cada player a cada mudança (para o replay)
    stack_hist: HashMap<String, Vec<(i64, u32)>>,
}

#[derive(Clone)]
pub struct RuleTracker {
    /// arquivos de regra usados (boss primeiro, depois globais)
    pub files: Vec<String>,
    mechs: Vec<Mechanic>,
    /// spells que contam como golpe de explosão (`is_blast_spell`), ordenados, uma vez por pull
    blast_ids: Vec<u32>,
    state: Vec<MechState>,
    hooks: HashMap<u32, Vec<(usize, Hook)>>,
    /// auras que alguma regra precisa acompanhar (requires_aura, excludes_aura, culprit_auras)
    watched_auras: HashSet<u32>,
    /// auras que marcam falha ao cair num player (`fail_aura_ids`)
    fail_auras: HashSet<u32>,
    /// (guid, aura) -> (aplicada em, removida em)
    auras: HashMap<(String, u32), (i64, Option<i64>)>,
    /// remoções de auras acompanhadas: (t, aura, guid, nome) — para achar culpados depois
    removals: Vec<(i64, u32, String, String)>,
    /// auras de confirm_aura e os momentos em que mudaram de stack em cada player
    confirm_auras: HashSet<u32>,
    confirm_changes: HashMap<(String, u32), Vec<i64>>,
    /// mecânicas citadas em sources/removed_by de algum stack_limit e cada acerto delas (t, guid, mecânica)
    touch_mechs: HashSet<usize>,
    touches: Vec<(i64, String, usize)>,
    /// mecânica com `orbs` (só uma por pull) e o que o pull mostrou dos orbs
    orbs: Option<(usize, OrbLog)>,
    /// mecânica com `pairing` (só uma por pull) e os stacks e posições de quem teve o debuff
    pairing: Option<(usize, PairLog)>,
    /// mecânica com `gaze` (só uma por pull): fixações, posições e direção de cada player
    gaze: Option<(usize, GazeLog)>,
    /// mecânica com `assign` (só uma por pull): alvos, portadores e posições
    assign: Option<(usize, AssignLog)>,
    /// caminhos dos fantasmas já simulados (`ghost_paths`), para não simular de novo no `finish`
    ghost_cache: Option<Vec<crate::gaze::GhostPath>>,
    /// fases do boss (keys), o cast que abre cada uma e a fase atual
    phase_keys: Vec<String>,
    replay_npcs: Vec<u32>,
    unit_clears: Vec<UnitClear>,
    seen_units: Vec<SeenUnit>,
    unit_looks: Vec<crate::report::UnitLook>,
    phase_names: Vec<String>,
    phase_starts: HashMap<u32, usize>,
    phase: usize,
    /// (t, fase) de cada troca de fase
    phase_log: Vec<(i64, usize)>,
    /// npcs cuja vida é o progresso de cada fase (vazio = a vida do boss de sempre)
    phase_hp: Vec<Vec<u32>>,
    /// npc que, ao zerar, abre a fase
    phase_zero: HashMap<u32, usize>,
    /// spell de dano -> (mecânica, ms que a marca fica no chão) para o replay
    ground: HashMap<u32, (usize, i64)>,
}

impl RuleTracker {
    /// `start_ms`: início do pull (epoch ms, UTC), para o `history` das mecânicas.
    pub fn new(sets: &[&RuleSet], difficulty_id: u32, start_ms: i64) -> Result<Self, String> {
        let mut mechs = Vec::new();
        for set in sets {
            mechs.extend(set.mechanics_for(difficulty_id, start_ms)?);
        }
        let mut hooks: HashMap<u32, Vec<(usize, Hook)>> = HashMap::default();
        let mut watched_auras = HashSet::default();
        let mut fail_auras = HashSet::default();
        for (i, m) in mechs.iter().enumerate() {
            let d = &m.detect;
            let mut add = |id: Option<u32>, h: Hook| {
                if let Some(id) = id {
                    hooks.entry(id).or_default().push((i, h));
                }
            };
            d.damage_ids.iter().for_each(|id| add(*id, Hook::Damage));
            d.fail_ids.iter().for_each(|id| add(*id, Hook::Fail));
            d.fail_aura_ids.iter().for_each(|&id| add(Some(id), Hook::Fail));
            fail_auras.extend(d.fail_aura_ids.iter().copied());
            add(d.aura_id, Hook::Aura);
            add(d.soak_aura_id, Hook::SoakAura);
            add(d.cast_id, Hook::Cast);
            add(d.enrage_aura_id, Hook::Enrage);
            d.aura_ids.iter().for_each(|id| add(Some(*id), Hook::Aura));
            add(d.hit_aura_id, Hook::HitAura);
            watched_auras.extend(d.requires_aura.iter().chain(&d.excludes_aura).chain(&d.culprit_auras));
        }
        let mut blast_ids: Vec<u32> = mechs
            .iter()
            .filter_map(|m| m.blast.as_ref().map(|b| (b, m)))
            .flat_map(|(b, m)| b.event_ids.iter().copied().chain(m.detect.damage_ids.iter().flatten().copied()))
            .collect();
        blast_ids.sort_unstable();
        blast_ids.dedup();
        let state = mechs.iter().map(|_| MechState::default()).collect();
        let files = sets.iter().map(|s| s.file.clone()).collect();
        let confirm_auras = mechs.iter().filter_map(|m| m.detect.confirm_aura).collect();
        let touch_mechs = mechs
            .iter()
            .filter(|m| m.kind == MechanicType::StackLimit)
            .flat_map(|m| m.sources.iter().chain(&m.removed_by))
            .filter_map(|k| mechs.iter().position(|x| &x.key == k))
            .collect();
        let orbs = mechs.iter().position(|m| m.detect.orbs.is_some()).map(|i| (i, OrbLog::default()));
        let pairing = mechs.iter().position(|m| m.detect.pairing.is_some()).map(|i| (i, PairLog::default()));
        let gaze = mechs.iter().position(|m| m.detect.gaze.is_some()).map(|i| (i, GazeLog::new()));
        let assign = mechs.iter().position(|m| m.detect.assign.is_some()).map(|i| (i, AssignLog::default()));
        // fases: o cast que abre cada uma (só as do boss, o primeiro arquivo)
        let phase_keys: Vec<String> = sets.first().map(|s| s.phases.iter().map(|p| p.0.clone()).collect()).unwrap_or_default();
        let phase_names: Vec<String> = sets.first().map(|s| s.phases.iter().map(|p| p.1.clone()).collect()).unwrap_or_default();
        let phase_hp: Vec<Vec<u32>> = sets.first().map(|s| s.phases.iter().map(|p| p.3.clone()).collect()).unwrap_or_default();
        let phase_zero: HashMap<u32, usize> = sets.first().map(|s| s.phases.iter().enumerate().filter_map(|(i, p)| p.4.map(|n| (n, i))).collect()).unwrap_or_default();
        let mut phase_starts = HashMap::default();
        for (pi, (_, _, cast, _, _)) in sets.first().map(|s| s.phases.as_slice()).unwrap_or(&[]).iter().enumerate() {
            if let Some(id) = cast.as_ref().and_then(|k| mechs.iter().find(|m| &m.key == k)).and_then(|m| m.detect.cast_id) {
                phase_starts.insert(id, pi);
            }
        }
        let mut ground = HashMap::default();
        for (i, m) in mechs.iter().enumerate() {
            if let Some(ms) = m.ground_linger_ms() {
                for id in m.detect.damage_ids.iter().flatten() {
                    ground.entry(*id).or_insert((i, ms));
                }
            }
        }
        let replay_npcs = sets.first().map(|s| s.replay_npcs.clone()).unwrap_or_default();
        let unit_clears = sets
            .first()
            .map(|s| {
                s.unit_clears
                    .iter()
                    .map(|c| UnitClear {
                        npc: c.npc,
                        // o raio de quem limpa: o do soak (ou da área) da mecânica
                        cleared_by: c.cleared_by.as_ref().and_then(|k| {
                            let i = mechs.iter().position(|m| &m.key == k)?;
                            let r = mechs[i].soak.as_ref().map(|s| s.radius).or(mechs[i].area.as_ref().map(|a| a.radius))?;
                            Some((i, r))
                        }),
                        lifetime_ms: c.lifetime_s.map(|s| (s * 1000.0) as i64),
                        until_last_line: c.until_last_line,
                        by_aura: c.by_aura,
                    })
                    .collect()
            })
            .unwrap_or_default();
        let seen_units = sets.first().map(|s| s.seen_units.clone()).unwrap_or_default();
        let unit_looks = sets.first().map(|s| s.unit_looks.clone()).unwrap_or_default();
        Ok(RuleTracker {
            unit_looks,
            replay_npcs,
            unit_clears,
            seen_units,
            phase_keys,
            phase_names,
            phase_hp,
            phase_zero,
            phase_starts,
            phase: 0,
            phase_log: Vec::new(),
            ground,
            orbs,
            pairing,
            gaze,
            assign,
            ghost_cache: None,
            files,
            mechs,
            blast_ids,
            state,
            hooks,
            watched_auras,
            fail_auras,
            auras: HashMap::default(),
            removals: Vec::new(),
            confirm_auras,
            confirm_changes: HashMap::default(),
            touch_mechs,
            touches: Vec::new(),
        })
    }

    /// `requires_aura`: tinha a aura (há AURA_GRACE_MS) quando o golpe veio, ou ela caiu junto com o golpe
    /// (até AURA_SAME_HIT_MS antes), depois de ficar AURA_GRACE_MS nele.
    fn had_aura_at_hit(&self, guid: &str, aura: u32, t: i64) -> bool {
        self.auras.get(&(guid.to_string(), aura)).is_some_and(|&(applied, removed)| match removed {
            None => t - applied >= AURA_GRACE_MS,
            Some(r) => (0..=AURA_SAME_HIT_MS).contains(&(t - r)) && r - applied >= AURA_GRACE_MS,
        })
    }

    /// O player está com a aura ou a perdeu há menos de AURA_GRACE_MS?
    fn has_or_just_lost(&self, guid: &str, aura: u32, t: i64) -> bool {
        self.auras
            .get(&(guid.to_string(), aura))
            .is_some_and(|&(_, removed)| removed.is_none_or(|r| t - r <= AURA_GRACE_MS))
    }

    /// Acerto deste spell marca o chão no replay: (chave, nome da mecânica, ms que a marca fica).
    /// Quando cada fase começou (a primeira no pull).
    pub fn phase_marks(&self) -> Vec<crate::report::PhaseMark> {
        let mark = |t: i64, i: usize| crate::report::PhaseMark { t, key: self.phase_keys[i].clone(), name: self.phase_names[i].clone() };
        if self.phase_keys.is_empty() {
            return Vec::new();
        }
        std::iter::once(mark(0, 0)).chain(self.phase_log.iter().map(|&(t, i)| mark(t, i))).collect()
    }

    /// Spells das mecânicas do boss (dano, debuffs, falhas) -> chave da mecânica.
    pub fn rule_spells(&self) -> std::collections::BTreeMap<u32, String> {
        let mut out = std::collections::BTreeMap::new();
        for m in self.mechs.iter().filter(|m| m.kind != MechanicType::Unavoidable) {
            let d = &m.detect;
            let ids = d.damage_ids.iter().chain(&d.fail_ids).flatten().copied().chain(d.fail_aura_ids.iter().copied()).chain(d.aura_id).chain(d.aura_ids.iter().copied()).chain(d.soak_aura_id).chain(d.hit_aura_id).chain(d.confirm_aura);
            for id in ids {
                out.entry(id).or_insert_with(|| m.key.clone());
            }
        }
        out
    }

    /// Mecânica "de chão" cujo dano é um DoT: marca na aplicação do debuff, não nos ticks.
    pub fn ground_is_dot(&self, spell_id: u32) -> bool {
        self.ground.get(&spell_id).is_some_and(|&(i, _)| matches!(self.mechs[i].ground, Some(GroundSpec::Spec { dot: true, .. })))
    }

    pub fn ground_for(&self, spell_id: u32) -> Option<(&str, &str, i64)> {
        let &(i, ms) = self.ground.get(&spell_id)?;
        let m = &self.mechs[i];
        // marca só nas fases da regra (ex.: o machado no chão é só da P1; depois é só o DoT)
        if let Some(GroundSpec::Spec { phases, .. }) = &m.ground {
            if !phases.is_empty() && !self.phase_keys.get(self.phase).is_some_and(|k| phases.contains(k)) {
                return None;
            }
        }
        Some((m.key.as_str(), m.name.as_str(), ms))
    }

    pub fn ground_contour_cell(&self, spell_id: u32) -> Option<f32> {
        let &(index, _) = self.ground.get(&spell_id)?;
        match self.mechs[index].ground {
            Some(GroundSpec::Spec { contour_cell_yd, .. }) => contour_cell_yd.filter(|cell| cell.is_finite() && *cell > 0.0),
            _ => None,
        }
    }

    pub fn blast_specs(&self) -> Vec<BlastInfo> {
        self.mechs.iter().filter_map(|mechanic| Some(BlastInfo {
            key: mechanic.key.clone(), name: mechanic.name.clone(),
            spell_id: mechanic.detect.damage_ids.iter().flatten().next().copied()?,
            spec: mechanic.blast.clone()?,
        })).collect()
    }

    pub fn is_blast_spell(&self, spell_id: u32) -> bool {
        self.blast_ids.binary_search(&spell_id).is_ok()
    }

    /// Chave e nome da mecânica que causa dano com este spell (para anotar golpes finais).
    pub fn mechanic_for_damage(&self, spell_id: u32) -> Option<(&str, &str)> {
        self.hooks.get(&spell_id)?.iter().find_map(|(i, h)| {
            matches!(h, Hook::Damage | Hook::Fail)
                .then(|| (self.mechs[*i].key.as_str(), self.mechs[*i].name.as_str()))
        })
    }

    /// Mecânica cuja falha este spell representa: `fail_ids`, dano de mecânica evitável
    /// ou dano do debuff acumulativo (stack_limit). Unavoidable não conta.
    /// `amount` = dano do hit (com absorvido), para regras com `min_amount`.
    pub fn failure_mechanic(&self, spell_id: u32, amount: i64) -> Option<(&str, &str)> {
        self.hooks.get(&spell_id)?.iter().find_map(|(i, h)| {
            let m = &self.mechs[*i];
            // regra que depende de aura não dá para confirmar só pelo spell
            let d = &m.detect;
            if d.requires_aura.is_some() || d.excludes_aura.is_some() || d.min_amount.is_some_and(|min| amount < min) {
                return None;
            }
            let is_failure = *h == Hook::Fail
                || (*h == Hook::Damage && (m.kind.per_hit_blame() || m.kind == MechanicType::StackLimit));
            is_failure.then_some((m.key.as_str(), m.name.as_str()))
        })
    }

    /// Última falha coletiva da mecânica até `t`.
    pub fn last_failure_before(&self, key: &str, t: i64) -> Option<i64> {
        let i = self.mechs.iter().position(|m| m.key == key)?;
        self.state[i].fail_times.iter().copied().filter(|&f| f <= t).max()
    }

    /// Mecânica (nome, dica) a que pertence uma aura.
    pub fn aura_mechanic(&self, spell_id: u32) -> Option<(&str, &Text)> {
        self.hooks.get(&spell_id)?.iter().find_map(|(i, h)| {
            matches!(h, Hook::Aura | Hook::SoakAura | Hook::Enrage)
                .then(|| (self.mechs[*i].name.as_str(), &self.mechs[*i].tip))
        })
    }

    /// Primeira falha coletiva registrada (para apontar o gatilho do wipe).
    pub fn failure_times(&self) -> Vec<(i64, &str, &str)> {
        let mut out: Vec<(i64, &str, &str)> = self
            .mechs
            .iter()
            .zip(&self.state)
            .flat_map(|(m, st)| st.fail_times.iter().map(move |&t| (t, m.key.as_str(), m.name.as_str())))
            .collect();
        out.sort_by_key(|x| x.0);
        out
    }

    /// Devolve as mecânicas (índices) que registraram uma falha coletiva nova com este hit.
    pub fn on_damage(&mut self, spell_id: u32, guid: &str, name: &str, amount: i64, t: i64) -> Vec<usize> {
        let mut failed = Vec::new();
        let Some(hooks) = self.hooks.get(&spell_id) else { return failed };
        for &(i, hook) in hooks {
            let m = &self.mechs[i];
            if m.detect.min_amount.is_some_and(|min| amount < min) {
                continue;
            }
            if let Some(aura) = m.detect.excludes_aura {
                if self.has_or_just_lost(guid, aura, t) {
                    continue;
                }
            }
            if hook == Hook::Damage {
                if let Some(aura) = m.detect.requires_aura {
                    if !self.had_aura_at_hit(guid, aura, t) {
                        continue;
                    }
                }
            }
            if self.touch_mechs.contains(&i) {
                self.touches.push((t, guid.to_string(), i));
            }
            // falha só com a aura mudando de stack junto (ex.: a explosão aplica Venom Rupture; os
            // ticks seguintes do mesmo DoT, também gigantes, não)
            if hook == Hook::Fail {
                if let Some(aura) = m.detect.confirm_aura {
                    let changes = self.confirm_changes.get(&(guid.to_string(), aura));
                    if !changes.is_some_and(|c| c.iter().rev().any(|&x| (t - x).abs() <= CONFIRM_MS)) {
                        continue;
                    }
                }
            }
            let st = &mut self.state[i];
            match hook {
                Hook::Fail => {
                    let new_burst = st.last_fail_t.is_none_or(|last| t - last > BURST_MS);
                    if new_burst {
                        st.failures += 1;
                        st.fail_times.push(t);
                        let n = &m.name;
                        push_event(st, t, None, tx!("{n} (falha)", "{n} (failure)"));
                        failed.push(i);
                    }
                    st.last_fail_t = Some(t);
                    // failure_event / culprit_auras: a lista é só de culpados (resolvidos no finish),
                    // não de quem foi atingido
                    if m.detect.culprit_auras.is_empty() && m.kind != MechanicType::FailureEvent {
                        bump(&mut st.players, guid, name, amount, t);
                    }
                }
                Hook::Damage => {
                    if m.ignore_first_hit_in_burst {
                        let new_burst = st.last_burst_t.is_none_or(|last| t - last > BURST_MS);
                        st.last_burst_t = Some(t);
                        if new_burst {
                            continue; // primeiro hit da rajada = alvo da mecânica
                        }
                    }
                    if m.kind.per_hit_blame() {
                        bump(&mut st.players, guid, name, amount, t);
                        push_event(st, t, Some(name), Text::same(m.name.clone()));
                    } else if matches!(m.kind, MechanicType::Soak | MechanicType::TankSoak) {
                        bump(&mut st.credits, guid, name, amount, t);
                    }
                }
                _ => {}
            }
        }
        failed
    }

    /// A aura caiu num player: é a falha de alguma mecânica (`fail_aura_ids`)? Mesmo caminho do dano em
    /// `fail_ids`, sem valor.
    pub fn on_fail_aura(&mut self, spell_id: u32, guid: &str, name: &str, t: i64) -> Vec<usize> {
        if !self.fail_auras.contains(&spell_id) {
            return Vec::new();
        }
        self.on_damage(spell_id, guid, name, 0, t)
    }

    /// Hit que não causou dano (absorvido inteiro, imune): não conta como erro nas regras, mas
    /// ainda aplica o debuff, então serve de origem para os stacks de um stack_limit.
    pub fn on_missed(&mut self, spell_id: u32, guid: &str, t: i64) {
        let Some(hooks) = self.hooks.get(&spell_id) else { return };
        for &(i, hook) in hooks {
            if !matches!(hook, Hook::Damage | Hook::Fail) || !self.touch_mechs.contains(&i) {
                continue;
            }
            let d = &self.mechs[i].detect;
            if d.min_amount.is_some()
                || d.excludes_aura.is_some_and(|a| self.has_or_just_lost(guid, a, t))
                || (hook == Hook::Damage && d.requires_aura.is_some_and(|a| !self.had_aura_at_hit(guid, a, t)))
            {
                continue;
            }
            self.touches.push((t, guid.to_string(), i));
        }
    }

    /// Guarda as posições no momento de uma falha coletiva (só as primeiras de cada mecânica).
    pub fn add_snapshot(&mut self, mech: usize, snap: Positions) {
        let st = &mut self.state[mech];
        if st.snapshots.len() < MAX_SNAPSHOTS {
            st.snapshots.push(snap);
        }
    }

    /// Aura aplicada/removida em qualquer unidade. `stacks` = 0 na remoção total.
    pub fn on_aura(&mut self, spell_id: u32, guid: &str, name: &str, stacks: u32, is_player: bool, t: i64) {
        // aplicação ou dose (para cima ou para baixo); a remoção total (limpeza) não confirma
        if is_player && stacks > 0 && self.confirm_auras.contains(&spell_id) {
            self.confirm_changes.entry((guid.to_string(), spell_id)).or_default().push(t);
        }
        if let Some((i, log)) = &mut self.orbs {
            if let (true, Some(cfg)) = (is_player, &self.mechs[*i].detect.orbs) {
                log.on_aura(cfg, spell_id, guid, name, stacks, t);
            }
        }
        if let Some((i, log)) = &mut self.pairing {
            if let (true, Some(cfg)) = (is_player, &self.mechs[*i].detect.pairing) {
                log.on_aura(cfg, spell_id, guid, name, stacks, t);
            }
        }
        if self.watched_auras.contains(&spell_id) {
            let key = (guid.to_string(), spell_id);
            if stacks > 0 {
                // dose nova não muda quando a aura começou
                match self.auras.get_mut(&key) {
                    Some(span) if span.1.is_none() => {}
                    _ => {
                        self.auras.insert(key, (t, None));
                    }
                }
            } else {
                if let Some(span) = self.auras.get_mut(&key) {
                    span.1 = Some(t);
                }
                if is_player {
                    self.removals.push((t, spell_id, guid.to_string(), name.to_string()));
                }
            }
        }
        let Some(hooks) = self.hooks.get(&spell_id) else { return };
        for &(i, hook) in hooks {
            let m = &self.mechs[i];
            let st = &mut self.state[i];
            match hook {
                Hook::Aura if is_player && m.kind == MechanicType::StackLimit => {
                    let p = st.players.entry(guid.to_string()).or_default();
                    if p.name.is_empty() {
                        p.name = name.to_string();
                    }
                    if !m.sources.is_empty() && stacks != p.stacks {
                        st.stack_changes.push((t, guid.to_string(), p.stacks, stacks));
                    }
                    if stacks != p.stacks {
                        st.stack_hist.entry(guid.to_string()).or_default().push((t, stacks));
                    }
                    p.stacks = stacks;
                    if stacks > p.max_stacks {
                        p.max_stacks = stacks;
                        let warn = m.warn_stacks.unwrap_or(u32::MAX);
                        if stacks == warn || m.lethal_stacks == Some(stacks) {
                            p.first_t.get_or_insert(t);
                            let n = &m.name;
                            push_event(st, t, Some(name), tx!("{stacks} stacks de {n}", "{stacks} stacks of {n}"));
                        }
                    }
                }
                Hook::SoakAura if is_player && stacks > 0 => bump(&mut st.credits, guid, name, 0, t),
                Hook::Aura if is_player && m.kind == MechanicType::Dispel => {
                    let open = st.open_dispels.get(guid).copied();
                    if stacks > 0 && open.is_none_or(|i| st.dispel_removed.contains_key(&i)) {
                        // debuff novo: o anterior (se houver) já saiu e pode ser julgado
                        if let Some(i) = open {
                            judge_dispel(m, st, i);
                        }
                        st.open_dispels.insert(guid.to_string(), st.dispels.len());
                        st.dispels.push(DispelOutcome {
                            t,
                            target_guid: guid.to_string(),
                            target: name.to_string(),
                            delay_ms: None,
                            dispelled_by: None,
                            dispelled_by_guid: None,
                        });
                    } else if stacks == 0 {
                        if let Some(i) = open {
                            st.dispel_removed.entry(i).or_insert(t);
                        }
                    }
                }
                // fase: a aura entra no boss no começo e sai quando o raid resolve a mecânica
                // (as duas sentinelas recebem a aura juntas: só a primeira abre a janela)
                Hook::Aura if !is_player && m.kind == MechanicType::PhaseDuration => {
                    let open = st.phases.last().is_some_and(|p| p.end.is_none());
                    if stacks > 0 && !open {
                        st.phases.push(PhaseWindow { start: t, end: None, wiped: false, deaths: 0 });
                    } else if stacks == 0 && open {
                        let p = st.phases.last_mut().unwrap();
                        p.end = Some(t);
                        let secs = (t - p.start) as f64 / 1000.0;
                        let (n, pt, en) = (&m.name, fmt_secs(secs, false), fmt_secs(secs, true));
                        push_event(st, t, None, tx!("{n} em {pt}", "{n} in {en}"));
                    }
                }
                // acerto pela aura: conta já ou espera a confirmação (resolvida no finish)
                Hook::HitAura if is_player && stacks == 1 && m.kind.per_hit_blame() => {
                    if m.detect.confirm_aura.is_some() {
                        st.pending_hits.push((t, guid.to_string(), name.to_string()));
                    } else {
                        bump(&mut st.players, guid, name, 0, t);
                        push_event(st, t, Some(name), Text::same(m.name.clone()));
                        if self.touch_mechs.contains(&i) {
                            self.touches.push((t, guid.to_string(), i));
                        }
                    }
                }
                // pulso = stack nova (aplicação ou dose); a remoção zera
                Hook::Aura if is_player && m.kind == MechanicType::ExclusiveAuras => {
                    let prev = st.aura_stacks.insert((guid.to_string(), spell_id), stacks).unwrap_or(0);
                    if stacks > prev {
                        st.pulses.push((t, spell_id, guid.to_string(), name.to_string()));
                    }
                }
                Hook::Enrage if stacks > 0 => {
                    st.failures += 1;
                    st.fail_times.push(t);
                    let n = &m.name;
                    push_event(st, t, Some(name), tx!("{n} em {name}", "{n} on {name}"));
                }
                _ => {}
            }
        }
    }

    /// Quando o pull começou (epoch ms, UTC): regras com valores de antes de um hotfix usam a data.
    pub fn started_at(mut self, start_ms: i64) -> Self {
        if let Some((_, log)) = &mut self.orbs {
            log.start_ms = Some(start_ms);
        }
        self
    }

    /// Vida de um inimigo chegou a 0 (orbs: boss que explode os que sobraram no chão).
    pub fn on_enemy_zero(&mut self, npc_id: Option<u32>, t: i64) {
        if let Some(&p) = npc_id.and_then(|n| self.phase_zero.get(&n)) {
            if p > self.phase {
                self.phase = p;
                self.phase_log.push((t, p));
            }
        }
        if let (Some((i, log)), Some(npc)) = (&mut self.orbs, npc_id) {
            if let Some(cfg) = &self.mechs[*i].detect.orbs {
                log.on_enemy_zero(cfg, npc, t);
            }
        }
    }

    /// Cast que a regra manda interromper (quem solta entra no replay, com a barra de cast).
    pub fn is_interrupt_cast(&self, spell_id: u32) -> bool {
        self.mechs.iter().any(|m| m.kind == MechanicType::Interrupt && m.detect.cast_id == Some(spell_id))
    }

/// Linha que este cast solta: a forma e a aura que marca o alvo.
    pub fn line_for(&self, cast_id: u32) -> Option<(crate::report::LineShape, Option<u32>)> {
        self.mechs.iter().find_map(|m| m.line.as_ref().filter(|l| l.cast_id == cast_id).map(|l| (crate::report::LineShape { width: l.width }, l.target_aura)))
    }

    /// Aura que um lançador de linha põe no alvo dele.
    pub fn is_line_target_aura(&self, spell_id: u32) -> bool {
        self.mechs.iter().any(|m| m.line.as_ref().is_some_and(|l| l.target_aura == Some(spell_id)))
    }

    /// Mecânica com soak que marca quem soakou com esta aura (`soak_aura_id`): índice.
    pub fn soak_for_aura(&self, spell_id: u32) -> Option<usize> {
        self.mechs.iter().position(|m| m.soak.is_some() && m.detect.soak_aura_id == Some(spell_id))
    }

    /// Mecânica que precisa de onde o player estava no acerto (soak, ou `waves` com `cast_id`) cujo dano é
    /// este spell: índice. `amount` = dano do hit com o absorvido (o mesmo do `on_damage`), para o
    /// `min_amount`; `periodic` = tick (a onda de cast só conta o golpe direto).
    pub fn spot_for(&self, spell_id: u32, amount: i64, periodic: bool) -> Option<usize> {
        self.mechs.iter().position(|m| {
            let cast_wave = m.waves.as_ref().is_some_and(|w| w.cast_id.is_some());
            (m.soak.is_some() || (cast_wave && !periodic))
                && m.detect.damage_ids.iter().flatten().any(|&d| d == spell_id)
                && !m.detect.min_amount.is_some_and(|min| amount < min)
        })
    }

    /// Ondas de cast (`waves.cast_id`), para o passo do fim da análise.
    pub fn cast_waves(&self) -> Vec<CastWaveInfo> {
        self.mechs
            .iter()
            .enumerate()
            .filter_map(|(index, m)| {
                let w = m.waves.as_ref()?;
                Some(CastWaveInfo {
                    index,
                    key: m.key.clone(),
                    name: m.name.clone(),
                    spell_id: m.detect.damage_ids.iter().flatten().next().copied().unwrap_or(0),
                    cast_id: w.cast_id?,
                    start: w.start,
                    speed: w.speed,
                    width: w.width,
                    duration_s: w.duration_s,
                })
            })
            .collect()
    }

    /// Dados do soak da mecânica `i` (para o replay).
    pub fn soak_info(&self, i: usize) -> Option<SoakInfo> {
        let m = self.mechs.get(i)?;
        let s = m.soak.as_ref()?;
        let spell_id = m.detect.damage_ids.iter().flatten().next().copied().unwrap_or(0);
        Some(SoakInfo { key: m.key.clone(), name: m.name.clone(), spell_id, cast_id: m.detect.cast_id, radius: s.radius, players: s.players, ahead: s.ahead })
    }

    /// Soaks que saem do cast e não dos acertos (`soak.ahead` com `cast_id`): índice e dados.
    pub fn cast_soaks(&self) -> Vec<(usize, SoakInfo)> {
        (0..self.mechs.len()).filter_map(|i| self.soak_info(i).filter(|s| s.ahead.is_some() && s.cast_id.is_some()).map(|s| (i, s))).collect()
    }

    /// npcs que entram no replay por regra (`units` com `replay: true`).
    pub fn replay_npcs(&self) -> &[u32] {
        &self.replay_npcs
    }

    /// Ondas da aura (regra com `waves`): chave, nome, spell do acerto e a forma.
    pub fn waves_for_aura(&self, aura: u32) -> Option<(&str, &str, u32, &WaveSpec)> {
        self.mechs.iter().find_map(|m| {
            let w = m.waves.as_ref().filter(|w| w.aura == Some(aura))?;
            Some((m.key.as_str(), m.name.as_str(), m.detect.damage_ids.iter().flatten().next().copied().unwrap_or(0), w))
        })
    }

    /// Cor e ícone de cada tipo de unidade no mapa (`units` com `color` / `icon`).
    pub fn unit_looks(&self) -> &[crate::report::UnitLook] {
        &self.unit_looks
    }

    /// Unidades acompanhadas pelas linhas do log (`units` com `from_first_line` / `count`).
    pub fn seen_units(&self) -> &[SeenUnit] {
        &self.seen_units
    }

    /// Unidades que somem sem UNIT_DIED (`units` com `cleared_by` / `lifetime_s` / `until_last_line` /
    /// `cleared_by_aura`).
    pub fn unit_clears(&self) -> &[UnitClear] {
        &self.unit_clears
    }

    /// Fragmentos para pegar: (key, nome, spell do acerto, aura) de cada mecânica com `pickup`, na ordem.
    pub fn pickup_kinds(&self) -> Vec<crate::report::PickupKind> {
        self.mechs
            .iter()
            .filter_map(|m| {
                let p = m.pickup.as_ref()?;
                Some(crate::report::PickupKind { key: m.key.clone(), name: m.name.clone(), spell_id: p.hit_ids.first().copied().unwrap_or(0), aura: p.aura })
            })
            .collect()
    }

    /// Tipo de fragmento (índice em `pickup_kinds`) cuja aura é esta.
    pub fn pickup_for_aura(&self, aura: u32) -> Option<usize> {
        self.mechs.iter().filter_map(|m| m.pickup.as_ref()).position(|p| p.aura == aura)
    }

    /// Tipo de fragmento (índice em `pickup_kinds`) pego com um acerto deste spell.
    pub fn pickup_for_hit(&self, spell_id: u32) -> Option<usize> {
        self.mechs.iter().filter_map(|m| m.pickup.as_ref()).position(|p| p.hit_ids.contains(&spell_id))
    }

    /// Poças de tamanho conhecido: (key, nome, spell do dano, a regra) de cada mecânica com `pool`.
    pub fn pool_specs(&self) -> Vec<(String, String, u32, PoolSpec)> {
        self.mechs
            .iter()
            .filter_map(|m| Some((m.key.clone(), m.name.clone(), m.detect.damage_ids.iter().flatten().next().copied().unwrap_or(0), m.pool.clone()?)))
            .collect()
    }

    /// Aura de inimigo que o mapa mostra: (key, nome, conta o absorvido).
    pub fn unit_aura_for(&self, aura: u32) -> Option<(&str, &str, bool, bool)> {
        self.mechs.iter().find_map(|m| m.unit_aura.as_ref().filter(|u| u.aura == aura).map(|u| (m.key.as_str(), m.name.as_str(), u.absorb, u.stacks)))
    }

    /// Frontal em cone que este cast solta.
    pub fn cone_for(&self, cast_id: u32) -> Option<ConeShape> {
        self.mechs.iter().find_map(|m| m.cone.as_ref().filter(|c| c.cast_id == cast_id).map(|c| ConeShape { half_angle: c.half_angle, range: c.range }))
    }

    /// Spell que o boss só usa no alvo dele (mostra quem é o alvo do frontal).
    pub fn is_target_spell(&self, spell_id: u32) -> bool {
        self.mechs.iter().any(|m| m.cone.as_ref().is_some_and(|c| c.target_spells.contains(&spell_id)))
    }

    /// Caminho simulado de cada fantasma (mecânica com `gaze.sim`), para o replay: (nome, caminhos).
    pub fn ghost_paths(&mut self) -> Option<(String, Vec<crate::gaze::GhostPath>)> {
        let (i, log) = self.gaze.as_ref()?;
        let cfg = self.mechs[*i].detect.gaze.as_ref()?;
        let paths = crate::gaze::paths(cfg, log, &self.state[*i].fail_times);
        log.write_dump(&self.state[*i].fail_times);
        let name = cfg.sim.as_ref().map_or(String::new(), |s| s.name.clone());
        self.ghost_cache = Some(paths.clone());
        (!paths.is_empty()).then_some((name, paths))
    }

    /// Jardas que o fantasma de cada player andou (a métrica da noite), quem andou mais primeiro.
    fn ghost_yards(&self) -> Option<crate::report::GhostYards> {
        let (i, log) = self.gaze.as_ref()?;
        let cfg = self.mechs[*i].detect.gaze.as_ref()?;
        let sim = cfg.sim.as_ref()?;
        let computed;
        let paths = match &self.ghost_cache {
            Some(p) => p,
            None => {
                computed = crate::gaze::paths(cfg, log, &self.state[*i].fail_times);
                &computed
            }
        };
        if paths.is_empty() {
            return None;
        }
        let mut by: Vec<crate::report::PlayerYards> = Vec::new();
        for p in paths {
            let moved = p.moved();
            match by.iter_mut().find(|x| x.guid == p.owner) {
                Some(x) => {
                    x.yards += moved;
                    x.ghosts += 1;
                }
                None => by.push(crate::report::PlayerYards { guid: p.owner.clone(), name: log.name(&p.owner).to_string(), yards: moved, ghosts: 1 }),
            }
        }
        for x in &mut by {
            x.yards = (x.yards * 10.0).round() / 10.0;
        }
        by.sort_by(|a, b| b.yards.total_cmp(&a.yards).then(a.name.cmp(&b.name)));
        Some(crate::report::GhostYards { spell_id: cfg.fixate_aura, name: sim.name.clone(), players: by })
    }

    /// A análise precisa da posição dos players a cada instante (orbs carregados)?
    pub fn wants_positions(&self) -> bool {
        self.orbs.is_some() || self.pairing.is_some() || self.gaze.is_some() || self.assign.is_some()
    }

    pub fn on_player_pos(&mut self, guid: &str, x: f32, y: f32, facing: f32, t: i64) {
        if let Some((_, log)) = &mut self.gaze {
            log.on_player_pos(guid, x, y, facing, t);
        }
        if let Some((_, log)) = &mut self.orbs {
            log.on_player_pos(guid, x, y, t);
        }
        if let Some((_, log)) = &mut self.pairing {
            log.on_player_pos(guid, x, y, t);
        }
        if let Some((_, log)) = &mut self.assign {
            log.on_player_pos(guid, x, y, t);
        }
    }

    /// Unidade invocada (SPELL_SUMMON): os alvos da atribuição por posição.
    pub fn on_summon(&mut self, npc_id: Option<u32>, guid: &str, t: i64) {
        if let Some((i, log)) = &mut self.assign {
            if let Some(cfg) = &self.mechs[*i].detect.assign {
                log.on_summon(cfg, npc_id, guid, t);
            }
        }
    }

    /// Posição de uma unidade inimiga (bloco advanced).
    pub fn on_enemy_pos(&mut self, guid: &str, x: f32, y: f32, t: i64) {
        if let Some((_, log)) = &mut self.assign {
            log.on_enemy_pos(guid, x, y, t);
        }
    }

    /// Aura com o tipo da linha (APPLIED, *_DOSE, REMOVED), em player ou inimigo: no alvo, um APPLIED
    /// a mais é uma stack inicial, e o `on_aura` não separa isso de uma dose que caiu para 1.
    pub fn on_aura_event(&mut self, event: &str, spell_id: u32, guid: &str, name: &str, stacks: u32, t: i64) {
        if let Some((i, log)) = &mut self.assign {
            if let Some(cfg) = &self.mechs[*i].detect.assign {
                log.on_aura(cfg, event, spell_id, guid, name, stacks, t);
            }
        }
    }

    /// Qualquer unidade morreu (player ou inimigo).
    pub fn on_unit_died(&mut self, guid: &str, t: i64) {
        if let Some((_, log)) = &mut self.assign {
            log.on_unit_died(guid, t);
        }
    }

    /// Dano (ou absorção) num player com o valor antes da mitigação: o tick de um debuff de
    /// parear mostra quantos stacks o player tem.
    pub fn on_tick(&mut self, spell_id: u32, guid: &str, base: i64, t: i64) {
        if let Some((i, log)) = &mut self.pairing {
            if let Some(cfg) = &self.mechs[*i].detect.pairing {
                log.on_tick(cfg, spell_id, guid, base, t);
            }
        }
    }


    /// Cast de uma unidade inimiga com a posição e a direção dela (advanced logging).
    #[allow(clippy::too_many_arguments)]
    /// `target`: alvo do boss (outra direção para o frontal que quebra orbs).
    pub fn on_enemy_cast_at(&mut self, spell_id: u32, guid: &str, npc_id: Option<u32>, x: f32, y: f32, facing: f32, target: Option<&str>, t: i64) {
        if let Some((i, log)) = &mut self.orbs {
            if let Some(cfg) = &self.mechs[*i].detect.orbs {
                log.on_enemy_cast(cfg, npc_id, guid, spell_id, x, y, facing, t);
                if let Some(tg) = target {
                    log.break_target(t, tg);
                }
            }
        }
        if let Some((i, log)) = &mut self.gaze {
            if let Some(cfg) = &self.mechs[*i].detect.gaze {
                log.on_enemy_cast(cfg, guid, spell_id, x, y);
            }
            if log.dumping() {
                log.on_cast_seen(spell_id, x, y, facing, t);
            }
        }
    }

    /// Aura aplicada ou removida num player, com quem aplicou (a fixação de um fantasma).
    pub fn on_aura_from(&mut self, source: &str, spell_id: u32, guid: &str, name: &str, applied: bool, t: i64) {
        if let Some((i, log)) = &mut self.gaze {
            if let Some(cfg) = &self.mechs[*i].detect.gaze {
                log.on_aura(cfg, source, spell_id, guid, name, applied, t);
            }
        }
    }

    /// Cast de inimigo que pode abrir uma fase (vale mesmo depois do corte de mortes: a lista de
    /// pulls mostra até onde cada try chegou).
    /// Quantas fases o boss tem (regra com `phases`; 0 sem).
    pub fn phase_count(&self) -> usize {
        self.phase_keys.len()
    }

    /// Fase em `t` e os npcs cuja vida é o progresso dela (vazio sem `hp` na regra).
    pub fn phase_hp_at(&self, t: i64) -> (usize, &[u32]) {
        let i = self.phase_log.iter().take_while(|&&(pt, _)| pt <= t).last().map_or(0, |&(_, p)| p);
        (i, self.phase_hp.get(i).map_or(&[][..], Vec::as_slice))
    }

    pub fn on_phase_cast(&mut self, spell_id: u32, t: i64) {
        if let Some(&p) = self.phase_starts.get(&spell_id) {
            if p > self.phase {
                self.phase = p;
                self.phase_log.push((t, p));
            }
        }
    }

    /// Orbs do pull (regra com `orbs`), para o replay completo.
    pub fn orb_tracks(&self, end: i64) -> Option<crate::report::OrbTracks> {
        let (i, log) = self.orbs.as_ref()?;
        Some(crate::orbs::tracks(self.mechs[*i].detect.orbs.as_ref()?, log, end))
    }

    /// Áreas das habilidades (regras com `area`), para o replay completo.
    pub fn areas(&self) -> Vec<crate::report::AreaView> {
        self.mechs
            .iter()
            .filter_map(|m| {
                let a = m.area.as_ref()?;
                // some sem acertar ninguém: a partir do começo da fase (fase que o pull não alcançou: nunca)
                let vanish = a.vanish.as_ref().and_then(|v| {
                    let from = match &v.from {
                        None => 0,
                        Some(k) => {
                            let i = self.phase_keys.iter().position(|p| p == k)?;
                            self.phase_log.iter().find(|&&(_, p)| p >= i).map(|&(t, _)| t)?
                        }
                    };
                    Some(((v.idle_s * 1000.0) as i64, from))
                });
                Some(crate::report::AreaView {
                    key: m.key.clone(),
                    name: m.name.clone(),
                    spell_id: m.detect.damage_ids.iter().flatten().next().copied().or(a.aura).or(m.detect.aura_id),
                    aura: a.aura,
                    npc: a.npc,
                    radius: a.radius,
                    vanish_idle_ms: vanish.map(|v| v.0),
                    vanish_from: vanish.map(|v| v.1),
                    keep_unit: a.keep_unit,
                })
            })
            .collect()
    }

    pub fn on_enemy_cast(&mut self, spell_id: u32, source_guid: &str, source: &str, t: i64) {
        if let Some((i, log)) = &mut self.orbs {
            if let Some(cfg) = &self.mechs[*i].detect.orbs {
                log.on_cast(cfg, spell_id, t);
            }
        }
        let Some(hooks) = self.hooks.get(&spell_id) else { return };
        for &(i, hook) in hooks {
            if hook == Hook::Cast && self.mechs[i].kind == MechanicType::Interrupt {
                let st = &mut self.state[i];
                st.failures += 1;
                st.fail_times.push(t);
                let n = &self.mechs[i].name;
                push_event(st, t, None, tx!("{source} completou {n}", "{source} finished {n}"));
                st.casts.push(CastOutcome {
                    t,
                    source_guid: source_guid.to_string(),
                    source: source.to_string(),
                    interrupted_by: None,
                    interrupted_by_guid: None,
                });
            }
        }
    }

    /// `guid`/`name`: quem cortou; `target_*`: o inimigo que castava.
    pub fn on_interrupt(&mut self, interrupted_spell: u32, guid: &str, name: &str, target_guid: &str, target: &str, t: i64) {
        let Some(hooks) = self.hooks.get(&interrupted_spell) else { return };
        for &(i, hook) in hooks {
            if hook == Hook::Cast && self.mechs[i].kind == MechanicType::Interrupt {
                let st = &mut self.state[i];
                bump(&mut st.credits, guid, name, 0, t);
                st.casts.push(CastOutcome {
                    t,
                    source_guid: target_guid.to_string(),
                    source: target.to_string(),
                    interrupted_by: Some(name.to_string()),
                    interrupted_by_guid: Some(guid.to_string()),
                });
            }
        }
    }

    /// Debuff `aura` tirado de `target_guid` pelo dispel de `guid`/`name`.
    pub fn on_dispel(&mut self, aura: u32, target_guid: &str, guid: &str, name: &str, t: i64) {
        let Some(hooks) = self.hooks.get(&aura) else { return };
        for &(i, hook) in hooks {
            if hook == Hook::Aura && self.mechs[i].kind == MechanicType::Dispel {
                let st = &mut self.state[i];
                let Some(&k) = st.open_dispels.get(target_guid) else { continue };
                // a remoção vem antes do SPELL_DISPEL no log (mesmo instante)
                let just_removed = st.dispel_removed.get(&k).is_none_or(|&r| t - r <= DISPEL_AFTER_REMOVAL_MS);
                let d = &mut st.dispels[k];
                if d.delay_ms.is_none() && just_removed {
                    d.delay_ms = Some(t - d.t);
                    d.dispelled_by = Some(name.to_string());
                    d.dispelled_by_guid = Some(guid.to_string());
                    bump(&mut st.credits, guid, name, 0, t);
                }
            }
        }
    }

    /// Fim do pull (ms desde o início) e as mortes de players (ms): conta quem morreu dentro de
    /// cada fase, e a fase que "terminou" junto com um wipe (reset do boss) fica sem fim e marcada
    /// como wipe na fase.
    pub fn close_pull(&mut self, end_t: i64, success: bool, deaths: &[i64]) {
        for (m, st) in self.mechs.iter().zip(&mut self.state) {
            if m.kind != MechanicType::PhaseDuration {
                continue;
            }
            for p in &mut st.phases {
                let until = p.end.unwrap_or(end_t);
                p.deaths = deaths.iter().filter(|&&t| t >= p.start && t <= until).count() as u32;
            }
            if success {
                continue;
            }
            if let Some(p) = st.phases.last_mut() {
                if p.end.is_none_or(|e| e >= end_t - PHASE_WIPE_SLACK_MS) {
                    p.end = None;
                    p.wiped = true;
                }
            }
        }
    }

    /// `roles`: guid -> role, para não culpar quem a mecânica não envolve; `ranges`: guid -> `melee` /
    /// `ranged` da spec (os grupos de `assign`).
    pub fn finish(self, roles: &HashMap<String, String>, ranges: &HashMap<String, String>) -> Vec<MechanicResult> {
        let mut out = Vec::new();
        let mut ghost_yards = self.ghost_yards().zip(self.gaze.as_ref().map(|g| g.0));
        let removals = self.removals;
        let mut state = self.state;
        if let Some((i, log)) = &self.orbs {
            orb_culprits(&self.mechs[*i], &mut state[*i], log);
        }
        if let Some((i, log)) = &self.pairing {
            pair_culprits(&self.mechs[*i], &mut state[*i], log);
        }
        if let Some((i, log)) = &self.gaze {
            gaze_culprits(&self.mechs[*i], &mut state[*i], log);
        }
        let mut assign_summary = self.assign.as_ref().and_then(|(i, log)| Some((assign_culprits(&self.mechs[*i], &mut state[*i], log, ranges)?, *i)));
        // acertos pela aura que a aura de confirmação mudou junto
        let mut touches = self.touches;
        for (i, (m, st)) in self.mechs.iter().zip(&mut state).enumerate() {
            let Some(confirm) = m.detect.confirm_aura else { continue };
            for (t, guid, name) in std::mem::take(&mut st.pending_hits) {
                let changes = self.confirm_changes.get(&(guid.clone(), confirm));
                if changes.is_some_and(|c| c.iter().any(|&x| (x - t).abs() <= CONFIRM_MS)) {
                    bump(&mut st.players, &guid, &name, 0, t);
                    push_event(st, t, Some(&name), Text::same(m.name.clone()));
                    if self.touch_mechs.contains(&i) {
                        touches.push((t, guid, i));
                    }
                }
            }
        }
        let mut origins: Vec<HashMap<String, StackOrigins>> =
            self.mechs.iter().zip(&state).map(|(m, st)| stack_origins(m, st, &self.mechs, &touches)).collect();
        for i in 0..self.mechs.len() {
            let m = &self.mechs[i];
            if m.kind != MechanicType::ExclusiveAuras {
                continue;
            }
            let swaps = m
                .swap_after
                .as_ref()
                .and_then(|k| self.mechs.iter().position(|x| &x.key == k))
                .map(|j| state[j].phases.clone())
                .unwrap_or_default();
            judge_exclusive(m, &mut state[i], &swaps);
        }
        for (mi, (m, mut st)) in self.mechs.into_iter().zip(state).enumerate() {
            if m.kind == MechanicType::Dispel {
                let mut open: Vec<usize> = st.open_dispels.drain().map(|(_, i)| i).collect();
                open.sort_unstable(); // ordem de aplicação, não a do HashMap
                for i in open {
                    judge_dispel(&m, &mut st, i);
                }
            }
            if m.kind == MechanicType::Unavoidable {
                continue;
            }
            // culpados de falha coletiva: quem perdeu a aura de portador junto com a falha
            if !m.detect.culprit_auras.is_empty() && m.detect.orbs.is_none() {
                for &ft in &st.fail_times {
                    for (t, aura, guid, name) in &removals {
                        if m.detect.culprit_auras.contains(aura) && (ft - CULPRIT_BEFORE_MS..=ft + CULPRIT_AFTER_MS).contains(t) {
                            bump(&mut st.players, guid, name, 0, *t);
                        }
                    }
                }
            }
            let role_ok = |guid: &str| m.roles.is_empty() || roles.get(guid).is_some_and(|r| m.roles.contains(r));
            let lethal = m.lethal_stacks;
            let mut players: Vec<MechanicPlayer> = st
                .players
                .iter()
                .filter(|(guid, _)| role_ok(guid))
                .filter_map(|(guid, p)| {
                    let blamed = match m.kind {
                        k if k.per_hit_blame() => p.count > m.tolerance,
                        // com `sources`, só culpa quem teve algum stack evitável
                        MechanicType::StackLimit => {
                            p.max_stacks >= m.warn_stacks.or(lethal).unwrap_or(u32::MAX)
                                && (m.sources.is_empty() || origins[mi].get(guid.as_str()).is_some_and(|o| !o.avoidable.is_empty()))
                        }
                        _ => true, // atingidos por falha coletiva (explosão, enrage...)
                    };
                    blamed.then(|| MechanicPlayer {
                        guid: guid.clone(),
                        name: p.name.clone(),
                        count: if m.kind == MechanicType::StackLimit { p.max_stacks } else { p.count },
                        incidents: m.kind.per_hit_blame().then_some(p.incidents),
                        amount: p.amount,
                        first_t: p.first_t,
                        credit: false,
                        message: match st.blame_texts.get(guid) {
                            Some(t) => t.clone(),
                            None => with_origins(
                                render(
                                    m.blame_message.as_ref().unwrap_or(&m.message),
                                    &p.name,
                                    if m.kind == MechanicType::StackLimit { p.max_stacks } else { p.count },
                                    lethal,
                                ),
                                origins[mi].get(guid),
                            ),
                        },
                    })
                })
                .collect();
            let collective = matches!(
                m.kind,
                MechanicType::Soak | MechanicType::TankSoak | MechanicType::Interrupt | MechanicType::Enrage | MechanicType::HpBalance | MechanicType::FailureEvent | MechanicType::Dispel
            );
            let max_ms = m.max_s.map(|s| (s * 1000.0) as i64);
            let failures = match m.kind {
                // fases lentas (acima de max_s) e wipe dentro da fase
                MechanicType::PhaseDuration => st
                    .phases
                    .iter()
                    .filter(|p| p.wiped || p.deaths >= PHASE_FAIL_DEATHS || p.end.zip(max_ms).is_some_and(|(e, max)| round_s(e - p.start) > max))
                    .count() as u32,
                _ if collective => st.failures,
                // quantos players passaram do limite de stacks
                MechanicType::StackLimit => players.len() as u32,
                _ => players.iter().map(|p| p.count.saturating_sub(m.tolerance)).sum(),
            };
            let incidents = m.kind.per_hit_blame().then(|| players.iter().filter_map(|p| p.incidents).sum::<u32>());
            // créditos (quem cortou / soakou) vêm depois dos culpados
            players.sort_by(|a, b| b.count.cmp(&a.count).then(a.name.cmp(&b.name)).then(a.guid.cmp(&b.guid)));
            let mut credits: Vec<MechanicPlayer> = st
                .credits
                .iter()
                .map(|(guid, p)| MechanicPlayer {
                    guid: guid.clone(),
                    name: p.name.clone(),
                    count: p.count,
                    incidents: None,
                    amount: p.amount,
                    first_t: p.first_t,
                    credit: true,
                    message: Text::default(),
                })
                .collect();
            credits.sort_by(|a, b| b.count.cmp(&a.count).then(a.name.cmp(&b.name)).then(a.guid.cmp(&b.guid)));
            players.extend(credits);

            let mut stack_origins: Vec<PlayerStackOrigins> = std::mem::take(&mut origins[mi])
                .into_iter()
                .map(|(guid, o)| {
                    let p = st.players.get(&guid);
                    PlayerStackOrigins {
                        name: p.map(|p| p.name.clone()).unwrap_or_default(),
                        max_stacks: p.map_or(0, |p| p.max_stacks),
                        guid,
                        avoidable: o.avoidable,
                        unavoidable: o.unavoidable,
                        removed: o.removed,
                        unknown: o.unknown,
                    }
                })
                .collect();
            stack_origins.sort_by(|a, b| {
                let n = |x: &PlayerStackOrigins| x.avoidable.iter().map(|o| o.count).sum::<u32>();
                n(b).cmp(&n(a)).then(b.max_stacks.cmp(&a.max_stacks)).then(a.name.cmp(&b.name)).then(a.guid.cmp(&b.guid))
            });
            let d = &m.detect;
            // ícone: o que o jogador vê — dano, depois a aura, o cast, a falha
            let spell_id = d
                .damage_ids
                .iter()
                .flatten()
                .next()
                .copied()
                .or(d.aura_id)
                .or(d.hit_aura_id)
                .or(d.assign.as_ref().map(|a| a.target_aura))
                .or(d.cast_id)
                .or_else(|| d.fail_ids.iter().flatten().next().copied())
                .or_else(|| d.fail_aura_ids.first().copied())
                .or(d.soak_aura_id)
                .or(d.enrage_aura_id);
            let summary = if m.kind == MechanicType::Dispel {
                dispel_summary(&m.name, st.failures, &st.dispels)
            } else if m.kind == MechanicType::PhaseDuration {
                phase_summary(&st.phases, m.target_s)
            } else if collective {
                render(&m.message, "", st.failures, lethal)
            } else {
                Text::default()
            };
            let replays = mechanic_replays(&m, &st, &players);
            out.push(MechanicResult {
                replays,
                spell_id,
                key: m.key,
                name: m.name,
                callout: m.callout,
                kind: m.kind.as_str().to_string(),
                severity: m.severity,
                priority: m.priority,
                tip: m.tip,
                focus: m.focus,
                tuned: m.tuned,
                custom: m.custom,
                tank_full_weight: m.tank_full_weight,
                evaluated: m.kind.evaluated(),
                failures,
                incidents,
                summary,
                players,
                events: st.events,
                snapshots: st.snapshots,
                casts: st.casts,
                dispels: st.dispels,
                phases: st.phases,
                target_ms: m.target_s.map(|s| (s * 1000.0) as i64),
                max_ms,
                stack_origins,
                pairings: st.pairings,
                ghost_yards: ghost_yards.take_if(|(_, gi)| *gi == mi).map(|(y, _)| y),
                assign: assign_summary.take_if(|(_, ai)| *ai == mi).map(|(s, _)| s),
                cast_waves: None,
            });
        }
        let rank = |s: &str| match s {
            "wipe" => 0,
            "major" => 1,
            "minor" => 2,
            _ => 3,
        };
        // com falha primeiro; dentro disso, o foco da progressão antes da gravidade
        out.sort_by(|a, b| {
            (a.failures == 0)
                .cmp(&(b.failures == 0))
                .then(b.focus.cmp(&a.focus))
                .then(b.priority.cmp(&a.priority))
                .then(rank(&a.severity).cmp(&rank(&b.severity)))
                .then(b.failures.cmp(&a.failures))
        });
        out
    }
}

/// De onde vieram os stacks de um player, em ordem de quantidade.
#[derive(Default)]
struct StackOrigins {
    avoidable: Vec<StackOrigin>,
    unavoidable: Vec<StackOrigin>,
    removed: Vec<StackOrigin>,
    unknown: u32,
}

fn add_origin(list: &mut Vec<StackOrigin>, m: &Mechanic) {
    match list.iter_mut().find(|o| o.key == m.key) {
        Some(o) => o.count += 1,
        None => list.push(StackOrigin { key: m.key.clone(), name: m.name.clone(), count: 1 }),
    }
}

/// stack_limit com `sources`: cada mudança de stack vai para a mecânica (de `sources` ou
/// `removed_by`) que atingiu o player mais perto no tempo, até CONFIRM_MS; no empate vale a
/// ordem da lista. Stack que cai junto com uma fonte (a aplicação letal) conta como ganho dela.
fn stack_origins(m: &Mechanic, st: &MechState, mechs: &[Mechanic], touches: &[(i64, String, usize)]) -> HashMap<String, StackOrigins> {
    let mut out: HashMap<String, StackOrigins> = HashMap::default();
    if m.sources.is_empty() {
        return out;
    }
    let keyed: Vec<(usize, bool)> = m
        .sources
        .iter()
        .map(|k| (k, true))
        .chain(m.removed_by.iter().map(|k| (k, false)))
        .filter_map(|(k, gives)| mechs.iter().position(|x| &x.key == k).map(|i| (i, gives)))
        .collect();
    for (t, guid, before, after) in &st.stack_changes {
        let best = touches
            .iter()
            .filter(|(tt, g, _)| g == guid && (tt - t).abs() <= CONFIRM_MS)
            .filter_map(|(tt, _, i)| keyed.iter().position(|(k, _)| k == i).map(|order| ((tt - t).abs(), order)))
            .min();
        let o = out.entry(guid.clone()).or_default();
        let Some((_, order)) = best else {
            if after > before {
                o.unknown += 1;
            }
            continue;
        };
        let (i, gives) = keyed[order];
        let src = &mechs[i];
        match (gives, after > before) {
            (true, _) if src.kind.per_hit_blame() => add_origin(&mut o.avoidable, src),
            (true, _) => add_origin(&mut o.unavoidable, src),
            (false, false) => add_origin(&mut o.removed, src),
            (false, true) => o.unknown += 1,
        }
    }
    for o in out.values_mut() {
        for l in [&mut o.avoidable, &mut o.unavoidable, &mut o.removed] {
            l.sort_by(|a, b| b.count.cmp(&a.count).then(a.name.cmp(&b.name)));
        }
    }
    out
}

/// "… · evitáveis: Wave 3 · inevitáveis: Adds 4 · −2 Feast · 1 sem origem"
fn with_origins(msg: Text, o: Option<&StackOrigins>) -> Text {
    let Some(o) = o else { return msg };
    let list = |l: &[StackOrigin]| l.iter().map(|o| format!("{} {}", o.name, o.count)).collect::<Vec<_>>().join(", ");
    let mut parts = vec![msg];
    if !o.avoidable.is_empty() {
        let l = list(&o.avoidable);
        parts.push(tx!(" · evitáveis: {l}", " · avoidable: {l}"));
    }
    if !o.unavoidable.is_empty() {
        let l = list(&o.unavoidable);
        parts.push(tx!(" · inevitáveis: {l}", " · unavoidable: {l}"));
    }
    for r in &o.removed {
        parts.push(Text::same(format!(" · −{} {}", r.count, r.name)));
    }
    if o.unknown > 0 {
        let n = o.unknown;
        parts.push(tx!(" · {n} sem origem", " · {n} without a source"));
    }
    Text::new(parts.iter().map(|p| p.pt.as_str()).collect::<String>(), parts.iter().map(|p| p.en.as_str()).collect::<String>())
}

/// exclusive_auras: erro = pulso de uma aura do grupo com outra pulsando há menos de
/// EXCLUSIVE_ACTIVE_MS (o player estava perto dos dois bosses). Não conta no começo do pull nem
/// durante a fase de troca e até `grace_s` depois; idas e voltas seguidas são um erro só; e
/// EXCLUSIVE_MASS_MIN+ players em EXCLUSIVE_MASS_MS viram uma nota, sem culpa.
fn judge_exclusive(m: &Mechanic, st: &mut MechState, swaps: &[PhaseWindow]) {
    let grace = (m.grace_s.unwrap_or(0.0) * 1000.0) as i64;
    let in_grace = |t: i64| t < grace || swaps.iter().any(|p| t >= p.start && p.end.is_none_or(|e| t <= e + grace));
    let mut last: HashMap<(&str, u32), i64> = HashMap::default();
    let mut episode: HashMap<&str, i64> = HashMap::default();
    let mut hits: Vec<(i64, &str, &str)> = Vec::new();
    for (t, aura, guid, name) in &st.pulses {
        let other = m.detect.aura_ids.iter().filter(|a| *a != aura).filter_map(|a| last.get(&(guid.as_str(), *a))).max();
        if other.is_some_and(|&o| t - o <= EXCLUSIVE_ACTIVE_MS) && !in_grace(*t) {
            if episode.get(guid.as_str()).is_none_or(|&e| t - e > EXCLUSIVE_ACTIVE_MS) {
                hits.push((*t, guid, name));
            }
            episode.insert(guid, *t);
        }
        last.insert((guid, *aura), *t);
    }
    let mut blamed = Vec::new();
    let mut i = 0;
    while i < hits.len() {
        let j = hits[i..].iter().position(|h| h.0 - hits[i].0 > EXCLUSIVE_MASS_MS).map_or(hits.len(), |k| i + k);
        if j - i >= EXCLUSIVE_MASS_MIN {
            let (n, count) = (&m.name, j - i);
            blamed.push((hits[i].0, None, tx!("{count} players pegaram {n} juntos (não conta)", "{count} players got {n} together (doesn't count)")));
        } else {
            blamed.extend(hits[i..j].iter().map(|&(t, guid, name)| (t, Some((guid.to_string(), name.to_string())), Text::same(m.name.clone()))));
        }
        i = j;
    }
    for (t, who, detail) in blamed {
        if let Some((guid, name)) = &who {
            bump(&mut st.players, guid, name, 0, t);
        }
        push_event(st, t, who.as_ref().map(|(_, n)| n.as_str()), detail);
    }
}

/// Veredito de um debuff que já saiu: sem dispel, ou dispel depois de `max_delay` = falha.
/// Debuff ainda ativo no fim do pull não é julgado.
fn judge_dispel(m: &Mechanic, st: &mut MechState, i: usize) {
    if !st.dispel_removed.contains_key(&i) {
        return;
    }
    let d = &st.dispels[i];
    let late = m.max_delay.map(|s| (s * 1000.0) as i64);
    let failed = match d.delay_ms {
        None => true,
        Some(ms) => late.is_some_and(|l| ms > l),
    };
    if !failed {
        return;
    }
    let what = match d.delay_ms {
        None => Text::new("sem dispel", "no dispel"),
        Some(ms) => {
            let s = ms as f64 / 1000.0;
            Text::new(format!("dispel em {}", fmt_secs(s, false)), format!("dispel after {}", fmt_secs(s, true)))
        }
    };
    let (t0, guid, target) = (d.t, d.target_guid.clone(), d.target.clone());
    st.failures += 1;
    st.fail_times.push(t0);
    bump(&mut st.players, &guid, &target, 0, t0);
    let n = &m.name;
    push_event(st, t0, Some(&target), Text::new(format!("{n} {}", what.pt), format!("{n} {}", what.en)));
}

/// "2 de 9 Venomfang sem dispel a tempo · dispel médio 2,4s"
/// "3 intermissões: 18s, 13s, 14s · média 15s (alvo 12s)"
fn phase_summary(phases: &[PhaseWindow], target_s: Option<f64>) -> Text {
    if phases.is_empty() {
        return Text::default();
    }
    Text::new(phase_summary_in(phases, target_s, false), phase_summary_in(phases, target_s, true))
}

fn phase_summary_in(phases: &[PhaseWindow], target_s: Option<f64>, en: bool) -> String {
    // média só das fases limpas: a que acabou com o raid morrendo não mede a velocidade
    let done: Vec<f64> = phases.iter().filter(|p| p.deaths < PHASE_FAIL_DEATHS).filter_map(|p| p.end.map(|e| (e - p.start) as f64 / 1000.0)).collect();
    let list: Vec<String> = phases
        .iter()
        .map(|p| {
            let time = match p.end {
                Some(e) => fmt_secs((e - p.start) as f64 / 1000.0, en),
                None if p.wiped => "wipe".into(),
                None => "?".into(),
            };
            match (p.deaths, en) {
                (0, _) => time,
                (1, false) => format!("{time} (1 morte)"), // i18n-ignore: par pt/en (en vem do parâmetro)
                (n, false) => format!("{time} ({n} mortes)"), // i18n-ignore: par pt/en
                (1, true) => format!("{time} (1 death)"),
                (n, true) => format!("{time} ({n} deaths)"),
            }
        })
        .collect();
    let avg = if done.len() > 1 {
        let s = fmt_secs(done.iter().sum::<f64>() / done.len() as f64, en);
        if en { format!(" · average {s}") } else { format!(" · média {s}") } // i18n-ignore: par pt/en
    } else {
        String::new()
    };
    let target = target_s.map(|s| if en { format!(" (target {})", fmt_secs(s, true)) } else { format!(" (alvo {})", fmt_secs(s, false)) }).unwrap_or_default();
    let n = phases.len();
    let times = match (n, en) {
        (1, false) => "1 vez".to_string(),
        (n, false) => format!("{n} vezes"),
        (1, true) => "1 time".to_string(),
        (n, true) => format!("{n} times"),
    };
    format!("{times}: {}{avg}{target}", list.join(", "))
}

/// A aura sai no tick do servidor (segundo cheio + alguns ms): compara em segundos arredondados.
fn round_s(ms: i64) -> i64 {
    ((ms as f64 / 1000.0).round() as i64) * 1000
}

/// "13s" / "8,5s"
fn fmt_secs(s: f64, en: bool) -> String {
    if (s - s.round()).abs() < 0.05 {
        format!("{}s", s.round() as i64)
    } else if en {
        format!("{s:.1}s")
    } else {
        format!("{s:.1}s").replace('.', ",")
    }
}

fn dispel_summary(name: &str, failures: u32, dispels: &[DispelOutcome]) -> Text {
    let done: Vec<i64> = dispels.iter().filter_map(|d| d.delay_ms).collect();
    let avg = (!done.is_empty()).then(|| done.iter().sum::<i64>() as f64 / done.len() as f64 / 1000.0);
    let total = dispels.len();
    let (avg_pt, avg_en) = match avg {
        Some(a) => (format!(" · dispel médio {}", format!("{a:.1}s").replace('.', ",")), format!(" · average dispel {a:.1}s")), // i18n-ignore: par pt/en
        None => (String::new(), String::new()),
    };
    tx!("{failures} de {total} {name} sem dispel a tempo{avg_pt}", "{failures} of {total} {name} not dispelled in time{avg_en}")
}

/// Colisão de fantasmas: quem ficou de costas para o próprio fantasma nos segundos antes.
/// Atribuição por posição: cada grupo cujo alvo ficou com a aura é uma falha na explosão; culpado é
/// quem do grupo estava vivo e fora do alcance. A linha do tempo mostra cada leva.
fn assign_culprits(m: &Mechanic, st: &mut MechState, log: &AssignLog, ranges: &HashMap<String, String>) -> Option<crate::report::AssignSummary> {
    use crate::assign::{Outcome, Skip, WaveOutcome};
    let cfg = m.detect.assign.as_ref()?;
    let waves = crate::assign::judge(cfg, log, ranges);
    let spot = |i: usize| &cfg.spots[i].name;
    let group = |i: usize| &cfg.groups[i].name;
    let (tp, te) = (&cfg.target_name.pt, &cfg.target_name.en);
    let n = &m.name;
    let yd = |d: f32, en: bool| if en { format!("{d:.1}") } else { format!("{d:.1}").replace('.', ",") };
    for w in &waves {
        let groups = match &w.outcome {
            WaveOutcome::Skipped(skip) => {
                let text = match skip {
                    Skip::NoTargets => tx!("Leva sem {tp} invocado: não foi julgada", "Wave with no {te} summoned: not judged"),
                    Skip::OffSpot(x, y) => tx!(
                        "Um {tp} apareceu longe dos lugares da regra (x {x:.1}, y {y:.1}): leva não julgada",
                        "A {te} appeared away from the rule's spots (x {x:.1}, y {y:.1}): wave not judged"
                    ),
                    Skip::NoGroup => tx!("Portador sem spec conhecida: leva não julgada", "Carrier with an unknown spec: wave not judged"),
                    Skip::Uneven(counts) => {
                        let list = |en: bool| {
                            counts.iter().map(|&(g, k)| format!("{k} {}", if en { &group(g).en } else { &group(g).pt })).collect::<Vec<_>>().join(", ")
                        };
                        let (lp, le) = (list(false), list(true));
                        tx!("Portadores fora da divisão combinada ({lp}): leva não julgada", "Carriers outside the agreed split ({le}): wave not judged")
                    }
                    Skip::NoSpot(g) => {
                        let (gp, ge) = (&group(*g).pt, &group(*g).en);
                        tx!("A prioridade dos {gp} não tem lugar com {tp} livre: leva não julgada", "The {ge} priority has no spot with a free {te}: wave not judged")
                    }
                };
                push_event(st, w.t, None, text);
                continue;
            }
            WaveOutcome::Judged { spots, groups } => {
                let names = |en: bool| spots.iter().map(|&s| if en { spot(s).en.clone() } else { spot(s).pt.clone() }).collect::<Vec<_>>().join(" + ");
                let picks = |en: bool| {
                    groups
                        .iter()
                        .map(|g| if en { format!("{} to {}", group(g.group).en, spot(g.spot).en) } else { format!("{} em {}", group(g.group).pt, spot(g.spot).pt) }) // i18n-ignore: par pt/en
                        .collect::<Vec<_>>()
                        .join(", ")
                };
                let (np, ne, pp, pe) = (names(false), names(true), picks(false), picks(true));
                push_event(st, w.t, None, tx!("Lugares: {np}; {pp}", "Spots: {ne}; {pe}"));
                groups
            }
        };
        if let Some(boom) = groups.iter().map(|g| g.boom).max().filter(|_| groups.iter().all(|g| !g.shield_left)) {
            let k = groups.len();
            push_event(st, boom, None, tx!("{n} saiu de todos ({k})", "{n} removed from all ({k})"));
        }
        for g in groups.iter().filter(|g| g.shield_left) {
            st.failures += 1;
            st.fail_times.push(g.boom);
            let (sp, se) = (&spot(g.spot).pt, &spot(g.spot).en);
            let mut blamed = false;
            for c in &g.carriers {
                let text = match c.outcome {
                    Outcome::Ok => continue,
                    Outcome::Late(d) => {
                        let (dp, de) = (yd(d, false), yd(d, true));
                        tx!("não chegou ao {tp} de {sp} ({dp} jd na explosão)", "didn't reach the {te} at {se} ({de} yd at the explosion)")
                    }
                    Outcome::WrongTarget(o, _) => {
                        let (op, oe) = (&spot(o).pt, &spot(o).en);
                        tx!("foi no {tp} de {op} em vez do de {sp}", "went to the {te} at {oe} instead of the one at {se}")
                    }
                    Outcome::Dead => {
                        push_event(st, g.boom, Some(&c.name), tx!("morreu antes da explosão", "died before the explosion"));
                        continue;
                    }
                    Outcome::Unknown => {
                        push_event(st, g.boom, Some(&c.name), tx!("sem posição na explosão", "no position at the explosion"));
                        continue;
                    }
                };
                blamed = true;
                bump(&mut st.players, &c.guid, &c.name, 0, g.boom);
                st.blame_texts.entry(c.guid.clone()).or_insert(text.clone());
                push_event(st, g.boom, Some(&c.name), text);
            }
            if !blamed && g.carriers.iter().all(|c| c.outcome == Outcome::Ok) {
                let (gp, ge) = (&group(g.group).pt, &group(g.group).en);
                push_event(st, g.boom, None, tx!("{n} ficou no {tp} de {sp}, mas os {gp} estavam no alcance", "{n} stayed on the {te} at {se}, but the {ge} were in range"));
            }
        }
    }
    Some(crate::assign::summary(&waves))
}

fn gaze_culprits(m: &Mechanic, st: &mut MechState, log: &GazeLog) {
    let Some(cfg) = &m.detect.gaze else { return };
    let short = |g: &str| short_name(log.name(g)).to_string();
    for ft in st.fail_times.clone() {
        let victims = crate::gaze::judge(cfg, log, ft);
        if victims.is_empty() {
            push_event(st, ft, None, tx!("O debuff não chegou nos alvos: não dá para saber de quem eram os fantasmas", "The debuff didn't land on the targets: no way to tell whose ghosts they were"));
            continue;
        }
        for v in &victims {
            let me = short(&v.guid);
            let others: Vec<String> = victims.iter().filter(|o| o.guid != v.guid).map(|o| short(&o.guid)).collect();
            let other = others.join(" + ");
            let (away_pt, away_en) = (fmt_secs(v.away_ms as f64 / 1000.0, false), fmt_secs(v.away_ms as f64 / 1000.0, true));
            let (win_pt, win_en) = (fmt_secs(v.window_ms as f64 / 1000.0, false), fmt_secs(v.window_ms as f64 / 1000.0, true));
            let name = log.name(&v.guid).to_string();
            let yd = v.walked_yd.unwrap_or(0.0).round() as i64;
            let text = match (v.culprit, others.is_empty()) {
                // o fantasma andou (simulação): a culpa não veio dos 5s de costas
                (Some(true), false) if v.inferred => tx!(
                    "{me} deixou o próprio fantasma andar ~{yd} jd até encostar no de {other} (estimado pela simulação; de costas só {away_pt} dos {win_pt} no fim)",
                    "{me} let their own ghost walk ~{yd} yd until it touched {other}'s (estimated by the simulation; back turned only {away_en} of the {win_en} at the end)"
                ),
                (Some(true), true) if v.inferred => tx!(
                    "{me} deixou o próprio fantasma andar ~{yd} jd até encostar em outro (estimado pela simulação)",
                    "{me} let their own ghost walk ~{yd} yd until it touched another one (estimated by the simulation)"
                ),
                (Some(true), false) => tx!(
                    "{me} ficou de costas para o próprio fantasma {away_pt} dos {win_pt} antes de ele encostar no de {other}",
                    "{me} had their back to their own ghost for {away_en} of the {win_en} before it touched {other}'s"
                ),
                (Some(true), true) => tx!(
                    "{me} ficou de costas para o próprio fantasma {away_pt} dos {win_pt} antes de ele encostar em outro",
                    "{me} had their back to their own ghost for {away_en} of the {win_en} before it touched another one"
                ),
                (Some(false), _) if v.walked_earlier => {
                    let s = v.stopped_ms.unwrap_or(0) as f64 / 1000.0;
                    let (s_pt, s_en) = (fmt_secs(s, false), fmt_secs(s, true));
                    tx!(
                        "{me} deixou o fantasma andar ~{yd} jd, mas ele parou {s_pt} antes; o de {other} andou por último e encostou nele (estimado pela simulação)",
                        "{me} let their ghost walk ~{yd} yd, but it stopped {s_en} before; {other}'s walked last and touched it (estimated by the simulation)"
                    )
                }
                (Some(false), _) => tx!("{me} olhava para o próprio fantasma (de costas só {away_pt} dos {win_pt})", "{me} was looking at their own ghost (back turned only {away_en} of the {win_en})"),
                (None, _) => tx!("{me}: sem dados de para onde olhava", "{me}: no data on where they were facing"),
            };
            if v.culprit == Some(true) {
                let blame = if v.inferred {
                    if others.is_empty() {
                        tx!("deixou o fantasma andar ~{yd} jd até a colisão (estimado)", "let their ghost walk ~{yd} yd until the collision (estimated)")
                    } else {
                        tx!("deixou o fantasma andar ~{yd} jd até encostar no de {other} (estimado)", "let their ghost walk ~{yd} yd until it touched {other}'s (estimated)")
                    }
                } else if others.is_empty() {
                    tx!("ficou de costas para o fantasma {away_pt} dos {win_pt} antes da colisão", "had their back to their ghost for {away_en} of the {win_en} before the collision")
                } else {
                    tx!("ficou de costas para o fantasma {away_pt} dos {win_pt} antes de ele encostar no de {other}", "had their back to their ghost for {away_en} of the {win_en} before it touched {other}'s")
                };
                bump(&mut st.players, &v.guid, &name, 0, ft);
                st.blame_texts.entry(v.guid.clone()).or_insert(blame);
                push_event(st, ft, Some(&name), text);
            } else {
                push_event(st, ft, None, text);
            }
        }
        if victims.iter().all(|v| v.culprit != Some(true)) {
            push_event(st, ft, None, tx!("Sem evidência suficiente para atribuir a colisão a um jogador", "Insufficient evidence to attribute the collision to a player"));
        }
    }
}

/// Explosão de orb: quem levou um orb até outro parado no chão logo antes de cada falha.
fn orb_culprits(m: &Mechanic, st: &mut MechState, log: &OrbLog) {
    let Some(cfg) = &m.detect.orbs else { return };
    for ft in st.fail_times.clone() {
        let Some(c) = crate::orbs::collision(cfg, log, ft) else {
            // o boss explodiu o que sobrou no chão (orbs novos, troca de fase): faltou limpar no frontal
            if let Some(left) = crate::orbs::leftovers(cfg, log, ft).filter(|l| l.iter().any(|&n| n > 0)) {
                let list = |en: bool| {
                    left.iter()
                        .zip(&cfg.kinds)
                        .filter(|(n, _)| **n > 0)
                        .map(|(n, k)| format!("{} ×{n}", if en { &k.name.en } else { &k.name.pt }))
                        .collect::<Vec<_>>()
                        .join(", ")
                };
                let (pt, en) = (list(false), list(true));
                push_event(
                    st,
                    ft,
                    None,
                    tx!(
                        "O boss explodiu os orbs que sobraram no chão ({pt}) ao soltar orbs novos ou trocar de fase: o frontal não limpou todos",
                        "The boss detonated the orbs left on the ground ({en}) when dropping new orbs or changing phase: the frontal didn't clear them all"
                    ),
                );
                continue;
            }
            push_event(
                st,
                ft,
                None,
                tx!(
                    "Ninguém levou orb até um orb no chão logo antes: sem culpado (pode ter sobrado orb no tempo)",
                    "Nobody took an orb to one on the ground right before: no one to blame (an orb may have been left at the timer)"
                ),
            );
            continue;
        };
        let name = log.name(&c.guid).to_string();
        let short = short_name(&name).to_string();
        let (moved, ground) = (&cfg.kinds[c.moved].name, &cfg.kinds[c.ground].name);
        let (mp, me, gp, ge) = (&moved.pt, &moved.en, &ground.pt, &ground.en);
        let d = c.dist_yd.round() as i64;
        let ago = format!("{:.1}", (ft - c.t).max(0) as f64 / 1000.0);
        let text = if c.dropped {
            tx!("{short} largou o {mp} a {d} jardas de um {gp} no chão", "{short} dropped the {me} {d} yards from a {ge} on the ground")
        } else {
            tx!("{short} levou o {mp} a {d} jardas de um {gp} no chão", "{short} took the {me} within {d} yards of a {ge} on the ground")
        };
        let ago_pt = ago.replace('.', ",");
        let full = Text::new(format!("{} ({ago_pt}s antes da explosão)", text.pt), format!("{} ({ago}s before the explosion)", text.en));
        bump(&mut st.players, &c.guid, &name, 0, ft);
        st.blame_texts.entry(c.guid.clone()).or_insert(text);
        push_event(st, ft, Some(&name), full);
    }
}

/// Replays das falhas de mecânica que dependem de onde cada um estava: um por culpado (no 1º
/// acerto, com os outros acertos marcados) ou um por falha coletiva.
fn mechanic_replays(m: &Mechanic, st: &MechState, players: &[MechanicPlayer]) -> Vec<ReplayRef> {
    use crate::replay::{around, stack_lines, AFTER_MS};
    let blamed: Vec<&MechanicPlayer> = players.iter().filter(|p| !p.credit).collect();
    let marks = |r: &mut ReplayRef| {
        for g in &r.focus {
            if let Some(p) = st.players.get(g) {
                r.marks.extend(p.times.iter().filter(|&&t| t >= r.from && t <= r.to).map(|&t| ReplayMark { t, guid: g.clone() }));
            }
        }
        r.marks.sort_by_key(|x| x.t);
    };
    match m.kind {
        // a culpa é de cada um: o replay acompanha o culpado
        MechanicType::AvoidableDamage | MechanicType::Positioning | MechanicType::TankRange | MechanicType::ExclusiveAuras | MechanicType::StackLimit => blamed
            .iter()
            .filter_map(|p| p.first_t.map(|t| (t, p)))
            .take(MAX_PLAYER_REPLAYS)
            .map(|(t, p)| {
                let mut r = around(t, AFTER_MS, vec![p.guid.clone()]);
                marks(&mut r);
                if m.kind == MechanicType::StackLimit {
                    r.stacks = stack_lines(&st.stack_hist, r.from, r.to);
                }
                r
            })
            .collect(),
        // falha coletiva (o debuff de parear tem replay em cada encontro)
        MechanicType::FailureEvent | MechanicType::Soak | MechanicType::TankSoak | MechanicType::Spread if m.detect.pairing.is_none() => st
            .fail_times
            .iter()
            .take(MAX_REPLAYS)
            .map(|&ft| {
                let mut focus: Vec<String> = blamed
                    .iter()
                    .filter(|p| st.players.get(&p.guid).is_some_and(|h| h.times.iter().any(|&t| (t - ft).abs() <= REPLAY_FOCUS_MS)))
                    .map(|p| p.guid.clone())
                    .collect();
                // a lista é de atingidos, não de culpados (ex.: explosão no raid todo): todo mundo igual
                if focus.len() > REPLAY_MAX_FOCUS {
                    focus.clear();
                }
                let mut r = around(ft, AFTER_MS, focus);
                marks(&mut r);
                r
            })
            .collect(),
        _ => Vec::new(),
    }
}

/// Debuff de parear: cada encontro com soma errada que conta é uma falha, e o culpado é quem
/// andou até o outro (os dois, quando os dois andaram ou já estavam juntos).
fn pair_culprits(m: &Mechanic, st: &mut MechState, log: &PairLog) {
    let Some(cfg) = &m.detect.pairing else { return };
    let faults = crate::pairing::faults(cfg, log);
    let short = |n: &str| short_name(n).to_string();
    for f in &faults {
        let names: Vec<String> = f.members.iter().map(|x| short(&x.name)).collect();
        let parts: Vec<String> = f.members.iter().map(|x| x.before.map_or("?".into(), |b| b.to_string())).collect();
        let (who, sum) = (names.join(" + "), format!("{} = {}", parts.join(" + "), f.sum));
        let tg = f.target;
        let what = match (f.over, f.broke) {
            (true, Some(false)) => tx!("passou de {tg} (a rodada já estava sem solução antes)", "went over {tg} (the round already had no solution before)"),
            (true, _) => tx!("passou de {tg}: nenhum dos dois limpa mais", "went over {tg}: neither can clear it anymore"),
            (false, Some(true)) => tx!("abaixo de {tg}, e a rodada ficou sem solução a partir daqui", "under {tg}, and the round had no solution from here on"),
            (false, Some(false)) => tx!("abaixo de {tg}, sem prejuízo: ainda dava para fechar", "under {tg}, no harm: it could still be closed"),
            (false, None) => tx!("abaixo de {tg}", "under {tg}"),
        };
        let culprit = f.culprit.as_ref().and_then(|g| f.members.iter().find(|x| &x.guid == g));
        let walk = match culprit {
            Some(c) => {
                let others: Vec<String> = f.members.iter().filter(|x| x.guid != c.guid).map(|x| short(&x.name)).collect();
                let (cn, on, pct) = (short(&c.name), others.join(" + "), (c.share * 100.0).round() as i64);
                tx!("{cn} foi até {on} ({pct}% da aproximação)", "{cn} walked into {on} ({pct}% of the approach)")
            }
            None => tx!("os dois andaram (ou já estavam juntos)", "both moved (or were already together)"),
        };
        let detail = Text::new(format!("{who}: {sum} — {}; {}", what.pt, walk.pt), format!("{who}: {sum} — {}; {}", what.en, walk.en));
        push_event(st, f.t, None, detail);
        if !f.counted {
            continue;
        }
        st.failures += 1;
        st.fail_times.push(f.t);
        let blamed: Vec<_> = match culprit {
            Some(c) => vec![c],
            None => f.members.iter().collect(),
        };
        for b in blamed {
            let others: Vec<String> = f.members.iter().filter(|x| x.guid != b.guid).map(|x| short(&x.name)).collect();
            let on = others.join(" + ");
            let text = if culprit.is_some() {
                tx!("foi até {on} e a soma deu {sum}", "walked into {on} and the sum was {sum}")
            } else {
                tx!("encostou em {on} e a soma deu {sum}", "touched {on} and the sum was {sum}")
            };
            bump(&mut st.players, &b.guid, &b.name, 0, f.t);
            st.blame_texts.entry(b.guid.clone()).or_insert(text);
        }
    }
    st.pairings = faults;
}

fn bump(map: &mut HashMap<String, PlayerHits>, guid: &str, name: &str, amount: i64, t: i64) {
    let p = map.entry(guid.to_string()).or_default();
    if p.name.is_empty() {
        p.name = name.to_string();
    }
    p.count += 1;
    p.amount += amount;
    p.first_t.get_or_insert(t);
    if p.last_t.is_none_or(|last| t - last > INCIDENT_GAP_MS) {
        p.incidents += 1;
    }
    p.last_t = Some(t);
    if p.times.len() < MAX_HIT_TIMES {
        p.times.push(t);
    }
}

fn push_event(st: &mut MechState, t: i64, player: Option<&str>, detail: Text) {
    if st.events.len() < MAX_EVENTS {
        st.events.push(MechanicEvent { t, player: player.map(str::to_string), detail });
    }
}

/// "Fulano-Azralon" -> "Fulano" (como `shortName` do app, em src/lib/format.ts).
pub fn short_name(name: &str) -> &str {
    name.split('-').next().unwrap_or(name)
}

fn render(template: &Text, player: &str, count: u32, lethal: Option<u32>) -> Text {
    let short = short_name(player);
    template.map(|t| {
        t.replace("{player}", short)
            .replace("{count}", &count.to_string())
            .replace("{stacks}", &count.to_string())
            .replace("{lethal_stacks}", &lethal.map(|l| l.to_string()).unwrap_or_default())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ticks_close_together_are_one_incident() {
        let mut map = HashMap::default();
        // 3s no machado (um tick a cada 0,25s), sai, e encosta de novo 5s depois
        for t in (0..3_000).step_by(250) {
            bump(&mut map, "A", "Alice", 1, t);
        }
        for t in (8_000..8_500).step_by(250) {
            bump(&mut map, "A", "Alice", 1, t);
        }
        let p = &map["A"];
        assert_eq!((p.count, p.incidents), (14, 2));
    }

    const YAML: &str = r#"
name: "Boss"
encounter_id: 42
mechanics:
  - key: venom
    name: Venom
    type: stack_limit
    severity: major
    detect: { aura_id: 10 }
    lethal_stacks: 11
    warn_stacks: 8
    overrides:
      mythic: { lethal_stacks: 9, warn_stacks: 3, severity: wipe }
  - key: puddle
    name: Puddle
    type: avoidable_damage
    detect: { damage_ids: [20] }
    tolerance: 1
    message: "{player} pisou {count}x"
  - key: mythic_only
    name: M
    type: interrupt
    difficulty: [mythic]
    detect: { cast_id: 30 }
"#;

    const HIST: &str = r#"
encounter_id: 7
name: H
mechanics:
  - key: area
    name: A
    type: interrupt
    tolerance: 1
    overrides: { mythic: { tolerance: 2, max_s: 5.0 } }
    detect: { cast_id: 1 }
    history:
      - until: "2026-11-10T00:00:00Z"
        tolerance: 30
      - until: "2026-11-07T15:00:00Z"
        tolerance: 20
"#;

    #[test]
    fn history_picks_lowest_until_after_start() {
        let set = RuleSet::parse("h.yaml", HIST).unwrap();
        let t = |s: &str| crate::timestamp::parse_utc(s).unwrap();
        let tol = |ms: i64, d: u32| set.mechanics_for(d, ms).unwrap()[0].tolerance;
        // antes do menor until: vale a dele
        assert_eq!(tol(t("2026-11-07T14:59:59Z"), 15), 20);
        // no until ou depois: a próxima
        assert_eq!(tol(t("2026-11-07T15:00:00Z"), 15), 30);
        // depois de todas: a mecânica de base
        assert_eq!(tol(t("2026-11-10T00:00:00Z"), 15), 1);
        // sem hora (i64::MAX): base
        assert_eq!(tol(i64::MAX, 15), 1);
    }

    #[test]
    fn history_applies_after_overrides() {
        let set = RuleSet::parse("h.yaml", HIST).unwrap();
        let early = crate::timestamp::parse_utc("2026-11-01").unwrap();
        let m = &set.mechanics_for(16, early).unwrap()[0];
        // a entrada vence o override de tolerance, e o override de max_s continua
        assert_eq!(m.tolerance, 20);
        assert_eq!(m.max_s, Some(5.0));
        let late = set.mechanics_for(16, i64::MAX).unwrap();
        assert_eq!(late[0].tolerance, 2);
    }

    #[test]
    fn history_load_errors() {
        let with = |entry: &str| format!("encounter_id: 7
name: H
mechanics:
  - key: a
    name: A
    type: interrupt
    detect: {{ cast_id: 1 }}
    history:
      - {entry}
");
        assert!(RuleSet::parse("h.yaml", &with("{ until: \"2026-11-07T15:00:00Z\", tolerance: 3 }")).is_ok());
        for bad in [
            "{ until: \"2026-11-07T15:00:00Z\", key: b }",
            "{ until: \"2026-11-07T15:00:00Z\", type: info }",
            "{ until: \"2026-11-07T15:00:00Z\", history: [] }",
            "{ until: \"ontem\", tolerance: 3 }",
            "{ until: \"2026-13-40\", tolerance: 3 }",
            "{ tolerance: 3 }",
        ] {
            assert!(RuleSet::parse("h.yaml", &with(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn applies_overrides_and_difficulty_filter() {
        let set = RuleSet::parse("t.yaml", YAML).unwrap();
        let heroic = set.mechanics_for(15, i64::MAX).unwrap();
        assert_eq!(heroic.len(), 2);
        assert_eq!(heroic[0].lethal_stacks, Some(11));
        let mythic = set.mechanics_for(16, i64::MAX).unwrap();
        assert_eq!(mythic.len(), 3);
        assert_eq!((mythic[0].lethal_stacks, mythic[0].severity.as_str()), (Some(9), "wipe"));
    }

    #[test]
    fn evaluates_hits_stacks_and_interrupts() {
        let set = RuleSet::parse("t.yaml", YAML).unwrap();
        let mut tr = RuleTracker::new(&[&set], 16, i64::MAX).unwrap();
        tr.on_damage(20, "P1", "Um-Realm", 100, 1000);
        tr.on_damage(20, "P1", "Um-Realm", 100, 5000);
        tr.on_damage(20, "P2", "Dois-Realm", 100, 6000); // dentro da tolerância
        for s in 1..=4 {
            tr.on_aura(10, "P2", "Dois-Realm", s, true, 7000 + s as i64);
        }
        tr.on_enemy_cast(30, "Creature-1", "Add", 8000);
        tr.on_interrupt(30, "P1", "Um-Realm", "Creature-1", "Add", 9000);

        let res = tr.finish(&HashMap::default(), &HashMap::default());
        let get = |k: &str| res.iter().find(|r| r.key == k).unwrap();
        let puddle = get("puddle");
        assert_eq!(puddle.failures, 1);
        assert_eq!(puddle.players.len(), 1);
        assert_eq!(puddle.players[0].message.pt, "Um pisou 2x");
        let venom = get("venom");
        assert_eq!(venom.players[0].count, 4);
        assert_eq!(venom.failures, 1, "1 player passou do warn_stacks");
        let int = get("mythic_only");
        assert_eq!(int.failures, 1);
        assert!(int.players[0].credit);
        // cada cast em ordem: o 1º passou, o 2º foi cortado por Um
        let casts: Vec<Option<&str>> = int.casts.iter().map(|c| c.interrupted_by.as_deref()).collect();
        assert_eq!(casts, [None, Some("Um-Realm")]);
    }

    #[test]
    fn cast_waves_need_exactly_one_trigger() {
        let rule = |waves: &str| {
            format!(
                "name: Boss\nencounter_id: 44\nmechanics:\n  - key: wave\n    name: Wave\n    type: avoidable_damage\n    detect: {{ damage_ids: [80], min_amount: 230000 }}\n    waves: {waves}\n  - key: pool\n    name: Pool\n    type: soak\n    detect: {{ damage_ids: [90] }}\n    soak: {{ radius: 8 }}\n"
            )
        };
        // os dois gatilhos, ou nenhum: a regra inteira é recusada, com a key na mensagem
        for bad in ["{ aura: 1, cast_id: 2, speed: 13.5, width: 6, duration_s: 7 }", "{ speed: 13.5, width: 6, duration_s: 7 }"] {
            let err = RuleSet::parse("t.yaml", &rule(bad)).err().unwrap();
            assert!(err.contains("t.yaml") && err.contains("wave"), "{err}");
        }
        let set = RuleSet::parse("t.yaml", &rule("{ cast_id: 2, speed: 13.5, width: 6, duration_s: 7 }")).unwrap();
        let tr = RuleTracker::new(&[&set], 16, i64::MAX).unwrap();
        let infos = tr.cast_waves();
        assert_eq!(infos.len(), 1);
        let w = &infos[0];
        assert_eq!((w.index, w.key.as_str(), w.spell_id, w.cast_id), (0, "wave", 80, 2));
        assert_eq!((w.start, w.speed, w.width, w.duration_s), (0.0, 13.5, 6.0, 7.0));
        // a onda de cast não é onda de aura
        assert!(tr.waves_for_aura(2).is_none());
        // onde estava no acerto: o golpe direto que passa do `min_amount` (com o absorvido); o tick não
        assert_eq!(tr.spot_for(80, 250_000, false), Some(0));
        assert_eq!(tr.spot_for(80, 200_000, false), None);
        assert_eq!(tr.spot_for(80, 250_000, true), None);
        // o soak continua como antes
        assert_eq!(tr.spot_for(90, 1, false), Some(1));
        assert_eq!(tr.spot_for(90, 1, true), Some(1));
    }

    #[test]
    fn aura_options_amount_and_culprits() {
        let yaml = r#"
name: "Boss"
encounter_id: 43
mechanics:
  - key: detonation
    name: Detonation
    type: failure_event
    detect: { fail_ids: [50], min_amount: 800000, culprit_auras: [51] }
    message: "{count} detonação(ões)"
    blame_message: "{player} carregava o orb"
  - key: bomb
    name: Bomb
    type: avoidable_damage
    detect: { damage_ids: [60], excludes_aura: 61 }
  - key: double
    name: Double
    type: avoidable_damage
    detect: { damage_ids: [70], requires_aura: 71 }
"#;
        let set = RuleSet::parse("t.yaml", yaml).unwrap();
        let mut tr = RuleTracker::new(&[&set], 16, i64::MAX).unwrap();
        // tick normal não é falha; explosão sim — culpado é quem perdeu a aura junto
        tr.on_aura(51, "C", "Carrier-R", 1, true, 1_000);
        tr.on_aura(51, "D", "Other-R", 1, true, 1_000);
        tr.on_damage(50, "P1", "Um-R", 300_000, 2_000);
        tr.on_aura(51, "C", "Carrier-R", 0, true, 4_990);
        tr.on_damage(50, "P1", "Um-R", 1_200_000, 5_000);
        tr.on_damage(50, "P2", "Dois-R", 1_100_000, 5_010);
        tr.on_aura(51, "D", "Other-R", 0, true, 9_000); // expirou depois: não é culpado
        // bomba: o portador perdeu a aura 20ms antes do dano e não conta; quem estava perto conta
        tr.on_aura(61, "B", "Bomber-R", 1, true, 10_000);
        tr.on_aura(61, "B", "Bomber-R", 0, true, 15_000);
        tr.on_damage(60, "B", "Bomber-R", 500, 15_020);
        tr.on_damage(60, "P1", "Um-R", 500, 15_020);
        // soak duplo: aura aplicada no próprio hit não conta; a de antes conta
        tr.on_aura(71, "P1", "Um-R", 1, true, 20_000);
        tr.on_damage(70, "P1", "Um-R", 500, 20_000);
        tr.on_damage(70, "P1", "Um-R", 500, 60_000);
        // a aura que cai junto com o golpe (até 50ms antes, o log tira antes do dano) ainda conta;
        // a que caiu 200ms antes, não
        tr.on_aura(71, "P2", "Dois-R", 1, true, 61_000);
        tr.on_aura(71, "P2", "Dois-R", 0, true, 62_000);
        tr.on_damage(70, "P2", "Dois-R", 500, 62_000);
        tr.on_aura(71, "P3", "Tres-R", 1, true, 61_000);
        tr.on_aura(71, "P3", "Tres-R", 0, true, 62_000);
        tr.on_damage(70, "P3", "Tres-R", 500, 62_200);

        let res = tr.finish(&HashMap::default(), &HashMap::default());
        let get = |k: &str| res.iter().find(|r| r.key == k).unwrap();
        let det = get("detonation");
        assert_eq!(det.failures, 1);
        assert_eq!(det.summary.pt, "1 detonação(ões)");
        assert_eq!(det.players.iter().map(|p| p.message.pt.as_str()).collect::<Vec<_>>(), ["Carrier carregava o orb"]);
        let bomb = get("bomb");
        assert_eq!(bomb.players.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), ["Um-R"]);
        let double = get("double");
        assert_eq!(double.players.iter().map(|p| (p.name.as_str(), p.count)).collect::<Vec<_>>(), [("Dois-R", 1), ("Um-R", 1)]);
    }

    #[test]
    fn ground_marks_by_kind_and_rule() {
        let yaml = r#"
name: "Boss"
encounter_id: 45
mechanics:
  - { key: dodge, name: Dodge, type: avoidable_damage, detect: { damage_ids: [1] } }
  - { key: pool, name: Pool, type: unavoidable, detect: { damage_ids: [2] }, ground: { lingers_s: 6 } }
  - { key: raid, name: Raid, type: unavoidable, detect: { damage_ids: [3] } }
  - { key: off, name: Off, type: avoidable_damage, detect: { damage_ids: [4] }, ground: false }
  - { key: buster, name: Buster, type: avoidable_damage, roles: [tank], detect: { damage_ids: [5] } }
"#;
        let set = RuleSet::parse("t.yaml", yaml).unwrap();
        let tr = RuleTracker::new(&[&set], 16, i64::MAX).unwrap();
        assert_eq!(tr.ground_for(1), Some(("dodge", "Dodge", 2_000)));
        assert_eq!(tr.ground_for(2), Some(("pool", "Pool", 6_000)));
        assert_eq!(tr.ground_for(3), None);
        assert_eq!(tr.ground_for(4), None);
        assert_eq!(tr.ground_for(5), None);
    }

    #[test]
    fn pairing_blames_who_walked_into_the_wrong_partner() {
        let yaml = r#"
name: "Boss"
encounter_id: 45
mechanics:
  - key: helical
    name: Helical Toxins
    type: failure_event
    detect:
      aura_id: 10
      damage_ids: [11]
      pairing: { aura_id: 10, tick_id: 11 }
    message: "{count} soma(s) errada(s)"
"#;
        let set = RuleSet::parse("t.yaml", yaml).unwrap();
        let mut tr = RuleTracker::new(&[&set], 16, i64::MAX).unwrap();
        assert!(tr.wants_positions());
        for (g, n, base, y) in [("A", "Alice-R", 3000, 0.0), ("B", "Bob-R", 3000, 20.0), ("C", "Carol-R", 1000, 40.0), ("D", "Dan-R", 1000, 60.0)] {
            tr.on_aura(10, g, n, 1, true, 0);
            tr.on_tick(11, g, base, 2_000);
            for t in (0..=5_000).step_by(250) {
                // Alice anda de (0,0) até Bob em (0,20); os outros ficam parados
                let y = if g == "A" { 19.0 * t as f32 / 5_000.0 } else { y };
                tr.on_player_pos(g, 0.0, y, 0.0, t);
            }
        }
        tr.on_aura(10, "A", "Alice-R", 6, true, 5_000);
        tr.on_aura(10, "B", "Bob-R", 6, true, 5_000);
        let res = tr.finish(&HashMap::default(), &HashMap::default());
        let m = res.iter().find(|r| r.key == "helical").unwrap();
        assert_eq!(m.failures, 1);
        assert_eq!(m.pairings.len(), 1);
        assert_eq!(m.players.len(), 1);
        assert_eq!(m.players[0].message.pt, "foi até Bob e a soma deu 3 + 3 = 6");
        assert_eq!(m.players[0].message.en, "walked into Bob and the sum was 3 + 3 = 6");
    }

    #[test]
    fn orb_detonation_blames_who_brought_the_orb() {
        let yaml = r#"
name: "Boss"
encounter_id: 45
mechanics:
  - key: detonation
    name: Detonation
    type: failure_event
    detect:
      fail_ids: [50]
      min_amount: 800000
      confirm_aura: 50
      orbs:
        breaker: { cast_id: 99, half_angle: 40, range: 40 }
        kinds:
          - { npc_id: 1, carry_aura: 10, volatile: true, name: { pt: roxo, en: purple } }
          - { npc_id: 2, carry_aura: 20, name: { pt: verde, en: green } }
    message: "{count} detonação(ões)"
"#;
        let set = RuleSet::parse("t.yaml", yaml).unwrap();
        let mut tr = RuleTracker::new(&[&set], 16, i64::MAX).unwrap();
        assert!(tr.wants_positions());
        tr.on_enemy_cast_at(5, "G1", Some(2), 0.0, 0.0, 0.0, None, 100); // verde parado em (0,0)
        // Alice pega o roxo e anda até 3 jardas do verde
        for (i, t) in (1_000..=4_000).step_by(250).enumerate() {
            tr.on_player_pos("A", 30.0 - i as f32 * 2.25, 0.0, 0.0, t);
        }
        tr.on_aura(10, "A", "Alice-R", 1, true, 1_000);
        // explosão: aplica o DoT e bate gigante; o tick seguinte do DoT não é outra explosão
        tr.on_aura(50, "P1", "Um-R", 1, true, 4_000);
        tr.on_damage(50, "P1", "Um-R", 1_200_000, 4_001);
        tr.on_damage(50, "P1", "Um-R", 1_200_000, 6_001);
        let res = tr.finish(&HashMap::default(), &HashMap::default());
        let det = res.iter().find(|r| r.key == "detonation").unwrap();
        assert_eq!(det.failures, 1);
        assert_eq!(det.players.len(), 1);
        assert_eq!(det.players[0].message.pt, "Alice levou o roxo a 3 jardas de um verde no chão");
        assert_eq!(det.players[0].message.en, "Alice took the purple within 3 yards of a green on the ground");
    }

    #[test]
    fn dispel_delay_and_missed_dispels() {
        let yaml = r#"
name: "Boss"
encounter_id: 44
mechanics:
  - key: poison
    name: Venomfang
    type: dispel
    detect: { aura_id: 80 }
    max_delay: 4
"#;
        let set = RuleSet::parse("t.yaml", yaml).unwrap();
        let mut tr = RuleTracker::new(&[&set], 16, i64::MAX).unwrap();
        // A: dispel em 1,5s (ok); B: dispel em 6s (atrasado); C: expirou sem dispel
        // no log a remoção vem antes do SPELL_DISPEL, no mesmo instante
        tr.on_aura(80, "A", "A-R", 1, true, 1_000);
        tr.on_aura(80, "A", "A-R", 0, true, 2_500);
        tr.on_dispel(80, "A", "H", "Healer-R", 2_500);
        tr.on_aura(80, "B", "B-R", 1, true, 3_000);
        tr.on_aura(80, "B", "B-R", 0, true, 9_000);
        tr.on_dispel(80, "B", "H", "Healer-R", 9_000);
        tr.on_aura(80, "C", "C-R", 1, true, 10_000);
        tr.on_aura(80, "C", "C-R", 0, true, 24_000);

        let res = tr.finish(&HashMap::default(), &HashMap::default());
        let m = &res[0];
        assert_eq!(m.failures, 2);
        assert_eq!(m.summary.pt, "2 de 3 Venomfang sem dispel a tempo · dispel médio 3,8s");
        assert_eq!(m.summary.en, "2 of 3 Venomfang not dispelled in time · average dispel 3.8s");
        assert_eq!(m.dispels.iter().map(|d| d.delay_ms).collect::<Vec<_>>(), [Some(1_500), Some(6_000), None]);
        let blamed: Vec<&str> = m.players.iter().filter(|p| !p.credit).map(|p| p.name.as_str()).collect();
        assert_eq!(blamed.len(), 2);
        assert!(m.players.iter().any(|p| p.credit && p.name == "Healer-R" && p.count == 2));
    }

    #[test]
    fn user_tuning_layers_over_the_rules() {
        let mut book = RuleBook::embedded();
        let t: Tuning = serde_json::from_value(serde_json::json!({
            "encounter_id": 3421,
            "mechanics": {
                "caustic_globule": { "enabled": false },
                // no Mítico o YAML sobe para wipe; o ajuste do usuário vale em todas
                "eternal_venom": { "severity": "minor", "warn_stacks": 5, "focus": true }
            },
            "custom": [{ "key": "minha_poca", "name": "Poça", "type": "avoidable_damage", "severity": "major",
                         "detect": { "damage_ids": [123] }, "tip": "sair", "message": "{player} na poça" }]
        }))
        .unwrap();
        book.apply_tuning(&t).unwrap();
        let set = book.find(3421, "The Twin Fangs").unwrap();
        let ms = set.mechanics_for(16, i64::MAX).unwrap();
        assert!(ms.iter().all(|m| m.key != "caustic_globule"), "desligada");
        let ev = ms.iter().find(|m| m.key == "eternal_venom").unwrap();
        assert_eq!((ev.severity.as_str(), ev.warn_stacks, ev.focus), ("minor", Some(5), true));
        assert_eq!(ev.tuned, vec!["severity", "warn_stacks"]);
        let c = ms.iter().find(|m| m.key == "minha_poca").unwrap();
        assert!(c.custom && c.kind == MechanicType::AvoidableDamage);
        // o padrão continua disponível para a tela de ajustes
        assert!(book.base(3421).unwrap().raw_mechanics().iter().any(|m| m.get("key").and_then(Value::as_str) == Some("caustic_globule")));

        // ajuste inválido: erro e o boss segue com a regra de antes
        let bad: Tuning = serde_json::from_value(serde_json::json!({ "encounter_id": 3421, "custom": [{ "key": "x", "name": "x", "type": "nao_existe" }] })).unwrap();
        assert!(book.apply_tuning(&bad).is_err());
        assert!(book.find(3421, "The Twin Fangs").unwrap().mechanics_for(16, i64::MAX).unwrap().iter().any(|m| m.key == "minha_poca"));
    }

    #[test]
    fn view_base_has_callouts_and_severity_by_difficulty() {
        let book = RuleBook::embedded();
        let base = book.view_base();
        let mech = |enc: u64, key: &str| {
            base.as_array()
                .unwrap()
                .iter()
                .find(|s| s["encounterId"] == enc)
                .and_then(|s| s["mechanics"].as_array().unwrap().iter().find(|m| m["key"] == key))
                .cloned()
                .unwrap()
        };
        let ghosts = mech(3429, "dread_collision");
        assert_eq!(ghosts["name"], "Malevolent Resonance");
        assert_eq!(ghosts["callout"]["pt"], "Fantasmas se encostando");
        assert_eq!(ghosts["severity"], "wipe");
        // Ula'tek: a Viper chocada é grave e sobe para causa no Mítico
        let viper = mech(3492, "viper_hatched");
        assert_eq!((viper["severity"].as_str(), viper["bySeverity"]["mythic"].as_str()), (Some("major"), Some("wipe")));
        // sem `severity` no YAML vale o padrão do motor
        assert!(base.as_array().unwrap().iter().flat_map(|s| s["mechanics"].as_array().unwrap()).all(|m| m["severity"].is_string()));
    }

    #[test]
    fn display_only_tuning_fields_are_accepted() {
        let mut book = RuleBook::embedded();
        let t: Tuning = serde_json::from_value(serde_json::json!({
            "encounter_id": 3429,
            "mechanics": { "dread_collision": { "alias": "Fantasmas", "hidden": true }, "coalesced_venom_pulse": { "severity": "none" } }
        }))
        .unwrap();
        book.apply_tuning(&t).unwrap();
        let ms = book.find(3429, "The Coiled Altar").unwrap().mechanics_for(16, i64::MAX).unwrap();
        // apelido e escondida são da interface: o motor continua medindo a mecânica
        let g = ms.iter().find(|m| m.key == "dread_collision").unwrap();
        assert_eq!((g.name.as_str(), g.callout.as_ref().map(|c| c.en.as_str())), ("Malevolent Resonance", Some("Ghosts touching")));
        assert!(g.tuned.is_empty());
        assert_eq!(ms.iter().find(|m| m.key == "coalesced_venom_pulse").unwrap().severity, "none");
    }

    #[test]
    fn embedded_rules_parse() {
        let book = RuleBook::embedded();
        assert!(book.errors.is_empty(), "{:?}", book.errors);
        assert!(book.find(3421, "The Twin Fangs").is_some());
    }

    #[test]
    fn coiled_altar_replay_uses_spell_geometry_without_duplicate_ground_marks() {
        let book = RuleBook::embedded();
        let sets = book.for_encounter(3429, "The Coiled Altar");
        let tracker = RuleTracker::new(&sets, 16, i64::MAX).unwrap();
        for (damage, cast) in [(1283594, 1283489), (1299296, 1299267)] {
            let info = tracker.soak_info(tracker.spot_for(damage, 0, false).unwrap()).unwrap();
            assert_eq!((info.radius, info.cast_id, info.players), (9.0, Some(cast), Some(5)));
            assert!(tracker.ground_for(damage).is_none());
        }
        for damage in [1299684, 1286620, 1307292] {
            assert!(tracker.cone_for(damage).is_some());
            assert!(tracker.ground_for(damage).is_none());
        }
        let blasts = tracker.blast_specs();
        assert_eq!(blasts.len(), 2);
        for blast in blasts {
            // 45 jd medido nos logs de 14 e 15/10 (o tooltip diz 40)
            assert_eq!((blast.spec.radius, blast.spec.delay_ms), (45.0, 6_000));
            assert!(tracker.ground_for(blast.spell_id).is_none());
        }
        assert!(tracker.is_blast_spell(1283631));
        assert_eq!(tracker.ground_contour_cell(1283290), Some(2.0));
        // poças de tamanho conhecido: Noxious Ground depois de cada Fangs, Defiled Ground depois de cada Defilement
        let pools = tracker.pool_specs();
        assert_eq!(pools.iter().map(|p| (p.0.as_str(), p.3.cast_id, p.3.shapes.len())).collect::<Vec<_>>(), vec![("noxious_ground", 1282487, 2), ("defiled_ground", 1298381, 2)]);
        let heroic = RuleTracker::new(&sets, 15, i64::MAX).unwrap();
        assert_eq!(heroic.ground_contour_cell(1298591), Some(2.0));
    }

    #[test]
    fn twin_fangs_replay_places_the_smash_and_clears_the_orbs() {
        let book = RuleBook::embedded();
        let sets = book.for_encounter(3421, "The Twin Fangs");
        let tracker = RuleTracker::new(&sets, 16, i64::MAX).unwrap();
        // o smash do Stone Breaker: um círculo por cast, 25 jd na frente do Ithraz
        let smash = tracker.cast_soaks();
        assert_eq!(smash.iter().map(|(_, s)| (s.key.as_str(), s.cast_id, s.ahead, s.radius)).collect::<Vec<_>>(), vec![("stone_breaker", Some(1288538), Some(25.0), 3.0)]);
        // o orb (Barbed Bulwark) sai do mapa no soak do Caustic Globule (raio 5) ou em 15s
        let clears = tracker.unit_clears();
        assert_eq!(clears.len(), 1);
        let globule = tracker.spot_for(1289201, 0, false).unwrap();
        assert_eq!((clears[0].npc, clears[0].cleared_by, clears[0].lifetime_ms), (269194, Some((globule, 5.0)), Some(15_000)));
        assert_eq!(tracker.unit_aura_for(1303378).map(|a| (a.2, a.3)), Some((true, false)));
    }

    #[test]
    fn falha_pela_aura_culpa_quem_perdeu_o_ovo() {
        let yaml = r#"
encounter_id: 1
name: T
mechanics:
  - key: hatch
    name: Hatch
    type: failure_event
    detect: { fail_ids: [80], fail_aura_ids: [81], culprit_auras: [82] }
    message: "{count} chocou"
    blame_message: "{player} perdeu o ovo"
"#;
        let set = RuleSet::parse("t.yaml", yaml).unwrap();
        let mut tr = RuleTracker::new(&[&set], 16, i64::MAX).unwrap();
        tr.on_aura(82, "C", "Carrier-R", 1, true, 1_000);
        tr.on_aura(82, "D", "Other-R", 1, true, 1_000);
        // aura que não é de falha: nada
        assert!(tr.on_fail_aura(99, "P1", "Um-R", 4_000).is_empty());
        // o portador perde o ovo; a aura cai no raid 50ms depois e o dano 1s depois (mesma falha)
        tr.on_aura(82, "C", "Carrier-R", 0, true, 5_000);
        assert_eq!(tr.on_fail_aura(81, "P1", "Um-R", 5_050).len(), 1);
        assert!(tr.on_fail_aura(81, "P2", "Dois-R", 5_050).is_empty());
        tr.on_damage(80, "P1", "Um-R", 100_000, 6_050);
        tr.on_aura(82, "D", "Other-R", 0, true, 9_000); // perdeu depois: não é culpado
        let res = tr.finish(&HashMap::default(), &HashMap::default());
        let hatch = res.iter().find(|r| r.key == "hatch").unwrap();
        assert_eq!(hatch.failures, 1);
        assert_eq!(hatch.players.iter().map(|p| p.message.pt.as_str()).collect::<Vec<_>>(), ["Carrier perdeu o ovo"]);
    }

    #[test]
    fn ulatek_eggs_leave_on_last_line_or_on_the_shell() {
        let book = RuleBook::embedded();
        let sets = book.for_encounter(3492, "Ula'tek");
        let tracker = RuleTracker::new(&sets, 16, i64::MAX).unwrap();
        let mut eggs: Vec<(u32, bool, Option<AuraClear>, Option<i64>)> =
            tracker.unit_clears().iter().map(|c| (c.npc, c.until_last_line, c.by_aura, c.lifetime_ms)).collect();
        eggs.sort_by_key(|e| e.0);
        let shell = Some(AuraClear { aura: 1307612, radius: 15.0, within_ms: 3_000 });
        // cauda (259555, 267418) e Ula'tek espectral (268029) na última linha; Spectral Coil (267679) 3 s depois do golpe
        assert_eq!(
            eggs,
            vec![
                (259555, true, None, None),
                (265644, true, shell, None),
                (267418, true, None, None),
                (267679, false, None, Some(3_000)),
                (268029, true, None, None),
                (268121, true, shell, None),
            ]
        );
    }

    #[test]
    fn vashnik_plague_froth_sends_four_axis_waves() {
        let book = RuleBook::embedded();
        let sets = book.for_encounter(3455, "Vashnik the Malignant");
        let tracker = RuleTracker::new(&sets, 16, i64::MAX).unwrap();
        let (key, _, spell, w) = tracker.waves_for_aura(1281913).unwrap();
        assert_eq!((key, spell, w.directions, w.angle), ("plague_wave", 1295798, 4, 0.0));
        assert_eq!((w.start, w.speed, w.width, w.duration_s), (4.0, 12.3, 6.0, 5.0));
        assert!(tracker.waves_for_aura(1281910).is_none());
        assert!(tracker.cast_waves().is_empty());
        // os tumores: desenhados desde a primeira linha (só quem tem posição no fim do cast) e contados vivos
        let tumor = tracker.seen_units().iter().find(|u| u.npc == 269430).unwrap();
        assert!(tumor.from_first_line && tumor.count);
        assert!(tracker.replay_npcs().contains(&269430));
        // cada add na cor da fonte de onde sai, com um ícone
        let looks: Vec<(u32, Option<&str>, Option<u32>)> = tracker.unit_looks().iter().map(|l| (l.npc, l.color.as_deref(), l.icon)).collect();
        assert!(looks.contains(&(260905, Some("#f97316"), Some(1305901))));
        assert!(looks.contains(&(260895, Some("#a78bfa"), Some(1312366))));
    }

    #[test]
    fn unit_looks_carry_the_rule_name() {
        // a Ula'tek espectral se chama "Ula'tek" no log, como o boss: o mapa usa o nome da regra
        let book = RuleBook::embedded();
        let sets = book.for_encounter(3492, "Ula'tek");
        let tracker = RuleTracker::new(&sets, 16, i64::MAX).unwrap();
        let name = |npc: u32| tracker.unit_looks().iter().find(|l| l.npc == npc).and_then(|l| l.name.clone());
        assert_eq!(name(268029).as_deref(), Some("Ula'tek (spectral)"));
        assert_eq!(name(257758).as_deref(), Some("Ula'tek"));
    }

    #[test]
    fn global_rules_join_boss_rules() {
        let book = RuleBook::embedded();
        let sets = book.for_encounter(3421, "The Twin Fangs");
        assert!(sets.len() >= 2 && !sets[0].global && sets[1..].iter().all(|s| s.global));
        // encontro sem regras próprias ainda recebe as globais
        let other = book.for_encounter(9999, "Outro Boss");
        assert!(!other.is_empty() && other.iter().all(|s| s.global));

        let mut tr = RuleTracker::new(&other, 16, i64::MAX).unwrap();
        tr.on_damage(0, "P1", "Um-Realm", 5000, 1000); // queda (ENVIRONMENTAL_DAMAGE)
        let res = tr.finish(&HashMap::default(), &HashMap::default());
        assert_eq!(res.iter().find(|m| m.key == "environmental").unwrap().failures, 1);
    }

    #[test]
    fn phase_duration_times_each_window() {
        let src = r#"
name: "Fase"
encounter_id: 1
mechanics:
  - key: stasis
    name: Stasis
    type: phase_duration
    severity: minor
    detect: { aura_id: 500 }
    target_s: 10
    max_s: 15
    message: "{count} lenta"
"#;
        let set = RuleSet::parse("fase.yaml", src).unwrap();
        let mut tr = RuleTracker::new(&[&set], 16, i64::MAX).unwrap();
        // dois bosses recebem a aura juntos: uma janela só
        tr.on_aura(500, "Boss-A", "A", 1, false, 1_000);
        tr.on_aura(500, "Boss-B", "B", 1, false, 1_001);
        tr.on_aura(500, "Boss-A", "A", 0, false, 13_010); // 12s: dentro
        tr.on_aura(500, "Boss-B", "B", 0, false, 13_011);
        tr.on_aura(500, "Boss-A", "A", 1, false, 100_000);
        tr.on_aura(500, "Boss-A", "A", 0, false, 118_005); // 18s: lenta
        tr.on_aura(500, "Boss-A", "A", 1, false, 200_000);
        tr.on_aura(500, "Boss-A", "A", 0, false, 206_000); // 6s, mas o raid morreu nela
        tr.on_aura(500, "Boss-A", "A", 1, false, 300_000); // wipe com a fase aberta
        tr.close_pull(305_000, false, &[201_000, 202_000, 203_000]);
        let m = tr.finish(&HashMap::default(), &HashMap::default()).into_iter().find(|m| m.key == "stasis").unwrap();
        assert_eq!(m.phases.len(), 4);
        assert_eq!(m.phases[0].end, Some(13_010));
        assert_eq!(m.phases[2].deaths, 3);
        assert!(m.phases[3].wiped && m.phases[3].end.is_none());
        assert_eq!(m.failures, 3); // a lenta, a com mortes e o wipe
        assert_eq!(m.target_ms, Some(10_000));
        assert_eq!(m.summary.pt, "4 vezes: 12s, 18s, 6s (3 mortes), wipe · média 15s (alvo 10s)");
        assert_eq!(m.summary.en, "4 times: 12s, 18s, 6s (3 deaths), wipe · average 15s (target 10s)");
    }

    #[test]
    fn exclusive_auras_blames_crossing_outside_swaps() {
        let yaml = r#"
name: "Boss"
encounter_id: 44
mechanics:
  - key: stasis
    name: Stasis
    type: phase_duration
    detect: { aura_id: 90 }
  - key: double_mark
    name: Double Mark
    type: exclusive_auras
    severity: major
    detect: { aura_ids: [80, 81] }
    swap_after: stasis
    grace_s: 20
    message: "{player} pegou as duas ({count}x)"
"#;
        let set = RuleSet::parse("t.yaml", yaml).unwrap();
        let mut tr = RuleTracker::new(&[&set], 16, i64::MAX).unwrap();
        // pulsos de 5s: cada um soma uma stack na aura do lado em que o player está
        let mut stacks: HashMap<(&str, u32), u32> = HashMap::default();
        let mut pulse = |tr: &mut RuleTracker, guid: &'static str, aura: u32, t: i64| {
            let s = stacks.entry((guid, aura)).or_default();
            *s += 1;
            tr.on_aura(aura, guid, &format!("{guid}-R"), *s, true, t);
        };
        // começo do pull: A pega as duas se posicionando (folga)
        pulse(&mut tr, "A", 80, 5_000);
        pulse(&mut tr, "A", 81, 5_000);
        for t in (10_000..=60_000).step_by(5_000) {
            pulse(&mut tr, "A", 80, t);
            pulse(&mut tr, "B", 81, t);
        }
        // B passa perto do outro boss: erro; volta e passa de novo logo em seguida = o mesmo erro
        pulse(&mut tr, "B", 80, 40_000);
        pulse(&mut tr, "B", 80, 45_000);
        // intermissão de 60s a 70s; todo mundo troca de lado logo depois (folga)
        tr.on_aura(90, "Boss", "Boss", 1, false, 60_000);
        tr.on_aura(90, "Boss", "Boss", 0, false, 70_000);
        pulse(&mut tr, "A", 81, 75_000);
        pulse(&mut tr, "B", 80, 75_000);
        // A ainda tem a marca antiga, mas sem pulso: não é erro
        pulse(&mut tr, "A", 81, 100_000);
        // 7 players em um ciclo de pulso: coletivo, sem culpa
        for g in ["C", "D", "E", "F", "G", "H", "I"] {
            pulse(&mut tr, g, 80, 110_000);
            pulse(&mut tr, g, 81, 113_000);
        }
        tr.close_pull(120_000, true, &[]);
        let res = tr.finish(&HashMap::default(), &HashMap::default());
        let m = res.iter().find(|r| r.key == "double_mark").unwrap();
        let blamed: Vec<(&str, u32)> = m.players.iter().map(|p| (p.name.as_str(), p.count)).collect();
        assert_eq!(blamed, [("B-R", 1)]);
        assert_eq!(m.failures, 1);
        assert_eq!(m.players[0].message.pt, "B pegou as duas (1x)");
        assert_eq!(m.events.last().unwrap().detail.pt, "7 players pegaram Double Mark juntos (não conta)");
    }

    #[test]
    fn hit_aura_counts_only_when_confirm_aura_changes() {
        let yaml = r#"
name: "Boss"
encounter_id: 45
mechanics:
  - key: wave
    name: Wave
    type: avoidable_damage
    severity: major
    detect: { hit_aura_id: 100, confirm_aura: 101 }
    message: "{player} pegou {count} ondas"
  - key: pulse
    name: Pulse
    type: unavoidable
    detect: { damage_ids: [102] }
"#;
        let set = RuleSet::parse("t.yaml", yaml).unwrap();
        let mut tr = RuleTracker::new(&[&set], 16, i64::MAX).unwrap();
        // A: onda e o stack sobe 12ms depois
        tr.on_aura(100, "A", "A-R", 1, true, 10_000);
        tr.on_aura(101, "A", "A-R", 3, true, 10_012);
        tr.on_aura(100, "A", "A-R", 0, true, 10_400);
        // B: stack chega um pouco antes da aura; depois a onda letal (stack cai de 9 para 7)
        tr.on_aura(101, "B", "B-R", 2, true, 20_000);
        tr.on_aura(100, "B", "B-R", 1, true, 20_150);
        tr.on_aura(101, "B", "B-R", 9, true, 25_000);
        tr.on_aura(100, "B", "B-R", 1, true, 30_000);
        tr.on_aura(101, "B", "B-R", 7, true, 30_040);
        // C: aura sem mudança de stack (imune/morreu) e pulso sozinho: não contam
        tr.on_aura(100, "C", "C-R", 1, true, 40_000);
        tr.on_aura(101, "C", "C-R", 0, true, 40_050); // limpeza total não confirma
        tr.on_damage(102, "C", "C-R", 500_000, 41_000);
        let res = tr.finish(&HashMap::default(), &HashMap::default());
        let m = res.iter().find(|r| r.key == "wave").unwrap();
        let got: Vec<(&str, u32)> = m.players.iter().map(|p| (p.name.as_str(), p.count)).collect();
        assert_eq!(got, [("B-R", 2), ("A-R", 1)]);
        assert_eq!(m.failures, 3);
        assert_eq!(m.players[0].message.pt, "B pegou 2 ondas");
        assert_eq!(m.spell_id, Some(100));
    }

    #[test]
    fn stack_limit_tells_where_each_stack_came_from() {
        let yaml = r#"
name: "Boss"
encounter_id: 46
mechanics:
  - key: venom
    name: Venom
    type: stack_limit
    detect: { aura_id: 200 }
    warn_stacks: 3
    message: "{player} chegou a {stacks}"
    sources: [wave, line, adds, spit_target]
    removed_by: [feast]
  - key: wave
    name: Wave
    type: avoidable_damage
    detect: { hit_aura_id: 201, confirm_aura: 200 }
  - key: line
    name: Line
    type: avoidable_damage
    detect: { damage_ids: [202], excludes_aura: 203 }
  - key: adds
    name: Adds
    type: unavoidable
    detect: { damage_ids: [204] }
  - key: spit_target
    name: Spit
    type: unavoidable
    detect: { damage_ids: [202] }
  - key: feast
    name: Feast
    type: unavoidable
    detect: { damage_ids: [205] }
"#;
        let set = RuleSet::parse("t.yaml", yaml).unwrap();
        let mut tr = RuleTracker::new(&[&set], 16, i64::MAX).unwrap();
        let v = |tr: &mut RuleTracker, s: u32, t: i64| tr.on_aura(200, "P", "P-R", s, true, t);
        // adds (hit absorvido inteiro: SPELL_MISSED ainda dá origem)
        tr.on_missed(204, "P", 1_000);
        v(&mut tr, 1, 1_010);
        // alvo do spit (tem a aura de alvo): inevitável
        tr.on_aura(203, "P", "P-R", 1, true, 2_000);
        tr.on_damage(202, "P", "P-R", 100, 3_000);
        v(&mut tr, 2, 3_005);
        tr.on_aura(203, "P", "P-R", 0, true, 3_010);
        // na linha de outro (sem a aura): evitável
        tr.on_damage(202, "P", "P-R", 100, 10_000);
        v(&mut tr, 3, 10_005);
        // onda: o stack chega antes da aura
        v(&mut tr, 4, 20_000);
        tr.on_aura(201, "P", "P-R", 1, true, 20_100);
        // feast tira um; um stack sem nada perto fica sem origem
        tr.on_damage(205, "P", "P-R", 100, 30_000);
        v(&mut tr, 3, 30_020);
        v(&mut tr, 4, 40_000);
        // Q chega a 3 stacks só com adds: passa do warn, mas não é culpado (nada evitável)
        for (k, t) in [(1, 50_000), (2, 60_000), (3, 70_000)] {
            tr.on_damage(204, "Q", "Q-R", 100, t);
            tr.on_aura(200, "Q", "Q-R", k, true, t + 5);
        }
        let res = tr.finish(&HashMap::default(), &HashMap::default());
        let m = res.iter().find(|r| r.key == "venom").unwrap();
        let blamed: Vec<&str> = m.players.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(blamed, ["P-R"]);
        assert_eq!(m.failures, 1);
        // a origem vem de todos, quem tem evitável primeiro
        let rows: Vec<(&str, u32, u32)> = m
            .stack_origins
            .iter()
            .map(|o| (o.name.as_str(), o.avoidable.iter().map(|x| x.count).sum(), o.unavoidable.iter().map(|x| x.count).sum()))
            .collect();
        assert_eq!(rows, [("P-R", 2, 2), ("Q-R", 0, 3)]);
        assert_eq!(m.stack_origins[0].avoidable[0].key, "line");
        assert_eq!(m.stack_origins[0].removed[0].count, 1);
        assert_eq!(m.stack_origins[0].unknown, 1);
        assert_eq!(m.players[0].message.pt, "P chegou a 4 · evitáveis: Line 1, Wave 1 · inevitáveis: Adds 1, Spit 1 · −1 Feast · 1 sem origem");
        assert_eq!(m.players[0].message.en, "P chegou a 4 · avoidable: Line 1, Wave 1 · unavoidable: Adds 1, Spit 1 · −1 Feast · 1 without a source");
    }

    const EMPATE: &str = r#"
encounter_id: 7
name: Empate
mechanics:
  - key: poca
    name: Poca
    type: avoidable_damage
    detect: { damage_ids: [20] }
  - key: pilha
    name: Pilha
    type: stack_limit
    detect: { aura_id: 10 }
    sources: [poca]
    lethal_stacks: 9
    warn_stacks: 3
"#;

    fn tracker_empate() -> RuleTracker {
        let set = RuleSet::parse("empate.yaml", EMPATE).unwrap();
        RuleTracker::new(&[&set], 16, i64::MAX).unwrap()
    }

    /// Lista da poça (culpados ou créditos) com (guid, nome, vezes), inseridos na ordem dada.
    fn ordem_na_poca(players: &[(&str, &str, u32)], credit: bool) -> Vec<String> {
        let mut tr = tracker_empate();
        for &(guid, name, times) in players {
            let map = if credit { &mut tr.state[0].credits } else { &mut tr.state[0].players };
            for _ in 0..times {
                bump(map, guid, name, 0, 1_000);
            }
        }
        let res = tr.finish(&HashMap::default(), &HashMap::default());
        let m = res.into_iter().find(|m| m.key == "poca").unwrap();
        m.players.into_iter().filter(|p| p.credit == credit).map(|p| p.guid).collect()
    }

    #[test]
    fn culpados_de_mesmo_nome_saem_por_guid() {
        let mut players = [("P4", "Mesmo", 1), ("P1", "Mesmo", 1), ("P6", "Mesmo", 1), ("P2", "Mesmo", 1), ("P5", "Mesmo", 1), ("P3", "Mesmo", 1)];
        for _ in 0..32 {
            players.rotate_left(1);
            assert_eq!(ordem_na_poca(&players, false), ["P1", "P2", "P3", "P4", "P5", "P6"]);
        }
    }

    #[test]
    fn vezes_e_nome_do_culpado_vem_antes_do_guid() {
        let mut players = [("P9", "Zeta", 2), ("P7", "Alfa", 1), ("P1", "Gama", 1), ("P5", "Beta", 1)];
        for _ in 0..32 {
            players.rotate_left(1);
            assert_eq!(ordem_na_poca(&players, false), ["P9", "P7", "P5", "P1"]);
        }
    }

    #[test]
    fn creditos_de_mesmo_nome_saem_por_guid() {
        let mut players = [("P4", "Mesmo", 1), ("P1", "Mesmo", 1), ("P6", "Mesmo", 1), ("P2", "Mesmo", 1), ("P5", "Mesmo", 1), ("P3", "Mesmo", 1)];
        for _ in 0..32 {
            players.rotate_left(1);
            assert_eq!(ordem_na_poca(&players, true), ["P1", "P2", "P3", "P4", "P5", "P6"]);
        }
    }

    #[test]
    fn vezes_e_nome_do_credito_vem_antes_do_guid() {
        let mut players = [("P9", "Zeta", 2), ("P7", "Alfa", 1), ("P1", "Gama", 1), ("P5", "Beta", 1)];
        for _ in 0..32 {
            players.rotate_left(1);
            assert_eq!(ordem_na_poca(&players, true), ["P9", "P7", "P5", "P1"]);
        }
    }

    /// Origens dos stacks com (guid, nome, máximo de stacks), inseridas na ordem dada.
    fn ordem_das_origens(players: &[(&str, &str, u32)]) -> Vec<String> {
        let mut tr = tracker_empate();
        for &(guid, name, max) in players {
            bump(&mut tr.state[1].players, guid, name, 0, 1_000);
            tr.state[1].players.get_mut(guid).unwrap().max_stacks = max;
            tr.state[1].stack_changes.push((1_000, guid.to_string(), 0, 1));
        }
        let res = tr.finish(&HashMap::default(), &HashMap::default());
        let m = res.into_iter().find(|m| m.key == "pilha").unwrap();
        m.stack_origins.into_iter().map(|o| o.guid).collect()
    }

    #[test]
    fn origens_de_mesmo_nome_saem_por_guid() {
        let mut players = [("P4", "Mesmo", 1), ("P1", "Mesmo", 1), ("P6", "Mesmo", 1), ("P2", "Mesmo", 1), ("P5", "Mesmo", 1), ("P3", "Mesmo", 1)];
        for _ in 0..32 {
            players.rotate_left(1);
            assert_eq!(ordem_das_origens(&players), ["P1", "P2", "P3", "P4", "P5", "P6"]);
        }
    }

    #[test]
    fn stacks_e_nome_das_origens_vem_antes_do_guid() {
        let mut players = [("P9", "Zeta", 5), ("P7", "Alfa", 1), ("P1", "Gama", 1), ("P5", "Beta", 1)];
        for _ in 0..32 {
            players.rotate_left(1);
            assert_eq!(ordem_das_origens(&players), ["P9", "P7", "P5", "P1"]);
        }
    }

    #[test]
    fn validation_equals_three_full_passes() {
        let ok = "{ key: a, name: A, type: dispel }";
        let bad = [
            "{ key: n, name: N, type: nope }",
            "{ key: h, name: H, type: dispel, overrides: { heroic: { type: nope_h } } }",
            "{ key: m, name: M, type: dispel, overrides: { mythic: { severity: [1] } } }",
            "{ key: o, name: O, type: dispel, overrides: { normal: { priority: x } } }",
            "{ key: q, name: Q, type: dispel, history: [{ severity: minor }] }",
            "{ key: r, name: R, type: dispel, overrides: { heroic: { history: 3, tip: [1] } } }",
            "{ key: s, name: S, type: dispel, overrides: null }",
            "{ key: t, name: T, type: dispel, overrides: [1, 2] }",
            "!tagged { key: u, name: U, type: dispel, overrides: { heroic: { type: nope_u } } }",
            "7",
            ok,
        ];
        for a in bad { for b in bad { for c in bad {
            let mechanics: Vec<Value> = yaml_serde::from_str(&format!("- {a}\n- {b}\n- {c}\n")).unwrap();
            let set = RuleSet { file: "t".into(), name: "t".into(), encounter_id: None, global: false, mechanics, phases: vec![], replay_npcs: vec![], unit_clears: vec![], seen_units: vec![], unit_looks: vec![] };
            let old = [14, 15, 16].into_iter().try_for_each(|d| set.mechanics_for(d, i64::MAX).map(|_| ()));
            assert_eq!(set.validate(), old, "{a} | {b} | {c}");
        }}}
    }

    #[test]
    fn shared_book_is_the_embedded_book_and_stays_untouched() {
        let fresh = format!("{:?}", RuleBook::embedded());
        let mut mine = RuleBook::embedded_shared();
        assert!(matches!(mine, std::borrow::Cow::Borrowed(_)));
        let t: Tuning = serde_json::from_value(serde_json::json!({ "encounter_id": 3421, "mechanics": { "eternal_venom": { "severity": "minor" } } })).unwrap();
        mine.to_mut().apply_tuning(&t).unwrap();
        assert!(matches!(mine, std::borrow::Cow::Owned(_)));
        assert_eq!(format!("{:?}", *RuleBook::embedded_shared()), fresh);
    }
}
