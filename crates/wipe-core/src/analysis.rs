//! Análise em streaming: cada linha dentro de um encontro alimenta um `PullBuilder`,
//! que no ENCOUNTER_END vira um `Pull`. Nada do log fica em memória além do estado agregado.

use crate::bursts::BurstTracker;
use crate::data::{Consumable, GameData};
use crate::fight::{self, FightCapture};
use crate::report::*;
use crate::replay::{self, Trails};
use crate::rotation::{RotationBook, RotationTracker};
use crate::rules::{AuraClear, CastWaveInfo, RuleBook, RuleTracker, SoakInfo};
use crate::{GuidMap, GuidSet};
use crate::{HashMap, HashSet};
use std::collections::VecDeque;

/// Janela do death recap.
/// Origem de dano do ambiente (queda, lava...) e de dano sem origem no log: marcadores que a
/// interface traduz (o relatório salvo não fica preso a uma língua).
pub const ENVIRONMENT: &str = "@environment";
pub const NO_SOURCE: &str = "@none";

const RECAP_WINDOW_MS: i64 = 15_000;
/// Janela para "defensivo usado logo antes de morrer".
const RECENT_DEFENSIVE_MS: i64 = 10_000;
const MAX_RECAP_ENTRIES: usize = 150;
const FEIGN_DEATH: u32 = 5384;
/// Bloodlust e afins (inclui os tambores pelo debuff que eles deixam) e Power Infusion: os buffs de
/// fora que o SimC reproduz no mesmo momento (docs/simulation.md).
const BLOODLUST: &[u32] = &[2825, 32182, 80353, 264667, 390386, 466904, 444257];
/// Sated, Exhaustion, Temporal Displacement, Fatigued, Exhaustion (Evoker): entram junto com o lust
const SATED: &[u32] = &[57724, 57723, 80354, 264689, 390435];
const POWER_INFUSION: u32 = 10060;
/// Reincarnation do xamã: ele volta sozinho, sem SPELL_RESURRECT no log (só este cast, já morto).
const REINCARNATION: u32 = 21169;
/// Spirit of Redemption da priest: o golpe que a mataria vira forma de espírito. A morte é aqui; o
/// UNIT_DIED só sai quando o espírito acaba e, com Restitution, nem sai (ela volta viva).
const SPIRIT_OF_REDEMPTION: u32 = 27827;
/// Restitution: o talento que traz a priest de volta no fim do Spirit of Redemption.
const RESTITUTION: u32 = 211319;
/// UNIT_DIED até esse tempo depois do fim do espírito é a mesma morte (sem Restitution).
const REDEMPTION_GRACE_MS: i64 = 1_500;
/// Falhas do raid que podem fazer o grupo desistir (gatilho da call de wipe): as coletivas.
const WIPE_CALL_FAILURE_KINDS: [&str; 6] = ["interrupt", "soak", "tank_soak", "enrage", "failure_event", "hp_balance"];
/// Abaixo disso de vida o player "precisa de cura": o tempo parado do healer só conta com alguém assim.
const INJURED_PCT: f32 = 80.0;
/// Note de CDs de cura: abaixo disso de vida o player conta na "raide baixa" (docs/heal-cd-note.md).
const LOW_PCT: f32 = 50.0;
/// `enemy_hits` só guarda o dano de uma spell num segundo a partir disso da vida máxima da raide.
const ENEMY_HIT_FLOOR: f64 = 0.01;
/// Histórico de HP guardado por player (para slow death).
const HP_HISTORY_MS: i64 = 60_000;
/// Posição de player mais velha que isso não entra na foto (ele pode ter andado).
const SNAPSHOT_PLAYER_MS: i64 = 5_000;
/// Inimigos grandes mudam pouco de lugar (e nem sempre apanham a todo momento).
const SNAPSHOT_ENEMY_MS: i64 = 15_000;
/// Janela de dano/cura para classificar a morte.
const DEATH_STATS_MS: i64 = 10_000;
/// Uma mecânica "causou" a morte se deu o golpe final ou este % do dano recebido no recap.
const CAUSE_MIN_PCT: f32 = 35.0;
const NIL_GUID: &str = "0000000000000000";

// Flags de unidade (COMBATLOG_OBJECT_*)
const AFFILIATION_GROUP: u32 = 0x1 | 0x2 | 0x4;
/// "meu": a unidade é quem gravou o log
const AFFILIATION_MINE: u32 = 0x1;
/// Tamanho de cada janela da linha do tempo de dano/cura por player.
pub const TIMELINE_MS: i64 = 5_000;
/// Velocidade de corrida sem bônus (jardas/s): o tempo andando entre duas posições é a distância ÷ ela.
const RUN_YD_PER_S: f32 = 7.0;
/// Menos que isso entre duas posições é o player parado (o log arredonda e o boneco balança).
const MOVE_MIN_YD: f32 = 0.3;
/// Posições mais afastadas no tempo que isso não dizem quando ele andou: ficam de fora.
const MOVE_MAX_GAP_MS: i64 = 3_000;
const REACTION_HOSTILE_OR_NEUTRAL: u32 = 0x40 | 0x20;
/// Flags de unidade: de fora do grupo, controlada pelo jogo, tipo NPC.
const AFFILIATION_OUTSIDER: u32 = 0x0000_0008;
const CONTROL_NPC: u32 = 0x0000_0200;
const TYPE_NPC: u32 = 0x0000_0800;
const TYPE_PLAYER: u32 = 0x400;
/// Marca no chão: o mesmo player tomando a mesma mecânica no mesmo lugar há menos disso é a
/// mesma poça (ticks), não outra.
const GROUND_REPEAT_MS: i64 = 1_500;
/// Debuff aplicado marca o chão na última posição do player, se ela tiver até isto (ms).
const GROUND_POS_MAX_AGE_MS: i64 = 1_000;
/// Duas linhas do mesmo acerto que pega um fragmento (dano e absorvido) chegam juntas: até isto (ms) é o mesmo.
const PICKUP_SAME_MS: i64 = 50;
/// Escudo num inimigo: um ponto do absorvido a cada isto (ms).
const SHIELD_STEP_MS: i64 = 250;
const GROUND_REPEAT_YD: f32 = 2.0;
/// Replay: spell que o boss repete mais que uma vez a cada isto (em média) é ruído (pulso,
/// energia), não um cast para mostrar.
const CAST_SPAM_MS: i64 = 3_000;
/// Marcas um pouco antes da janela do replay ainda podem estar no chão quando ele começa.
const GROUND_BEFORE_MS: i64 = 10_000;
/// Tamanhos conhecidos do bloco advanced: 19 no 12.x, 17 em versões anteriores.
const ADVANCED_LENS: [usize; 5] = [19, 17, 20, 21, 18];

fn hex(s: &str) -> u32 {
    // `0x` e até 8 dígitos (toda linha normal), sem montar o buscador de texto do `trim_start_matches`
    if let Some(digits) = s.as_bytes().strip_prefix(b"0x").filter(|d| (1..=8).contains(&d.len())) {
        if let Some(v) = digits.iter().try_fold(0u32, |v, &b| Some(v << 4 | char::from(b).to_digit(16)?)) {
            return v;
        }
    }
    u32::from_str_radix(s.trim_start_matches("0x"), 16).unwrap_or(0)
}
fn num(s: Option<&&str>) -> i64 {
    let Some(v) = s else { return 0 };
    let b = v.as_bytes();
    // até 15 dígitos o f64 é exato: mesmo valor sem passar por ele
    if (1..=15).contains(&b.len()) && b.iter().all(u8::is_ascii_digit) {
        return b.iter().fold(0, |n, &d| n * 10 + i64::from(d - b'0'));
    }
    v.parse::<f64>().map(|v| v as i64).unwrap_or(0)
}
fn is_guid_like(s: &str) -> bool {
    s == NIL_GUID || (s.len() > 8 && s.contains('-'))
}
pub(crate) fn npc_id(guid: &str) -> Option<u32> {
    // Creature-0-3767-2769-12345-257361-0000ABCDEF -> penúltimo segmento
    if !matches!(guid.as_bytes().first(), Some(b'C' | b'V')) || !(guid.starts_with("Creature-") || guid.starts_with("Vehicle-")) {
        return None;
    }
    let b = guid.as_bytes();
    let end = b.iter().rposition(|&c| c == b'-')?;
    let start = b[..end].iter().rposition(|&c| c == b'-').map_or(0, |i| i + 1);
    guid[start..end].parse().ok()
}

/// Os campos de uma linha para o `feed`. Dos eventos que ele não usa (SPELL_AURA_REFRESH, *_SUPPORT,
/// SPELL_CAST_FAILED...) só vêm os 9 primeiros: ele olha no máximo quem fez, em quem, e se há 9.
/// Evento novo no `match` do `feed` entra aqui também.
pub(crate) fn feed_fields<'a>(rest: &'a str, f: &mut Vec<&'a str>) {
    let event = rest.as_bytes().iter().take(32).position(|&b| b == b',').map_or(rest, |i| &rest[..i]);
    let unused = (event.starts_with("SPELL_") || event.starts_with("SWING_") || event.starts_with("RANGE_"))
        && !matches!(
            event,
            "SPELL_DAMAGE" | "SPELL_PERIODIC_DAMAGE" | "RANGE_DAMAGE" | "SPELL_BUILDING_DAMAGE" | "SWING_DAMAGE" | "SWING_DAMAGE_LANDED"
                | "SPELL_MISSED" | "SPELL_PERIODIC_MISSED" | "RANGE_MISSED" | "SWING_MISSED"
                | "SPELL_HEAL" | "SPELL_PERIODIC_HEAL" | "SPELL_ABSORBED" | "SPELL_ENERGIZE"
                | "SPELL_CAST_SUCCESS" | "SPELL_CAST_START" | "SPELL_EMPOWER_START"
                | "SPELL_AURA_APPLIED" | "SPELL_AURA_REMOVED" | "SPELL_AURA_APPLIED_DOSE" | "SPELL_AURA_REMOVED_DOSE"
                | "SPELL_INTERRUPT" | "SPELL_DISPEL" | "SPELL_RESURRECT" | "SPELL_SUMMON"
        );
    if unused {
        crate::tokenizer::split_first(rest, f, 9);
    } else {
        crate::tokenizer::split_fields(rest, f);
    }
}

/// Bloco do advanced combat logging.
pub(crate) struct Advanced<'a> {
    pub(crate) info_guid: &'a str,
    owner_guid: &'a str,
    hp: i64,
    pub(crate) max_hp: i64,
    /// posição no mundo (jardas)
    pub(crate) x: f32,
    pub(crate) y: f32,
    /// direção para onde a unidade olha (radianos)
    pub(crate) facing: Option<f32>,
    /// recurso principal da unidade: (tipo, atual, máximo); 0 = mana
    power: Option<(u32, i64, i64)>,
    /// quantidade de campos do bloco (varia entre patches)
    pub(crate) len: usize,
}

fn decimal(s: &str) -> Option<f32> {
    // `-1234.56`: até 2^24 o numerador e a potência de dez são exatos em f32, e uma divisão só arredonda
    // como o parse; o resto (expoente, sinal de mais, número longo) fica com ele
    let (minus, digits) = match s.as_bytes() {
        [b'-', d @ ..] => (true, d),
        d => (false, d),
    };
    if (3..=9).contains(&digits.len()) {
        let (mut n, mut dot, mut plain) = (0u32, usize::MAX, true);
        for (i, &b) in digits.iter().enumerate() {
            match b {
                b'0'..=b'9' => n = n * 10 + u32::from(b - b'0'),
                b'.' if dot == usize::MAX => dot = i,
                _ => plain = false,
            }
        }
        if plain && dot != usize::MAX && n < 1 << 24 {
            let v = n as f32 / [1.0f32, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8][digits.len() - 1 - dot];
            return Some(if minus { -v } else { v });
        }
    }
    if s.contains('.') { s.parse().ok() } else { None }
}

/// O bloco começa com guid,owner,hp,maxHp e termina com posX,posY,uiMapID,facing,level.
/// Os campos do meio mudam entre patches, então o tamanho é descoberto pelo formato do final.
pub(crate) fn advanced_at<'a>(f: &[&'a str], at: usize) -> Option<Advanced<'a>> {
    if f.len() < at + 17 || !is_guid_like(f[at]) {
        return None;
    }
    let hp = f[at + 2].parse::<i64>().ok()?;
    let max_hp = f[at + 3].parse::<i64>().ok()?;
    let (len, x, y, facing) = ADVANCED_LENS.into_iter().find_map(|len| {
        let end = f.get(at + len - 5..at + len)?;
        let (x, y) = (decimal(end[0])?, decimal(end[1])?);
        end[2].parse::<i64>().ok()?;
        let facing = decimal(end[3]);
        if facing.is_none() && end[3] != "nil" {
            return None;
        }
        end[4].parse::<i64>().ok()?;
        Some((len, x, y, facing.filter(|angle| angle.is_finite())))
    })?;
    // powerType, currentPower, maxPower, powerCost vêm logo antes da posição (no 12.x há dois campos a mais no meio)
    let power = (|| Some((f[at + len - 9].parse().ok()?, f[at + len - 8].parse().ok()?, f[at + len - 7].parse().ok()?)))();
    Some(Advanced { info_guid: f[at], owner_guid: f[at + 1], hp, max_hp, x, y, facing, power, len })
}

#[derive(Clone, Default)]
struct PlayerAcc {
    name: String,
    spec_id: Option<u32>,
    damage_done: i64,
    healing_done: i64,
    damage_taken: i64,
    deaths: u32,
    health_potions: Vec<i64>,
    healthstones: Vec<i64>,
    /// defensivos pessoais castados pelo player
    defensive_casts: Vec<SpellUse>,
    /// defensivos externos recebidos (aura aplicada no player)
    externals_received: Vec<SpellUse>,
    /// Bloodlust (id do próprio lust; o Sated vira "Bloodlust" se o lust não veio) e Power Infusion
    buffs_received: Vec<SpellUse>,
    taken: HashMap<(u32, String), (String, i64, u32)>,
    recap: VecDeque<RecapEntry>,
    last_hp_pct: Option<f32>,
    feigning: bool,
    /// em Spirit of Redemption (já contou como morte; os casts do espírito não são "voltou")
    redeemed: bool,
    /// fim do último Spirit of Redemption, até ela castar de novo (Restitution) ou o UNIT_DIED chegar
    redeemed_end: Option<i64>,
    max_hp: Option<i64>,
    /// (ms do pull, HP%) dos últimos 60s
    hp_hist: VecDeque<(i64, f32)>,
    /// debuffs ativos: spell id -> estado
    debuffs: HashMap<u32, ActiveDebuff>,
    interrupt_log: Vec<InterruptUse>,
    interrupt_attempts: u32,
    /// última posição vista: (x, y, ms do pull)
    pos: Option<(f32, f32, i64)>,
    /// casts do próprio player (sem pets): spell -> (nome, tempos)
    casts: HashMap<u32, (String, Vec<i64>)>,
    /// dano/cura por habilidade: (spell, veio de pet) -> (nome, total)
    damage_by_spell: HashMap<(u32, bool), SpellAcc>,
    healing_by_spell: HashMap<(u32, bool), SpellAcc>,
    /// morto desde (até voltar a castar: battle rez) e tempo morto acumulado
    dead_since: Option<i64>,
    dead_ms: i64,
    setup: Option<Setup>,
    /// leitura da rotação, para specs com rotação base escrita
    rotation: Option<RotationTracker>,
    /// janelas de burst, para specs que marcam os cooldowns
    bursts: Option<BurstTracker>,
    /// dano e cura por janela de TIMELINE_MS (pets somados)
    damage_timeline: Vec<i64>,
    /// dano em cada inimigo (pelo nome: adds iguais somam juntos), por segundo, pets somados.
    /// Base da métrica "dano em X entre A e B" (o usuário escolhe alvo e janela na tela).
    damage_by_target: HashMap<String, Vec<i64>>,
    healing_timeline: Vec<i64>,
    /// overheal por habilidade (pets somados ao dono)
    overheal_by_spell: HashMap<u32, (String, i64)>,
    /// note de CDs de cura: estado a cada segundo (0 = sem vida conhecida ou morto, 1 = vivo, 2 = vivo
    /// abaixo de LOW_PCT) e a vida máxima em milhares, até o corte
    sec_state: Vec<u8>,
    sec_max_k: Vec<u32>,
    /// dano inevitável tomado por (segundo, spell inimiga)
    unavoidable: HashMap<(u32, u32), i64>,
    /// cura e overheal dos CDs de cura por (segundo, cast do CD)
    cd_heals: HashMap<(u32, u32), (i64, i64)>,
    /// mana % no último cast de cada janela de TIMELINE_MS (-1 = sem cast na janela)
    mana_timeline: Vec<i16>,
    /// ms andando por janela de TIMELINE_MS (distância entre posições ÷ velocidade de corrida)
    move_timeline: Vec<i64>,
}

fn add_at(v: &mut Vec<i64>, rel: i64, amount: i64) {
    let i = (rel.max(0) / TIMELINE_MS) as usize;
    if v.len() <= i {
        v.resize(i + 1, 0);
    }
    v[i] += amount;
}

#[derive(Clone)]
struct ActiveDebuff {
    name: String,
    stacks: u32,
    source: String,
    applied_t: i64,
}

#[derive(Clone)]
struct UnitHp {
    name: String,
    hp: i64,
    max_hp: i64,
    pos: Option<(f32, f32, i64)>,
}

#[derive(Clone, Default)]
struct EnemySpellAcc {
    name: String,
    sources: HashSet<String>,
    casts: u32,
    cast_times: Vec<i64>,
    hits: u32,
    damage: i64,
    interrupted: u32,
}

/// Dano/cura por habilidade, maiores primeiro.
/// Linha do tempo cortada no tempo analisado (o resto é depois do corte).
fn timeline(v: &[i64], analyzed_ms: i64) -> Vec<i64> {
    let n = ((analyzed_ms + TIMELINE_MS - 1) / TIMELINE_MS).max(0) as usize;
    // sem nada (healer no dano, dps na cura): vazio, para não pesar o relatório
    if v.iter().all(|&x| x == 0) {
        return Vec::new();
    }
    let mut out: Vec<i64> = v.iter().copied().take(n).collect();
    out.resize(n, 0);
    out
}

/// Dano por alvo até o corte: um por inimigo com dano, o mais batido primeiro; segundos em ordem,
/// sem os zeros do fim.
fn by_target(m: &HashMap<String, Vec<i64>>, analyzed_ms: i64) -> Vec<TargetDamage> {
    let n = ((analyzed_ms + 999) / 1000).max(0) as usize;
    let mut v: Vec<TargetDamage> = m
        .iter()
        .filter_map(|(target, secs)| {
            let mut per_sec: Vec<i64> = secs.iter().copied().take(n).collect();
            while per_sec.last() == Some(&0) {
                per_sec.pop();
            }
            (!per_sec.is_empty()).then(|| TargetDamage { target: target.clone(), per_sec })
        })
        .collect();
    v.sort_by(|a, b| b.per_sec.iter().sum::<i64>().cmp(&a.per_sec.iter().sum::<i64>()).then(a.target.cmp(&b.target)));
    v
}

/// Total de uma habilidade; golpes e críticos só no dano.
#[derive(Clone, Default)]
struct SpellAcc {
    name: String,
    amount: i64,
    hits: u32,
    crits: u32,
    crit_amount: i64,
}

fn spell_acc<'a>(m: &'a mut HashMap<(u32, bool), SpellAcc>, key: (u32, bool), name: &str) -> &'a mut SpellAcc {
    m.entry(key).or_insert_with(|| SpellAcc { name: name.to_string(), ..Default::default() })
}

fn by_spell(m: &HashMap<(u32, bool), SpellAcc>) -> Vec<SpellAmount> {
    let mut v: Vec<SpellAmount> = m
        .iter()
        .filter(|(_, x)| x.amount > 0)
        .map(|((id, pet), x)| SpellAmount { spell_id: *id, name: x.name.clone(), amount: x.amount, pet: *pet, hits: x.hits, crits: x.crits, crit_amount: x.crit_amount })
        .collect();
    v.sort_by(|a, b| b.amount.cmp(&a.amount).then(a.spell_id.cmp(&b.spell_id)).then(a.pet.cmp(&b.pet)));
    v
}

/// Note de CDs de cura: a raide sem tanks segundo a segundo (vivos, abaixo de LOW_PCT, vida máxima e
/// dano inevitável) e o dano inevitável por spell inimiga, só com o que passa de ENEMY_HIT_FLOOR.
fn raid_series(players: &GuidMap<PlayerAcc>, n: usize, data: &GameData) -> (Option<RaidSeries>, Vec<(u32, u32, i64)>) {
    let raid: Vec<&PlayerAcc> = players
        .values()
        .filter(|p| p.spec_id.and_then(|s| data.specs.get(&s)).is_none_or(|s| s.role != "tank"))
        .collect();
    let sampled = raid.iter().filter(|p| !p.sec_state.is_empty()).count();
    if sampled == 0 {
        return (None, Vec::new());
    }
    let mut s = RaidSeries { alive: vec![0; n], low: Some(vec![0; n]), max_hp_k: vec![0; n], unavoidable_k: vec![0; n] };
    let mut hits: HashMap<(u32, u32), i64> = HashMap::default();
    for p in &raid {
        for (i, &st) in p.sec_state.iter().enumerate().take(n) {
            if st > 0 {
                s.alive[i] += 1;
                s.max_hp_k[i] += p.sec_max_k[i];
            }
            if st == 2 {
                if let Some(low) = s.low.as_mut() {
                    low[i] += 1;
                }
            }
        }
        for (&(sec, spell), &amount) in &p.unavoidable {
            if (sec as usize) < n {
                *hits.entry((sec, spell)).or_default() += amount;
            }
        }
    }
    let mut per_sec = vec![0i64; n];
    for (&(sec, _), &amount) in &hits {
        per_sec[sec as usize] += amount;
    }
    for (i, v) in per_sec.iter().enumerate() {
        s.unavoidable_k[i] = (v / 1000).clamp(0, u32::MAX as i64) as u32;
    }
    // menos da metade com vida no log: "abaixo de 50%" não vale
    if sampled * 2 < raid.len() {
        s.low = None;
    }
    let mut enemy: Vec<(u32, u32, i64)> = hits
        .into_iter()
        .filter(|&((sec, _), amount)| {
            let max = s.max_hp_k[sec as usize] as f64 * 1000.0;
            max > 0.0 && amount as f64 >= max * ENEMY_HIT_FLOOR
        })
        .map(|((sec, spell), amount)| (sec, spell, amount))
        .collect();
    enemy.sort_unstable();
    (Some(s), enemy)
}

fn overheal_list(m: &HashMap<u32, (String, i64)>) -> Vec<SpellAmount> {
    let mut v: Vec<SpellAmount> = m.iter().map(|(id, (name, amount))| SpellAmount { spell_id: *id, name: name.clone(), amount: *amount, pet: false, hits: 0, crits: 0, crit_amount: 0 }).collect();
    v.sort_by(|a, b| b.amount.cmp(&a.amount).then(a.spell_id.cmp(&b.spell_id)));
    v
}

/// Mana % por janela até o tempo analisado; janela sem cast repete a anterior (começa cheia).
fn mana_list(v: &[i16], analyzed_ms: i64) -> Vec<u8> {
    if v.iter().all(|&x| x < 0) {
        return Vec::new();
    }
    let n = ((analyzed_ms + TIMELINE_MS - 1) / TIMELINE_MS).max(0) as usize;
    let mut last = 100u8;
    (0..n).map(|i| {
        if let Some(&x) = v.get(i).filter(|&&x| x >= 0) {
            last = x as u8;
        }
        last
    }).collect()
}

/// Spec com rotação base escrita: passa a acompanhar os casts e buffs do player.
fn start_rotation(p: &mut PlayerAcc) {
    if p.rotation.is_none() {
        if let Some(spec) = p.spec_id.and_then(|s| RotationBook::embedded().get(s)) {
            p.rotation = Some(RotationTracker::new(spec));
            p.bursts = BurstTracker::new(spec);
        }
    }
}

/// Morte ainda sem a checagem de defensivos disponíveis (feita depois, com dados do log inteiro).
#[derive(Clone)]
pub(crate) struct PendingDeath {
    pub death: Death,
    pub casts_before: Vec<(u32, i64)>,
}

#[derive(Clone)]
pub(crate) struct PullBuilder {
    /// quem gravou o log (flag "meu" nos eventos do próprio player)
    owner: Option<String>,
    encounter_id: u32,
    encounter_name: String,
    difficulty_id: u32,
    group_size: u32,
    start_ms: i64,
    start_local: String,
    tz_offset_hours: f64,
    last_ms: i64,
    players: GuidMap<PlayerAcc>,
    pet_owner: GuidMap<String>,
    enemies: GuidMap<UnitHp>,
    enemy_spells: HashMap<u32, EnemySpellAcc>,
    deaths: Vec<PendingDeath>,
    rules: Option<RuleTracker>,
    /// "ignorar eventos após N mortes" (0 = sem corte)
    death_cutoff: u32,
    /// momento da N-ésima morte; a partir daqui as estatísticas param de contar
    cutoff_t: Option<i64>,
    /// HP dos inimigos no corte
    hp_at_cutoff: HashMap<String, f32>,
    /// vida da fase no corte (bosses da fase em que o corte caiu)
    phase_hp_at_cutoff: Option<f32>,
    /// vida do alvo da vez (por mil, -1 = sem leitura) a cada janela de TIMELINE_MS, e quando foi lida
    boss_hp_line: Vec<i16>,
    boss_hp_at: Option<i64>,
    /// corte num instante dado (call de wipe achada numa primeira leitura do pull)
    cut_at: Option<i64>,
    /// último cast de cada player (sempre, mesmo depois do corte): quanto tempo estava parado ao morrer
    last_cast: HashMap<String, i64>,
    /// (t, guid) de cada ressurreição (battle rez, Reincarnation)
    rezzes: Vec<(i64, String)>,
    /// segundos do pull em que alguém da raid acertou um inimigo
    raid_active: Vec<bool>,
    /// players vivos abaixo de INJURED_PCT agora, e os segundos do pull com alguém assim
    injured: GuidSet,
    injured_secs: Vec<bool>,
    /// note de CDs de cura: até qual segundo o estado de cada player já foi guardado, e os CDs de
    /// cura (spell de cura → cast do CD)
    secs_done: usize,
    heal_cds: HashMap<u32, u32>,
    /// posições de players e bosses ao longo do pull (para os replays)
    trails: Trails,
    /// acertos de mecânicas "de chão": onde a vítima estava (t, x, y, tipo)
    ground_kinds: Vec<GroundKind>,
    ground_marks: Vec<(i64, f32, f32, usize)>,
    /// marcas de chão do grupo (world markers)
    markers: Vec<WorldMarker>,
    /// acertos de soak (regra com `soak`): (t, x, y, mecânica, player)
    spot_hits: Vec<(i64, f32, f32, usize, String)>,
    blast_events: Vec<(i64, u32, String)>,
    /// última marca de cada (player, tipo), para não repetir os ticks de quem ficou parado na poça
    ground_last: HashMap<(String, usize), (i64, f32, f32)>,
    /// casts dos inimigos (para o replay) e o cast com tempo ainda aberto de cada inimigo
    boss_casts: Vec<BossCast>,
    /// alvo de cada inimigo: o último player que ele acertou corpo a corpo (ou com um spell de alvo da regra)
    boss_target: HashMap<String, String>,
    open_casts: HashMap<String, usize>,
    /// efeitos que aumentam o tempo de cast em cada inimigo (Curse of Tongues...)
    cast_slows: HashMap<String, HashSet<u32>>,
    /// replay completo: vida, debuffs e eventos de cada player (só ao reler um pull sozinho)
    fight: Option<FightCapture>,
    /// replay completo, fragmentos para pegar (regra com `pickup`): desde quando cada (player, tipo)
    /// tem a aura, e cada fragmento pego (tipo, player, desde, quando, x, y em décimos de jarda)
    pickup_since: HashMap<(String, usize), i64>,
    pickups: Vec<(u8, String, i64, i64, i32, i32)>,
    /// replay completo: auras nos inimigos que o mapa mostra (regra com `unit_aura`) e a aberta de cada
    /// (inimigo, aura)
    unit_auras: Vec<UnitAuraView>,
    unit_aura_open: HashMap<(String, u32), usize>,
    /// ondas (regra com `waves`): quem está marcado e desde quando, e as que já saíram
    wave_marks: HashMap<(String, u32), i64>,
    waves: Vec<WaveView>,
    /// unidades acompanhadas pelas linhas (`units` com `from_first_line` / `count`): npc, primeira linha, morte
    seen: HashMap<String, (u32, i64, Option<i64>)>,
    seen_npcs: HashSet<u32>,
    /// unidades que saem na última linha que as cita (`until_last_line` / `cleared_by_aura`): a última
    /// linha de cada uma (sem contar SPELL_AURA_REMOVED: os debuffs dos players caem depois que ela some)
    last_line: HashMap<String, i64>,
    last_line_npcs: HashSet<u32>,
    /// auras que tiram unidades do mapa (`cleared_by_aura`) e onde estava cada player que ganhou uma:
    /// (t, aura, x, y)
    clear_auras: HashSet<u32>,
    aura_gains: Vec<(i64, u32, f32, f32)>,
}

/// Resultado de um pull antes do pós-processamento global.
pub(crate) struct FinishedPull {
    pub pull: Pull,
    pub pending_deaths: Vec<PendingDeath>,
    /// defensivos usados por player neste pull (guid -> spell ids)
    pub defensives_by_player: HashMap<String, HashSet<u32>>,
    pub healthstone_users: HashSet<String>,
}

impl PullBuilder {
    pub fn start(f: &[&str], t: i64, start_local: &str, tz: f64, book: &RuleBook, death_cutoff: u32) -> Self {
        let encounter_id = f.get(1).and_then(|v| v.parse().ok()).unwrap_or(0);
        let encounter_name = f.get(2).unwrap_or(&"?").to_string();
        let difficulty_id = f.get(3).and_then(|v| v.parse().ok()).unwrap_or(0);
        // erros de regra já foram reportados na carga do RuleBook
        let sets = book.for_encounter(encounter_id, &encounter_name);
        let rules = if sets.is_empty() { None } else { RuleTracker::new(&sets, difficulty_id, t).ok().map(|r| r.started_at(t)) };
        let seen_npcs = rules.as_ref().map(|r| r.seen_units().iter().map(|u| u.npc).collect()).unwrap_or_default();
        let clears = rules.as_ref().map(|r| r.unit_clears().to_vec()).unwrap_or_default();
        let last_line_npcs = clears.iter().filter(|c| c.until_last_line || c.by_aura.is_some()).map(|c| c.npc).collect();
        let clear_auras = clears.iter().filter_map(|c| c.by_aura.map(|a| a.aura)).collect();
        PullBuilder {
            owner: None,
            encounter_id,
            encounter_name,
            difficulty_id,
            rules,
            group_size: f.get(4).and_then(|v| v.parse().ok()).unwrap_or(0),
            start_ms: t,
            start_local: start_local.to_string(),
            tz_offset_hours: tz,
            last_ms: t,
            players: GuidMap::default(),
            pet_owner: GuidMap::default(),
            enemies: GuidMap::default(),
            enemy_spells: HashMap::default(),
            deaths: Vec::new(),
            death_cutoff,
            cutoff_t: None,
            hp_at_cutoff: HashMap::default(),
            phase_hp_at_cutoff: None,
            boss_hp_line: Vec::new(),
            boss_hp_at: None,
            cut_at: None,
            last_cast: HashMap::default(),
            rezzes: Vec::new(),
            raid_active: Vec::new(),
            injured: GuidSet::default(),
            injured_secs: Vec::new(),
            secs_done: 0,
            heal_cds: HashMap::default(),
            trails: Trails::default(),
            ground_kinds: Vec::new(),
            ground_marks: Vec::new(),
            spot_hits: Vec::new(),
            blast_events: Vec::new(),
            markers: Vec::new(),
            ground_last: HashMap::default(),
            boss_casts: Vec::new(),
            boss_target: HashMap::default(),
            open_casts: HashMap::default(),
            pickup_since: HashMap::default(),
            pickups: Vec::new(),
            unit_auras: Vec::new(),
            unit_aura_open: HashMap::default(),
            wave_marks: HashMap::default(),
            waves: Vec::new(),
            seen: HashMap::default(),
            seen_npcs,
            last_line: HashMap::default(),
            last_line_npcs,
            clear_auras,
            aura_gains: Vec::new(),
            cast_slows: HashMap::default(),
            fight: None,
        }
    }

    /// Replay completo: guarda a vida, os debuffs e os eventos de cada player, e as posições do
    /// pull inteiro (não só das janelas das mortes e falhas).
    pub fn capture_fight(mut self, data: &GameData) -> Self {
        let zones = data.defensives.values().filter_map(|d| Some((d.id, d.zone.clone()?))).collect();
        self.fight = Some(FightCapture::new(data.defensives.keys().copied().collect()).with_zones(zones).with_utility(data.cc.clone(), data.gateway));
        self
    }

    /// Dono de um pet conhecido de antemão (o Warcraft Logs já diz de quem é cada pet).
    pub(crate) fn set_pet_owner(&mut self, pet: &str, owner: &str) {
        self.pet_owner.insert(pet.to_string(), owner.to_string());
    }

    /// Spec e setup vindos de fora do log (evento combatantinfo do Warcraft Logs).
    pub(crate) fn set_combatant(&mut self, guid: &str, spec: Option<u32>, setup: Setup) {
        let p = self.players.entry(guid.to_string()).or_default();
        if spec.is_some() {
            p.spec_id = spec;
        }
        p.setup = Some(setup);
        start_rotation(p);
    }

    /// Ainda antes do corte: estatísticas contam.
    /// O pull bateu o corte de mortes (as estatísticas pararam numa morte).
    pub fn cut_by_deaths(&self) -> bool {
        self.cutoff_t.is_some()
    }

    /// Sem corte de mortes: ele teria valido com `cutoff`? (antes do corte toda morte conta)
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn reached(&self, cutoff: u32) -> bool {
        cutoff > 0 && self.deaths.len() >= cutoff as usize
    }

    fn counting(&self) -> bool {
        self.cutoff_t.is_none()
    }

    pub(crate) fn rel(&self, t: i64) -> i64 {
        t - self.start_ms
    }

    /// Já morreu alguém e as estatísticas ainda contam: uma releitura pode partir daqui.
    pub(crate) fn worth_saving(&self) -> bool {
        !self.deaths.is_empty() && self.cutoff_t.is_none()
    }

    /// O builder como a releitura o teria neste ponto: sem corte de mortes, cortando em `cut_at`.
    pub(crate) fn for_reread(mut self, cut_at: Option<i64>) -> Self {
        self.death_cutoff = 0;
        self.cut_at = cut_at;
        self
    }

    fn is_group_player(guid: &str, flags: u32) -> bool {
        guid.starts_with("Player-") && flags & AFFILIATION_GROUP != 0
    }

    fn is_enemy(guid: &str, flags: u32) -> bool {
        !guid.starts_with("Player-") && flags & TYPE_PLAYER == 0 && flags & REACTION_HOSTILE_OR_NEUTRAL != 0
    }

    /// Inimigo, ou NPC de fora do grupo controlado pelo jogo mesmo marcado como amigável (o add do Coiled
    /// Altar nasce assim e já castando; os pets dos players têm outras flags e ficam de fora).
    fn is_enemy_caster(guid: &str, flags: u32) -> bool {
        Self::is_enemy(guid, flags) || (!guid.starts_with("Player-") && flags & AFFILIATION_OUTSIDER != 0 && flags & CONTROL_NPC != 0 && flags & TYPE_NPC != 0)
    }

    fn player(&mut self, guid: &str, name: &str) -> &mut PlayerAcc {
        if !self.players.contains_key(guid) {
            self.players.insert(guid.to_string(), PlayerAcc::default());
        }
        let p = self.players.get_mut(guid).expect("player inserted above");
        if p.name.is_empty() && !name.is_empty() && name != "nil" {
            p.name = name.to_string();
        }
        p
    }

    /// `owner_of` sem copiar o guid quando a unidade já é o player.
    fn owner_ref<'g>(&self, guid: &'g str, flags: u32) -> Option<std::borrow::Cow<'g, str>> {
        if Self::is_group_player(guid, flags) {
            return Some(std::borrow::Cow::Borrowed(guid));
        }
        self.owner_of(guid, flags).map(std::borrow::Cow::Owned)
    }

    /// Dono (player) de uma unidade: o próprio player, ou o dono do pet/guardião.
    fn owner_of(&self, guid: &str, flags: u32) -> Option<String> {
        if Self::is_group_player(guid, flags) {
            return Some(guid.to_string());
        }
        if flags & AFFILIATION_GROUP != 0 {
            return self.pet_owner.get(guid).cloned();
        }
        None
    }

    /// Segundos desde o último evento até `t`: alguém da raid estava ferido?
    fn mark_injured(&mut self, t: i64) {
        let (from, to) = ((self.rel(self.last_ms).max(0) / 1000) as usize, (self.rel(t).max(0) / 1000) as usize);
        if to >= self.injured_secs.len() {
            self.injured_secs.resize(to + 1, false);
        }
        if !self.injured.is_empty() {
            self.injured_secs[from..=to.max(from)].iter_mut().for_each(|s| *s = true);
        }
        if self.counting() {
            self.snapshot_secs(to);
        }
    }

    /// Guarda o estado de cada player nos segundos que já acabaram (até `to`, exclusive): vivo, abaixo
    /// de LOW_PCT e a vida máxima. É a mesma vida do `injured` (a última que o log mostrou).
    fn snapshot_secs(&mut self, to: usize) {
        if to <= self.secs_done {
            return;
        }
        for p in self.players.values_mut() {
            let Some(max) = p.max_hp else { continue };
            let state = if p.dead_since.is_some() {
                0
            } else if p.last_hp_pct.is_some_and(|v| v < LOW_PCT) {
                2
            } else {
                1
            };
            p.sec_state.resize(to, 0);
            p.sec_max_k.resize(to, 0);
            p.sec_state[self.secs_done..to].fill(state);
            p.sec_max_k[self.secs_done..to].fill((max / 1000).clamp(0, u32::MAX as i64) as u32);
        }
        self.secs_done = to;
    }

    /// Dano inevitável num player (o que a regra do boss não trata como falha, o mesmo critério das
    /// Mortes), por segundo e spell.
    fn add_unavoidable(&mut self, dst: &str, spell_id: u32, amount: i64, rel: i64) {
        if amount <= 0 || self.rules.as_ref().is_some_and(|r| r.failure_mechanic(spell_id, amount).is_some()) {
            return;
        }
        if let Some(p) = self.players.get_mut(dst) {
            *p.unavoidable.entry(((rel.max(0) / 1000) as u32, spell_id)).or_default() += amount;
        }
    }

    fn track_advanced(&mut self, adv: &Advanced, f: &[&str]) {
        if adv.max_hp <= 0 {
            return;
        }
        let pct = (adv.hp as f32 / adv.max_hp as f32 * 100.0).clamp(0.0, 100.0);
        if adv.owner_guid != NIL_GUID
            && adv.owner_guid.starts_with("Player-")
            && self.pet_owner.get(adv.info_guid).is_none_or(|o| o != adv.owner_guid)
        {
            self.pet_owner.insert(adv.info_guid.to_string(), adv.owner_guid.to_string());
        }
        let rel = self.last_ms - self.start_ms;
        if let Some(p) = self.players.get_mut(adv.info_guid) {
            if let Some((x, y, t)) = p.pos {
                let (dt, d) = (rel - t, (adv.x - x).hypot(adv.y - y));
                if dt > 0 && dt <= MOVE_MAX_GAP_MS && d >= MOVE_MIN_YD {
                    // blink e afins: no máximo o tempo entre as duas posições
                    add_at(&mut p.move_timeline, rel, ((d / RUN_YD_PER_S * 1000.0) as i64).min(dt));
                }
            }
            p.pos = Some((adv.x, adv.y, rel));
            self.trails.on_pos(adv.info_guid, &p.name, false, adv.max_hp, adv.x, adv.y, rel);
            if self.cutoff_t.is_none() {
                if let Some(r) = self.rules.as_mut().filter(|r| r.wants_positions()) {
                    r.on_player_pos(adv.info_guid, adv.x, adv.y, adv.facing.unwrap_or(f32::NAN), rel);
                }
            }
            p.last_hp_pct = Some(pct);
            p.max_hp = Some(adv.max_hp);
            if let Some(fc) = self.fight.as_mut() {
                fc.hp(adv.info_guid, pct, rel);
            }
            if pct < INJURED_PCT && adv.hp > 0 {
                if !self.injured.contains(adv.info_guid) {
                    self.injured.insert(adv.info_guid.to_string());
                }
            } else {
                self.injured.remove(adv.info_guid);
            }
            if p.hp_hist.back().is_none_or(|&(t, v)| t != rel || v != pct) {
                p.hp_hist.push_back((rel, pct));
            }
            while p.hp_hist.front().is_some_and(|&(t, _)| rel - t > HP_HISTORY_MS) {
                p.hp_hist.pop_front();
            }
        }
        // unidade inimiga: guarda HP para identificar bosses
        let (src, dst) = (f[1], f[5]);
        let (name, flags) = if adv.info_guid == dst {
            (f[6], hex(f[7]))
        } else if adv.info_guid == src {
            (f[2], hex(f[3]))
        } else {
            return;
        };
        if Self::is_enemy(adv.info_guid, flags) {
            if !self.enemies.contains_key(adv.info_guid) {
                self.enemies.insert(adv.info_guid.to_string(), UnitHp { name: name.to_string(), hp: adv.hp, max_hp: adv.max_hp, pos: None });
            }
            let e = self.enemies.get_mut(adv.info_guid).expect("enemy inserted above");
            // vida chegou a 0 agora (boss que vira outra fase sem morrer no log, ex.: o Zul'jan no fim da P1)
            // (a vida pode parar em 1 ponto, imune na troca de fase: conta abaixo de 0,1%)
            let zeroed = e.hp * 1000 > e.max_hp && adv.hp * 1000 <= adv.max_hp;
            e.hp = adv.hp;
            e.max_hp = adv.max_hp;
            e.pos = Some((adv.x, adv.y, rel));
            if self.cutoff_t.is_none() {
                if let Some(r) = self.rules.as_mut().filter(|r| r.wants_positions()) {
                    r.on_enemy_pos(adv.info_guid, adv.x, adv.y, rel);
                }
            }
            if zeroed {
                if let Some(r) = self.rules.as_mut() {
                    r.on_enemy_zero(npc_id(adv.info_guid), rel);
                }
            }
            self.trails.on_pos(adv.info_guid, name, true, adv.max_hp, adv.x, adv.y, rel);
            if let Some(fc) = self.fight.as_mut() {
                fc.enemy_hp(adv.info_guid, name, adv.hp, adv.max_hp, rel);
            }
            self.note_boss_hp(rel);
        }
    }

    /// Vida do alvo da vez, no máximo uma leitura por segundo: a da fase (boss com fases na regra:
    /// P1 = Zul'jan, P2 = Malacrass, P3 = os dois) ou a menor entre os bosses vivos.
    fn note_boss_hp(&mut self, rel: i64) {
        if self.boss_hp_at.is_some_and(|t| rel - t < 1_000) {
            return;
        }
        self.boss_hp_at = Some(rel);
        let top = self.enemies.values().map(|e| e.max_hp).max().unwrap_or(0);
        let lowest = || {
            self.enemies.values().filter(|e| top > 0 && e.max_hp * 2 >= top && e.hp > 0).map(|e| e.hp as f32 / e.max_hp as f32 * 100.0).reduce(f32::min)
        };
        let Some(pct) = self.phase_hp(rel).or_else(lowest) else { return };
        let i = (rel.max(0) / TIMELINE_MS) as usize;
        if self.boss_hp_line.len() <= i {
            self.boss_hp_line.resize(i + 1, -1);
        }
        self.boss_hp_line[i] = (pct * 10.0).round() as i16;
    }

    /// Posições de todos agora: players vistos nos últimos segundos e os inimigos grandes
    /// (bosses e adds com HP de boss), para o mini mapa.
    fn snapshot(&self, rel: i64) -> Positions {
        let mut units: Vec<UnitPos> = self
            .players
            .iter()
            .filter_map(|(guid, p)| {
                let (x, y, seen) = p.pos?;
                (rel - seen <= SNAPSHOT_PLAYER_MS).then(|| UnitPos { guid: guid.clone(), name: p.name.clone(), kind: "player".into(), x, y, age_ms: rel - seen })
            })
            .collect();
        let top = self.enemies.values().map(|e| e.max_hp).max().unwrap_or(0);
        let mut enemies: Vec<(&String, &UnitHp)> = self
            .enemies
            .iter()
            .filter(|(_, e)| e.hp > 0 && top > 0 && e.max_hp as f64 >= top as f64 * 0.3 && e.pos.is_some_and(|(_, _, seen)| rel - seen <= SNAPSHOT_ENEMY_MS))
            .collect();
        enemies.sort_by(|(ga, a), (gb, b)| b.max_hp.cmp(&a.max_hp).then_with(|| ga.cmp(gb)));
        for (guid, e) in enemies.into_iter().take(6) {
            let (x, y, seen) = e.pos.unwrap_or_default();
            units.push(UnitPos { guid: guid.clone(), name: e.name.clone(), kind: "enemy".into(), x, y, age_ms: rel - seen });
        }
        units.sort_by(|a, b| a.guid.cmp(&b.guid));
        Positions { t: rel, units }
    }

    pub fn feed(&mut self, f: &[&str], t: i64, data: &GameData) {
        if self.heal_cds.is_empty() {
            self.heal_cds.clone_from(&data.heal_cd_by_heal_id);
        }
        // marca de chão posta ou tirada durante o pull
        if f.first().is_some_and(|e| e.starts_with("WORLD_MARKER")) {
            self.world_marker(f, t);
            return;
        }
        if f.len() < 9 {
            if f.first() == Some(&"COMBATANT_INFO") {
                self.combatant_info(f);
            }
            return;
        }
        if let Some(at) = self.cut_at.filter(|&at| self.cutoff_t.is_none() && self.rel(t) >= at) {
            self.cut_now(at);
        }
        self.mark_injured(t);
        if self.counting() && matches!(f[0], "SPELL_DAMAGE" | "SPELL_MISSED" | "SPELL_ABSORBED") {
            if let Some(spell) = f.get(9).and_then(|spell| spell.parse().ok()).filter(|&spell| self.rules.as_ref().is_some_and(|rules| rules.is_blast_spell(spell))) {
                self.blast_events.push((self.rel(t), spell, f[1].to_string()));
            }
        }
        self.last_ms = t;
        let event = f[0];
        // unidades acompanhadas pelas linhas do log: a primeira que cita cada uma e o UNIT_DIED
        if self.fight.is_some() && !self.seen_npcs.is_empty() {
            let rel = self.rel(t);
            for g in [f[1], f[5]] {
                if let Some(n) = npc_id(g).filter(|n| self.seen_npcs.contains(n)) {
                    let e = self.seen.entry(g.to_string()).or_insert((n, rel, None));
                    if event == "UNIT_DIED" && g == f[5] {
                        e.2.get_or_insert(rel);
                    }
                }
            }
        }
        // última linha que cita cada unidade que sai por ela
        if !self.last_line_npcs.is_empty() && event != "SPELL_AURA_REMOVED" {
            let rel = self.rel(t);
            for g in [f[1], f[5]] {
                if npc_id(g).is_some_and(|n| self.last_line_npcs.contains(&n)) {
                    match self.last_line.get_mut(g) {
                        Some(last) => *last = rel,
                        None => {
                            self.last_line.insert(g.to_string(), rel);
                        }
                    }
                }
            }
        }
        if self.owner.is_none() && f[1].starts_with("Player-") && f[3].starts_with("0x") && hex(f[3]) & AFFILIATION_MINE != 0 {
            self.owner = Some(f[1].to_string());
        }
        // eventos SPELL_* e RANGE_* precisam do prefixo spellId,spellName,school
        if (event.starts_with("SPELL_") || event.starts_with("RANGE_")) && f.len() < 12 {
            return;
        }
        match event {
            "COMBATANT_INFO" => self.combatant_info(f),
            "SPELL_DAMAGE" | "SPELL_PERIODIC_DAMAGE" | "RANGE_DAMAGE" | "SPELL_BUILDING_DAMAGE" => {
                self.damage(f, t, 12)
            }
            "SWING_DAMAGE" | "ENVIRONMENTAL_DAMAGE" => self.damage(f, t, 9),
            // de player: o que o escudo do inimigo segurou inteiro. Num player, o hit absorvido inteiro ou
            // imune não é dano, mas pode aplicar debuff (origem de stacks)
            "RANGE_MISSED" => self.shielded_hit(f, t, 12),
            "SPELL_MISSED" | "SPELL_PERIODIC_MISSED" => {
                self.shielded_hit(f, t, 12);
                if self.fight.is_some() && Self::is_group_player(f[5], hex(f[7])) {
                    // fragmento pego com o acerto inteiro absorvido: onde o player estava por último
                    self.pickup_hit(f[5], f[9].parse().unwrap_or(0), self.rel(t));
                }
                if self.counting() && Self::is_group_player(f[5], hex(f[7])) {
                    let rel = self.rel(t);
                    if let Some(r) = self.rules.as_mut() {
                        let spell_id = f[9].parse().unwrap_or(0);
                        r.on_missed(spell_id, f[5], rel);
                        // absorvido inteiro: missType,isOffHand,amountMissed,baseAmount,critical
                        if f.get(12) == Some(&"ABSORB") {
                            r.on_tick(spell_id, f[5], num(f.get(15)), rel);
                        }
                    }
                    // golpe absorvido inteiro também é dano que entrou (note de CDs de cura)
                    if f.get(12) == Some(&"ABSORB") && Self::is_enemy(f[1], hex(f[3])) {
                        self.add_unavoidable(f[5], f[9].parse().unwrap_or(0), num(f.get(15)), rel);
                    }
                }
            }
            // golpe corpo a corpo que errou também mostra o alvo do inimigo
            "SWING_MISSED" => {
                self.shielded_hit(f, t, 9);
                if Self::is_enemy(f[1], hex(f[3])) && Self::is_group_player(f[5], hex(f[7])) {
                    self.boss_target.insert(f[1].to_string(), f[5].to_string());
                }
            }
            "SWING_DAMAGE_LANDED" => {
                if let Some(adv) = advanced_at(f, 9) {
                    self.track_advanced(&adv, f);
                }
            }
            "SPELL_HEAL" | "SPELL_PERIODIC_HEAL" => self.heal(f, t),
            "SPELL_ABSORBED" => self.absorbed(f, t),
            "SPELL_CAST_SUCCESS" => self.cast(f, t, data),
            "SPELL_ENERGIZE" => {
                // recurso ganho (sufixo depois do bloco advanced: amount, overEnergize, powerType, maxPower)
                if self.counting() && Self::is_group_player(f[5], hex(f[7])) {
                    let s = 12 + advanced_at(f, 12).map_or(0, |a| a.len);
                    let (amount, over, power) = (num(f.get(s)), num(f.get(s + 1)), num(f.get(s + 2)) as u32);
                    let rel = self.rel(t);
                    if let Some(r) = self.players.get_mut(f[5]).and_then(|p| p.rotation.as_mut()) {
                        r.on_energize(rel, power, f[9].parse().unwrap_or(0), amount, over);
                    }
                }
            }
            "SPELL_CAST_START" | "SPELL_EMPOWER_START" => {
                if self.counting() && Self::is_enemy_caster(f[1], hex(f[3])) {
                    if let Some(a) = advanced_at(f, 12) {
                        self.track_advanced(&a, f);
                    }
                    let rel = self.rel(t);
                    let (guid, id, name) = (f[1].to_string(), f[9].parse().unwrap_or(0), f[10].to_string());
                    // um cast novo fecha o anterior que não terminou (cortado sem SPELL_INTERRUPT, stun...)
                    self.open_casts.insert(guid.clone(), self.boss_casts.len());
                    let cone = self.rules.as_ref().and_then(|r| r.cone_for(id));
                    // linha: o alvo vem da aura que o lançador põe nele logo depois (ou é o alvo do boss)
                    let line = self.rules.as_ref().and_then(|r| r.line_for(id));
                    // curse que aumenta o tempo de cast no lançador agora (não somam: vale o maior)
                    let slow_pct = self.cast_slows.get(&guid).and_then(|s| s.iter().filter_map(|id| CAST_SLOWS.iter().find(|c| c.0 == *id).map(|c| c.1)).max());
                    let target = (cone.is_some() || line.is_some_and(|l| l.1.is_none())).then(|| self.boss_target.get(&guid).cloned()).flatten();
                    self.boss_casts.push(BossCast { t: rel, end: None, guid, spell_id: id, name, facing: None, x: None, y: None, interrupted: false, interrupted_by: None, slow_pct, cone, target, line: line.map(|l| l.0) });
                }
                // portal do warlock: a barra do cast em cima dele no replay completo
                if Self::is_group_player(f[1], hex(f[3])) {
                    let (rel, id) = (self.rel(t), f[9].parse().unwrap_or(0));
                    if let Some(fc) = self.fight.as_mut() {
                        fc.cast_start(rel, f[1], id);
                    }
                }
                // começo de um cast com tempo de cast ou de um empower (a leitura da rotação mede o tempo parado)
                if self.counting() && Self::is_group_player(f[1], hex(f[3])) {
                    let (rel, id) = (self.rel(t), f[9].parse().unwrap_or(0));
                    if let Some(r) = self.players.get_mut(f[1]).and_then(|p| p.rotation.as_mut()) {
                        r.on_cast_start(rel, id);
                    }
                }
            }
            "SPELL_AURA_APPLIED" | "SPELL_AURA_REMOVED" => {
                self.aura_state(f, t);
                self.aura(f, t, data)
            }
            "SPELL_AURA_APPLIED_DOSE" | "SPELL_AURA_REMOVED_DOSE" => self.aura_state(f, t),
            "SPELL_INTERRUPT" => self.interrupt(f, t),
            "SPELL_RESURRECT" => {
                if Self::is_group_player(f[5], hex(f[7])) {
                    let rel = self.rel(t);
                    self.rezzes.push((rel, f[5].to_string()));
                    if let Some(fc) = self.fight.as_mut() {
                        fc.event(rel, fight::EV_RESURRECT, f[5], f[9].parse().unwrap_or(0), f[10], 0, f[2]);
                    }
                }
            }
            "SPELL_DISPEL" => self.dispel(f, t),
            "SPELL_SUMMON" => {
                if let Some(owner) = self.owner_of(f[1], hex(f[3])) {
                    self.pet_owner.insert(f[5].to_string(), owner);
                }
                // alvos da atribuição por posição (os adds do Spiritcackle)
                if self.counting() {
                    let rel = self.rel(t);
                    if let Some(r) = self.rules.as_mut() {
                        r.on_summon(npc_id(f[5]), f[5], rel);
                    }
                }
                // totem de defensivo em área: a área fica onde ele aparecer
                if let Some(fc) = self.fight.as_mut() {
                    fc.zone_summon(f[9].parse().unwrap_or(0), f[5]);
                }
            }
            "UNIT_DIED" => self.unit_died(f, t),
            _ => {}
        }
    }

    /// Começa com as marcas que já estavam no chão (o leitor acompanha o log inteiro).
    /// Para de contar em `rel` (ms do pull), como o corte de mortes: a call de wipe.
    pub fn with_cut_at(mut self, rel: i64) -> Self {
        self.cut_at = Some(rel);
        self
    }

    /// Congela as estatísticas daqui em diante (corte de mortes ou call de wipe).
    fn cut_now(&mut self, rel: i64) {
        self.cutoff_t = Some(rel);
        self.hp_at_cutoff = self
            .enemies
            .iter()
            .filter(|(_, e)| e.max_hp > 0)
            .map(|(g, e)| (g.clone(), (e.hp as f32 / e.max_hp as f32 * 100.0).clamp(0.0, 100.0)))
            .collect();
        self.phase_hp_at_cutoff = self.phase_hp(rel);
    }

    pub fn with_markers(mut self, markers: Vec<WorldMarker>) -> Self {
        self.markers = markers;
        self
    }

    fn world_marker(&mut self, f: &[&str], t: i64) {
        let rel = self.rel(t);
        let marker = match f[0] {
            "WORLD_MARKER_PLACED" => f.get(2),
            _ => f.get(1),
        };
        let Some(marker) = marker.and_then(|v| v.parse::<u8>().ok()) else { return };
        // a mesma marca em outro lugar (ou tirada): fecha a anterior
        for m in self.markers.iter_mut().filter(|m| m.marker == marker && m.to.is_none()) {
            m.to = Some(rel);
        }
        if f[0] == "WORLD_MARKER_PLACED" {
            if let (Some(x), Some(y)) = (f.get(3).and_then(|v| v.parse().ok()), f.get(4).and_then(|v| v.parse().ok())) {
                self.markers.push(WorldMarker { marker, x, y, from: rel, to: None });
            }
        }
    }

    /// Estado de auras: debuffs ativos em cada player (para a foto na morte) e regras do boss
    /// (stacks de debuff em players, enrage em inimigos).
    fn aura_state(&mut self, f: &[&str], t: i64) {
        let rel = self.rel(t);
        let spell_id: u32 = f[9].parse().unwrap_or(0);
        // APPLIED/REMOVED: auraType[,amount]; *_DOSE: auraType,stacks
        let stacks = match f[0] {
            "SPELL_AURA_APPLIED" => 1,
            "SPELL_AURA_REMOVED" => 0,
            _ => f.get(13).and_then(|v| v.parse().ok()).unwrap_or(1),
        };
        let (dst_guid, dst_name) = (f[5], f[6]);
        let is_player = Self::is_group_player(dst_guid, hex(f[7]));
        // soak que marca quem entrou com uma aura (`soak_aura_id`): onde cada um estava
        if is_player && f[0] == "SPELL_AURA_APPLIED" && self.counting() {
            if let Some(i) = self.rules.as_ref().and_then(|r| r.soak_for_aura(spell_id)) {
                if let Some((x, y, _)) = self.players.get(dst_guid).and_then(|p| p.pos).filter(|p| rel - p.2 <= GROUND_POS_MAX_AGE_MS) {
                    self.spot_hits.push((rel, x, y, i, dst_guid.to_string()));
                }
            }
        }
        // aura que marca a falha de uma mecânica (`fail_aura_ids`): como o dano de `fail_ids`
        if is_player && f[0] == "SPELL_AURA_APPLIED" && self.counting() {
            let failed = self.rules.as_mut().map(|r| r.on_fail_aura(spell_id, dst_guid, dst_name, rel)).unwrap_or_default();
            if !failed.is_empty() {
                let snap = self.snapshot(rel);
                if let Some(r) = self.rules.as_mut() {
                    for i in failed {
                        r.add_snapshot(i, snap.clone());
                    }
                }
            }
        }
        // aura que tira uma unidade do mapa (`cleared_by_aura`, quem pegou o ovo): onde o player estava
        if is_player && f[0] == "SPELL_AURA_APPLIED" && self.clear_auras.contains(&spell_id) {
            if let Some((x, y, _)) = self.players.get(dst_guid).and_then(|p| p.pos).filter(|p| rel - p.2 <= AURA_CLEAR_POS_MAX_AGE_MS) {
                self.aura_gains.push((rel, spell_id, x, y));
            }
        }
        // linha (regra com `line.target_aura`): o lançador marca o alvo logo depois de começar o cast
        if is_player && f[0] == "SPELL_AURA_APPLIED" && self.rules.as_ref().is_some_and(|r| r.is_line_target_aura(spell_id)) {
            if let Some(&i) = self.open_casts.get(f[1]) {
                if self.boss_casts[i].line.is_some() {
                    self.boss_casts[i].target = Some(dst_guid.to_string());
                }
            }
        }
        // replay completo: debuffs de inimigo e defensivos nos players
        if is_player {
            if f[0] == "SPELL_AURA_APPLIED" {
                let pos = self.players.get(dst_guid).and_then(|p| p.pos).map(|p| (p.0, p.1));
                if let Some(fc) = self.fight.as_mut() {
                    fc.zone_buff(rel, spell_id, pos);
                    fc.utility_aura(rel, dst_guid, spell_id);
                }
            }
            if let Some(fc) = self.fight.as_mut() {
                let enemy = Self::is_enemy(f[1], hex(f[3])) || f[1] == NIL_GUID;
                fc.aura(rel, dst_guid, spell_id, f[10], f.get(12) == Some(&"DEBUFF"), enemy, stacks);
            }
        }
        if self.fight.is_some() {
            self.pickup_aura(f[0], dst_guid, spell_id, is_player, rel);
            if is_player {
                self.wave_aura(f[0], dst_guid, spell_id, rel);
            }
            if !is_player {
                self.unit_aura(f, spell_id, stacks, rel);
            }
        }
        // efeito que aumenta o tempo de cast num inimigo (a barra do cast dele anda mais devagar)
        if !is_player && CAST_SLOWS.iter().any(|c| c.0 == spell_id) {
            match f[0] {
                "SPELL_AURA_APPLIED" => {
                    self.cast_slows.entry(dst_guid.to_string()).or_default().insert(spell_id);
                }
                "SPELL_AURA_REMOVED" => {
                    if let Some(s) = self.cast_slows.get_mut(dst_guid) {
                        s.remove(&spell_id);
                    }
                }
                _ => {}
            }
        }
        // debuffs do player (ou do pet) num inimigo: uptime de DoT da rotação
        if !is_player && self.counting() && matches!(f[0], "SPELL_AURA_APPLIED" | "SPELL_AURA_REMOVED") && f.get(12) == Some(&"DEBUFF") && Self::is_enemy(dst_guid, hex(f[7])) {
            if let Some(owner) = self.owner_of(f[1], hex(f[3])) {
                if let Some(r) = self.players.get_mut(&owner).and_then(|p| p.rotation.as_mut()) {
                    r.on_target_aura(rel, dst_guid, spell_id, f[0] == "SPELL_AURA_APPLIED");
                    r.on_enemy_debuff(rel, dst_guid, spell_id, f[10], f[0] == "SPELL_AURA_APPLIED");
                }
            }
        }
        // buffs no player: leitura da rotação (procs, Trick Shots...)
        if is_player && self.counting() {
            if f[0] == "SPELL_AURA_APPLIED" {
                if let Some(b) = self.players.get_mut(dst_guid).and_then(|p| p.bursts.as_mut()) {
                    b.on_buff(rel, spell_id, f[10]);
                }
            }
            if let Some(r) = self.players.get_mut(dst_guid).and_then(|p| p.rotation.as_mut()) {
                r.on_aura(rel, spell_id, stacks);
                if f[1] == dst_guid {
                    r.on_self_aura(rel, spell_id, f[10], stacks);
                }
            }
            // poção tomada antes do pull: o cast ficou de fora do log do pull, mas o buff sai dentro dele
            if f[0] == "SPELL_AURA_REMOVED" && f[1] == dst_guid && GameData::shared().combat_potion(spell_id, f[10]) {
                if let Some(p) = self.players.get_mut(dst_guid) {
                    p.casts.entry(spell_id).or_insert_with(|| (f[10].to_string(), vec![0]));
                }
            }
            // buff que um player põe nos outros (Atonement, Beacon of Light, HoTs): o que o healer mantém
            if matches!(f[0], "SPELL_AURA_APPLIED" | "SPELL_AURA_REMOVED") && f.get(12) == Some(&"BUFF") {
                let owner = self.owner_of(f[1], hex(f[3]));
                let on_self = owner.as_deref() == Some(dst_guid);
                if let Some(r) = owner.and_then(|o| self.players.get_mut(&o)).and_then(|p| p.rotation.as_mut()) {
                    r.on_ally_aura(rel, dst_guid, spell_id, f[10], f[0] == "SPELL_AURA_APPLIED", on_self);
                }
            }
        }
        // DoT de uma mecânica "de chão" aplicado (ex.: encostar no machado): marca onde o player estava
        if self.counting() && is_player && f[0] == "SPELL_AURA_APPLIED" && self.rules.as_ref().is_some_and(|r| (r.ground_is_dot(spell_id) || r.ground_contour_cell(spell_id).is_some()) && r.ground_for(spell_id).is_some()) {
            if let Some((x, y, pt)) = self.players.get(dst_guid).and_then(|p| p.pos) {
                if rel - pt <= GROUND_POS_MAX_AGE_MS {
                    self.ground_hit(spell_id, dst_guid, x, y, rel);
                }
            }
        }
        if self.counting() {
            if let Some(r) = self.rules.as_mut() {
                r.on_aura(spell_id, dst_guid, dst_name, stacks, is_player, rel);
                r.on_aura_event(f[0], spell_id, dst_guid, dst_name, stacks, rel);
                // possuído (Dreadmarch) aparece como hostil, mas ainda é player
                if matches!(f[0], "SPELL_AURA_APPLIED" | "SPELL_AURA_REMOVED") {
                    r.on_aura_from(f[1], spell_id, dst_guid, dst_name, f[0] == "SPELL_AURA_APPLIED", rel);
                }
            }
        }
        if !is_player || f.get(12) != Some(&"DEBUFF") {
            return;
        }
        let mechanic = self.rules.as_ref().and_then(|r| r.aura_mechanic(spell_id)).map(|(n, _)| n.to_string());
        let source = if f[2] == "nil" { NO_SOURCE } else { f[2] };
        let p = self.player(dst_guid, dst_name);
        if stacks == 0 {
            p.debuffs.remove(&spell_id);
            return;
        }
        let d = p.debuffs.entry(spell_id).or_insert_with(|| ActiveDebuff {
            name: f[10].to_string(),
            stacks,
            source: source.to_string(),
            applied_t: rel,
        });
        d.stacks = stacks;
        // debuffs de mecânica aparecem no death recap (ex.: "Eternal Venom (8)")
        if mechanic.is_some() && f[0] != "SPELL_AURA_REMOVED_DOSE" {
            push_recap(
                p,
                RecapEntry {
                    t: rel,
                    kind: RecapKind::Debuff,
                    spell_id,
                    spell_name: if stacks > 1 { format!("{} ({})", f[10], stacks) } else { f[10].to_string() },
                    source: source.to_string(),
                    amount: 0,
                    overkill: 0,
                    absorbed: 0,
                    hp_pct: None,
                    mechanic: None,
                },
            );
        }
    }

    /// Aura de quem tem que pegar fragmentos (regra com `pickup`): desde quando ele tem.
    fn pickup_aura(&mut self, event: &str, guid: &str, spell_id: u32, is_player: bool, rel: i64) {
        let Some(kind) = self.rules.as_ref().and_then(|r| r.pickup_for_aura(spell_id)).filter(|_| is_player) else { return };
        match event {
            "SPELL_AURA_APPLIED" => {
                self.pickup_since.insert((guid.to_string(), kind), rel);
            }
            "SPELL_AURA_REMOVED" => {
                self.pickup_since.remove(&(guid.to_string(), kind));
            }
            _ => {}
        }
    }

    /// Marca das ondas (regra com `waves`): na saída da aura, as ondas saem de onde o player estava.
    fn wave_aura(&mut self, event: &str, guid: &str, spell_id: u32, rel: i64) {
        let Some((key, name, damage, spec)) = self.rules.as_ref().and_then(|r| r.waves_for_aura(spell_id)) else { return };
        let k = (guid.to_string(), spell_id);
        match event {
            "SPELL_AURA_APPLIED" => {
                self.wave_marks.insert(k, rel);
            }
            "SPELL_AURA_REMOVED" => {
                let Some(from) = self.wave_marks.remove(&k) else { return };
                let Some((x, y, _)) = self.players.get(guid).and_then(|p| p.pos).filter(|p| rel - p.2 <= GROUND_POS_MAX_AGE_MS) else { return };
                let n = spec.directions.max(1);
                let angles = (0..n).map(|i| (spec.angle + 360.0 * i as f32 / n as f32).to_radians()).collect();
                self.waves.push(WaveView {
                    key: key.to_string(),
                    name: name.to_string(),
                    spell_id: damage,
                    guid: guid.to_string(),
                    from,
                    at: rel,
                    x,
                    y,
                    angles,
                    start: spec.start,
                    speed: spec.speed,
                    width: spec.width,
                    duration_ms: (spec.duration_s * 1000.0) as i64,
                    inferred: false,
                });
            }
            _ => {}
        }
    }

    /// Acerto que pega um fragmento (regra com `pickup`): o fragmento estava onde o player estava.
    fn pickup_hit(&mut self, guid: &str, spell_id: u32, rel: i64) {
        let Some(kind) = self.rules.as_ref().and_then(|r| r.pickup_for_hit(spell_id)) else { return };
        let Some(&since) = self.pickup_since.get(&(guid.to_string(), kind)) else { return };
        let Some((x, y, _)) = self.players.get(guid).and_then(|p| p.pos).filter(|p| rel - p.2 <= GROUND_POS_MAX_AGE_MS) else { return };
        // o mesmo acerto pode vir em duas linhas (dano e absorvido inteiro): um fragmento só
        if self.pickups.last().is_some_and(|p| p.0 == kind as u8 && p.1 == guid && rel - p.3 <= PICKUP_SAME_MS) {
            return;
        }
        self.pickups.push((kind as u8, guid.to_string(), since, rel, (x * 10.0).round() as i32, (y * 10.0).round() as i32));
    }

    /// Aura num inimigo que o mapa mostra (regra com `unit_aura`): abre, muda de stack, fecha.
    fn unit_aura(&mut self, f: &[&str], spell_id: u32, stacks: u32, rel: i64) {
        let Some((key, name, _, has_stacks)) = self.rules.as_ref().and_then(|r| r.unit_aura_for(spell_id)) else { return };
        let k = (f[5].to_string(), spell_id);
        match (f[0], self.unit_aura_open.get(&k).copied()) {
            ("SPELL_AURA_REMOVED", Some(i)) => {
                self.unit_aura_open.remove(&k);
                self.unit_auras[i].to = rel;
            }
            // o log põe as stacks iniciais como vários APPLIED seguidos
            ("SPELL_AURA_APPLIED", Some(i)) if has_stacks => {
                let n = self.unit_auras[i].stacks.last().map_or(1, |s| s.1) + 1;
                self.unit_auras[i].stacks.push((rel, n));
            }
            ("SPELL_AURA_APPLIED", None) => {
                self.unit_aura_open.insert(k, self.unit_auras.len());
                self.unit_auras.push(UnitAuraView {
                    key: key.to_string(),
                    name: name.to_string(),
                    spell_id,
                    guid: f[5].to_string(),
                    from: rel,
                    to: rel,
                    stacks: vec![(rel, 1)],
                    absorbed: Vec::new(),
                });
            }
            ("SPELL_AURA_APPLIED_DOSE" | "SPELL_AURA_REMOVED_DOSE", Some(i)) => self.unit_auras[i].stacks.push((rel, stacks)),
            _ => {}
        }
    }

    /// SPELL_INTERRUPT: sufixo extraSpellId (o cast cortado), extraSpellName, extraSchool.
    fn interrupt(&mut self, f: &[&str], t: i64) {
        if !self.counting() {
            return;
        }
        let rel = self.rel(t);
        let Some(cut_id) = f.get(12).and_then(|v| v.parse::<u32>().ok()) else { return };
        let cut_name = f.get(13).unwrap_or(&"").to_string();
        if let Some(i) = self.open_casts.remove(f[5]).filter(|&i| self.boss_casts[i].spell_id == cut_id) {
            // quem cortou: o player (ou o dono do pet)
            let by = self.owner_of(f[1], hex(f[3])).unwrap_or_else(|| f[1].to_string());
            let c = &mut self.boss_casts[i];
            c.end = Some(rel);
            c.interrupted = true;
            c.interrupted_by = Some(by);
        }
        // o nome vem daqui também: se todo cast foi cortado, nunca houve SPELL_CAST_SUCCESS
        let e = self.enemy_spells.entry(cut_id).or_default();
        e.interrupted += 1;
        if e.name.is_empty() {
            e.name = cut_name.clone();
        }
        e.sources.insert(f[6].to_string()); // quem estava castando (alvo do interrupt)
        // pets (Spell Lock, Axe Toss) contam para o dono
        let Some(owner) = self.owner_of(f[1], hex(f[3])) else { return };
        let owner_name = if owner == f[1] { f[2] } else { "" };
        if let Some(r) = self.rules.as_mut() {
            let label = self.players.get(&owner).map(|p| p.name.clone()).filter(|n| !n.is_empty());
            r.on_interrupt(cut_id, &owner, label.as_deref().unwrap_or(f[2]), f[5], f[6], rel);
        }
        let kick = f[10].to_string();
        let kick_id: u32 = f[9].parse().unwrap_or(0);
        if let Some(fc) = self.fight.as_mut() {
            fc.name_spell(cut_id, &cut_name);
            fc.event(rel, fight::EV_INTERRUPT, &owner, kick_id, &kick, cut_id as i64, f[6]);
        }
        let p = self.player(&owner, owner_name);
        // a tentativa (SPELL_CAST_SUCCESS) vem logo antes: completa ela em vez de duplicar
        match p.interrupt_log.iter_mut().rev().find(|u| u.target_spell_id.is_none() && rel - u.t <= 500) {
            Some(u) => {
                u.target_spell_id = Some(cut_id);
                u.target_spell = Some(cut_name);
            }
            None => p.interrupt_log.push(InterruptUse {
                t: rel,
                spell_id: kick_id,
                spell: kick,
                target_spell_id: Some(cut_id),
                target_spell: Some(cut_name),
            }),
        }
    }

    /// SPELL_DISPEL: quem dispelou (f[1]), de quem (f[5]) e qual debuff (extraSpellId, f[12]).
    fn dispel(&mut self, f: &[&str], t: i64) {
        if !self.counting() {
            return;
        }
        let Some(aura) = f.get(12).and_then(|v| v.parse::<u32>().ok()) else { return };
        let rel = self.rel(t);
        let Some(owner) = self.owner_of(f[1], hex(f[3])) else { return };
        let name = self.players.get(&owner).map(|p| p.name.clone()).filter(|n| !n.is_empty()).unwrap_or_else(|| f[2].to_string());
        if let Some(r) = self.rules.as_mut() {
            r.on_dispel(aura, f[5], &owner, &name, rel);
        }
        if let Some(fc) = self.fight.as_mut() {
            fc.name_spell(aura, f.get(13).copied().unwrap_or(""));
            fc.event(rel, fight::EV_DISPEL, &owner, f[9].parse().unwrap_or(0), f[10], aura as i64, f[6]);
        }
    }

    fn combatant_info(&mut self, f: &[&str]) {
        // COMBATANT_INFO,guid,faction,<stats>,specID,[talentos],...
        // A quantidade de stats muda entre patches (21 no 11.x, 22 no 12.x): a spec é o campo
        // imediatamente antes da lista de talentos.
        let Some(guid) = f.get(1) else { return };
        let Some((spec, setup)) = crate::setup::parse_combatant_info(f) else { return };
        let p = self.players.entry(guid.to_string()).or_default();
        if spec.is_some() {
            p.spec_id = spec;
        }
        p.setup = Some(setup);
        start_rotation(p);
    }

    /// Golpe que o escudo do inimigo segurou inteiro: vem como *_MISSED com o tipo ABSORB, sem o bloco
    /// advanced (missType, isOffHand, amountMissed, baseAmount, critical a partir de `at`).
    fn shielded_hit(&mut self, f: &[&str], t: i64, at: usize) {
        if f.get(at) != Some(&"ABSORB") || !self.counting() || !Self::is_enemy(f[5], hex(f[7])) {
            return;
        }
        let (spell_id, spell_name) = if at == 9 { (1, "Melee") } else { (f[9].parse().unwrap_or(0), f[10]) };
        self.damage_done(f, num(f.get(at + 2)).max(0), f.get(at + 4) == Some(&"1"), spell_id, spell_name, t);
    }

    /// Dano de um player (ou pet dele) num inimigo: total, linha do tempo, alvo, habilidade e burst.
    fn damage_done(&mut self, f: &[&str], done: i64, crit: bool, spell_id: u32, spell_name: &str, t: i64) {
        let (src_guid, src_name, dst_guid, dst_name) = (f[1], f[2], f[5], f[6]);
        let Some(owner) = self.owner_ref(src_guid, hex(f[3])) else { return };
        let pet = owner != src_guid;
        let rel = self.rel(t);
        let sec = (rel.max(0) / 1000) as usize;
        // segundo com a raid batendo (o tempo parado da rotação só conta nesses)
        if self.raid_active.len() <= sec {
            self.raid_active.resize(sec + 1, false);
        }
        self.raid_active[sec] = true;
        if let Some(fc) = self.fight.as_mut() {
            fc.damage_done(rel, &owner, dst_name, done);
        }
        let p = self.player(&owner, if pet { "" } else { src_name });
        // alvos da rotação: só acerto direto do próprio player (pets e ticks de DoT espalhado inflariam a conta)
        if !pet && !f[0].starts_with("SPELL_PERIODIC_") {
            if let Some(r) = p.rotation.as_mut() {
                r.on_damage(rel, dst_guid);
            }
        }
        p.damage_done += done;
        add_at(&mut p.damage_timeline, rel, done);
        if done > 0 {
            if !p.damage_by_target.contains_key(dst_name) {
                p.damage_by_target.insert(dst_name.to_string(), Vec::new());
            }
            let per_sec = p.damage_by_target.get_mut(dst_name).expect("target inserted above");
            if per_sec.len() <= sec {
                per_sec.resize(sec + 1, 0);
            }
            per_sec[sec] += done;
        }
        let by = spell_acc(&mut p.damage_by_spell, (spell_id, pet), spell_name);
        by.amount += done;
        if done > 0 {
            by.hits += 1;
            if crit {
                by.crits += 1;
                by.crit_amount += done;
            }
            if let Some(b) = p.bursts.as_mut() {
                b.on_damage(rel, spell_id, done, crit);
            }
        }
    }

    /// Sufixo de dano: amount, baseAmount, overkill, school, resisted, blocked, absorbed, critical, ...
    /// `adv_at`: índice onde começa o bloco advanced (depois do prefixo spell, se houver).
    fn damage(&mut self, f: &[&str], t: i64, adv_at: usize) {
        let adv = advanced_at(f, adv_at);
        if let Some(a) = &adv {
            self.track_advanced(a, f);
        }
        // fragmento pego: a posição que acabou de entrar é a do player que pegou
        if adv_at == 12 && self.fight.is_some() && Self::is_group_player(f[5], hex(f[7])) {
            self.pickup_hit(f[5], f[9].parse().unwrap_or(0), self.rel(t));
        }
        let mut s = adv_at + adv.as_ref().map_or(0, |a| a.len);
        // ENVIRONMENTAL_DAMAGE: o tipo (Falling, Lava, ...) vem depois do bloco advanced
        let env_type = if f[0] == "ENVIRONMENTAL_DAMAGE" {
            s += 1;
            f.get(s - 1).copied().unwrap_or("Environment")
        } else {
            ""
        };
        if f.len() <= s {
            return;
        }
        let amount = num(f.get(s));
        let overkill = num(f.get(s + 2)).max(0);
        let absorbed = num(f.get(s + 6));
        let crit = f.get(s + 7).is_some_and(|v| *v == "1");

        let (src_guid, src_name, src_flags) = (f[1], f[2], hex(f[3]));
        let (dst_guid, dst_name, dst_flags) = (f[5], f[6], hex(f[7]));
        let (spell_id, spell_name) = match f[0] {
            "SWING_DAMAGE" => (1u32, "Melee"),
            "ENVIRONMENTAL_DAMAGE" => (0u32, env_type),
            _ => (f[9].parse().unwrap_or(0), f[10]),
        };

        let counting = self.counting();
        // alvo do inimigo: quem ele acerta corpo a corpo (ou com um spell que só vai no alvo, ex.: Dread Bolt)
        if Self::is_enemy(src_guid, src_flags) && Self::is_group_player(dst_guid, dst_flags) && (f[0] == "SWING_DAMAGE" || self.rules.as_ref().is_some_and(|r| r.is_target_spell(spell_id))) {
            self.boss_target.insert(src_guid.to_string(), dst_guid.to_string());
        }
        // dano causado por player (ou pet) em inimigo; o que o escudo dele segurou conta, como no Warcraft Logs
        if counting && Self::is_enemy(dst_guid, dst_flags) {
            self.damage_done(f, (amount - overkill).max(0) + absorbed.max(0), crit, spell_id, spell_name, t);
        }

        // dano tomado por player
        if Self::is_group_player(dst_guid, dst_flags) {
            let source_label = match (src_name, f[0]) {
                (_, "ENVIRONMENTAL_DAMAGE") => ENVIRONMENT.to_string(),
                ("nil" | "", _) => NO_SOURCE.to_string(),
                (name, _) => name.to_string(),
            };
            if counting && (Self::is_enemy(src_guid, src_flags) || src_guid == NIL_GUID) {
                let e = self.enemy_spells.entry(spell_id).or_default();
                if e.name != spell_name { e.name = spell_name.to_string(); }
                if !e.sources.contains(&source_label) { e.sources.insert(source_label.clone()); }
                e.hits += 1;
                e.damage += amount + absorbed;
                let rel = self.rel(t);
                self.player(dst_guid, dst_name);
                self.add_unavoidable(dst_guid, spell_id, amount + absorbed, rel);
            }
            let hp_pct = match &adv {
                Some(a) if a.info_guid == dst_guid && a.max_hp > 0 => {
                    Some((a.hp as f32 / a.max_hp as f32 * 100.0).clamp(0.0, 100.0))
                }
                _ => None,
            };
            let rel = self.rel(t);
            if counting {
                if let Some(r) = self.rules.as_mut() {
                    r.on_tick(spell_id, dst_guid, num(f.get(s + 1)), rel);
                }
                // regra com `ground.dot`: o tick segue o player e não marca o chão (a aplicação do debuff marca, em aura_state)
                let dot_tick = f[0] == "SPELL_PERIODIC_DAMAGE" && self.rules.as_ref().is_some_and(|r| r.ground_is_dot(spell_id));
                if let Some(a) = adv.as_ref().filter(|a| a.info_guid == dst_guid && !dot_tick) {
                    self.ground_hit(spell_id, dst_guid, a.x, a.y, rel);
                }
                // soak e onda de cast: onde cada um que tomou estava
                let periodic = f[0] == "SPELL_PERIODIC_DAMAGE";
                if let Some(i) = self.rules.as_ref().and_then(|r| r.spot_for(spell_id, amount + absorbed, periodic)).filter(|_| !dot_tick) {
                    let here = adv.as_ref().filter(|a| a.info_guid == dst_guid).map(|a| (a.x, a.y)).or_else(|| self.players.get(dst_guid).and_then(|p| p.pos).filter(|p| rel - p.2 <= GROUND_POS_MAX_AGE_MS).map(|p| (p.0, p.1)));
                    if let Some((x, y)) = here {
                        self.spot_hits.push((rel, x, y, i, dst_guid.to_string()));
                    }
                }
                let failed = self.rules.as_mut().map(|r| r.on_damage(spell_id, dst_guid, dst_name, amount + absorbed, rel)).unwrap_or_default();
                // falha coletiva nova: guarda onde cada um estava
                if !failed.is_empty() {
                    let snap = self.snapshot(rel);
                    if let Some(r) = self.rules.as_mut() {
                        for i in failed {
                            r.add_snapshot(i, snap.clone());
                        }
                    }
                }
            }
            if let Some(fc) = self.fight.as_mut() {
                fc.event(rel, fight::EV_DAMAGE, dst_guid, spell_id, spell_name, amount + absorbed, &source_label);
            }
            let p = self.player(dst_guid, dst_name);
            if counting {
                p.damage_taken += amount + absorbed;
                let entry = p.taken.entry((spell_id, source_label.clone())).or_insert_with(|| (spell_name.to_string(), 0, 0));
                entry.1 += amount + absorbed;
                entry.2 += 1;
            }
            if hp_pct.is_some() {
                p.last_hp_pct = hp_pct;
            }
            push_recap(
                p,
                RecapEntry {
                    t: rel,
                    kind: RecapKind::Damage,
                    spell_id,
                    spell_name: spell_name.to_string(),
                    source: source_label,
                    amount,
                    overkill,
                    absorbed,
                    hp_pct,
                    mechanic: None,
                },
            );
        }
    }

    /// Acerto de mecânica "de chão": marca onde a vítima estava (o log não mostra a poça/gota).
    fn ground_hit(&mut self, spell_id: u32, guid: &str, x: f32, y: f32, rel: i64) {
        let Some((key, name, linger_ms)) = self.rules.as_ref().and_then(|r| r.ground_for(spell_id)) else { return };
        let kind = match self.ground_kinds.iter().position(|k| k.key == key) {
            Some(i) => i,
            None => {
                let contour_cell_yd = self.rules.as_ref().and_then(|rules| rules.ground_contour_cell(spell_id));
                self.ground_kinds.push(GroundKind { key: key.to_string(), name: name.to_string(), spell_id, linger_ms, contour_cell_yd });
                self.ground_kinds.len() - 1
            }
        };
        let last = self.ground_last.entry((guid.to_string(), kind)).or_insert((i64::MIN / 2, 0.0, 0.0));
        if rel - last.0 < GROUND_REPEAT_MS && (x - last.1).hypot(y - last.2) < GROUND_REPEAT_YD {
            return;
        }
        *last = (rel, x, y);
        self.ground_marks.push((rel, x, y, kind));
    }

    fn heal(&mut self, f: &[&str], t: i64) {
        let adv = advanced_at(f, 12);
        if let Some(a) = &adv {
            self.track_advanced(a, f);
        }
        let s = 12 + adv.as_ref().map_or(0, |a| a.len);
        let overheal = match f.len().saturating_sub(s) {
            // 12.x: amount, baseAmount, overheal, absorbed, critical (amount inclui o overheal)
            5.. => num(f.get(s + 2)),
            // formato antigo: amount, overheal, absorbed, critical
            _ => num(f.get(s + 1)),
        }
        .max(0);
        let effective = (num(f.get(s)) - overheal).max(0);

        let (src_guid, src_name, src_flags) = (f[1], f[2], hex(f[3]));
        let (dst_guid, dst_name, dst_flags) = (f[5], f[6], hex(f[7]));
        if self.counting() {
            if let Some(owner) = self.owner_ref(src_guid, src_flags) {
                let pet = owner != src_guid;
                let rel = self.rel(t);
                if let Some(fc) = self.fight.as_mut() {
                    fc.healing_done(rel, &owner, effective);
                }
                let (id, name) = (f[9].parse().unwrap_or(0), f[10]);
                let cd = self.heal_cds.get(&id).copied();
                let p = self.player(&owner, if pet { "" } else { src_name });
                p.healing_done += effective;
                add_at(&mut p.healing_timeline, rel, effective);
                if effective > 0 {
                    spell_acc(&mut p.healing_by_spell, (id, pet), name).amount += effective;
                }
                if overheal > 0 {
                    p.overheal_by_spell.entry(id).or_insert_with(|| (name.to_string(), 0)).1 += overheal;
                }
                if let Some(cd) = cd {
                    let e = p.cd_heals.entry(((rel.max(0) / 1000) as u32, cd)).or_default();
                    e.0 += effective;
                    e.1 += overheal;
                }
            }
        }
        if effective > 0 && Self::is_group_player(dst_guid, dst_flags) {
            let hp_pct = match &adv {
                Some(a) if a.info_guid == dst_guid && a.max_hp > 0 => {
                    Some((a.hp as f32 / a.max_hp as f32 * 100.0).clamp(0.0, 100.0))
                }
                _ => None,
            };
            let rel = self.rel(t);
            if let Some(fc) = self.fight.as_mut() {
                fc.healing_taken(rel, dst_guid, effective);
                let max_hp = self.players.get(dst_guid).and_then(|p| p.max_hp);
                fc.heal(rel, dst_guid, f[9].parse().unwrap_or(0), f[10], effective, max_hp, src_name);
            }
            let p = self.player(dst_guid, dst_name);
            if hp_pct.is_some() {
                p.last_hp_pct = hp_pct;
            }
            push_recap(
                p,
                RecapEntry {
                    t: rel,
                    kind: RecapKind::Heal,
                    spell_id: f[9].parse().unwrap_or(0),
                    spell_name: f[10].to_string(),
                    source: src_name.to_string(),
                    amount: effective,
                    overkill: 0,
                    absorbed: 0,
                    hp_pct,
                    mechanic: None,
                },
            );
        }
    }

    /// SPELL_ABSORBED: um escudo (Power Word: Shield...) segurou dano. Conta como cura de quem pôs o
    /// escudo, como no Warcraft Logs. Depois do cabeçalho (atacante -> alvo) vem o spell do golpe
    /// (não vem em golpe corpo a corpo), quem pôs o escudo (guid, nome, flags, raidFlags), o spell do
    /// escudo (id, nome, escola) e o valor absorvido.
    fn absorbed(&mut self, f: &[&str], t: i64) {
        let at = if is_guid_like(f[9]) { 9 } else { 12 };
        if f.len() < at + 8 {
            return;
        }
        // escudo num inimigo que o mapa mostra (o véu do boss): quanto ele já absorveu
        let shield = f[at + 4].parse::<u32>().ok().filter(|&id| self.fight.is_some() && self.rules.as_ref().is_some_and(|r| r.unit_aura_for(id).is_some_and(|a| a.2)));
        if let Some(&i) = shield.and_then(|id| self.unit_aura_open.get(&(f[5].to_string(), id))) {
            let rel = self.rel(t);
            let u = &mut self.unit_auras[i];
            let total = u.absorbed.last().map_or(0, |a| a.1) + num(f.get(at + 7)).max(0);
            // um ponto a cada SHIELD_STEP_MS basta para a barra (o escudo leva centenas de acertos por segundo)
            match u.absorbed.last_mut() {
                Some(last) if rel - last.0 < SHIELD_STEP_MS => last.1 = total,
                _ => u.absorbed.push((rel, total)),
            }
        }
        if !self.counting() {
            return;
        }
        let (caster, caster_flags) = (f[at], hex(f[at + 2]));
        let (id, name, amount) = (f[at + 4].parse().unwrap_or(0), f[at + 5], num(f.get(at + 7)));
        if amount <= 0 {
            return;
        }
        let Some(owner) = self.owner_of(caster, caster_flags) else { return };
        let pet = owner != caster;
        let rel = self.rel(t);
        if let Some(fc) = self.fight.as_mut() {
            fc.healing_done(rel, &owner, amount);
            if Self::is_group_player(f[5], hex(f[7])) {
                fc.healing_taken(rel, f[5], amount);
            }
        }
        let cd = self.heal_cds.get(&id).copied();
        let p = self.player(&owner, if pet { "" } else { f[at + 1] });
        p.healing_done += amount;
        add_at(&mut p.healing_timeline, rel, amount);
        spell_acc(&mut p.healing_by_spell, (id, pet), name).amount += amount;
        if let Some(cd) = cd {
            p.cd_heals.entry(((rel.max(0) / 1000) as u32, cd)).or_default().0 += amount;
        }
    }

    fn cast(&mut self, f: &[&str], t: i64, data: &GameData) {
        let adv = advanced_at(f, 12);
        if let Some(adv) = &adv {
            self.track_advanced(adv, f);
        }
        let (src_guid, src_name, src_flags) = (f[1], f[2], hex(f[3]));
        let spell_id: u32 = f.get(9).and_then(|v| v.parse().ok()).unwrap_or(0);
        let spell_name = f.get(10).unwrap_or(&"").to_string();
        let rel = self.rel(t);
        if Self::is_group_player(src_guid, src_flags) {
            // castou depois do Spirit of Redemption: o Restitution a trouxe de volta
            if let Some(end) = self.players.get_mut(src_guid).and_then(|p| p.redeemed_end.take()) {
                self.rezzes.push((end, src_guid.to_string()));
                if let Some(fc) = self.fight.as_mut() {
                    fc.event(end, fight::EV_RESURRECT, src_guid, RESTITUTION, "Restitution", 0, "");
                }
            }
            // morto não casta: o Reincarnation é o player voltando
            if spell_id == REINCARNATION {
                self.rezzes.push((rel, src_guid.to_string()));
            } else {
                self.last_cast.insert(src_guid.to_string(), rel);
            }
        }
        // replay completo: defensivos de raid em área (onde quem usou estava) e o totem deles aparecendo
        if let Some(fc) = self.fight.as_mut() {
            let here = adv.as_ref().filter(|a| a.info_guid == src_guid).map(|a| (a.x, a.y));
            if Self::is_group_player(src_guid, src_flags) {
                let pos = here.or_else(|| self.players.get(src_guid).and_then(|p| p.pos).map(|p| (p.0, p.1)));
                fc.zone_cast(rel, src_guid, spell_id, &spell_name, pos);
                // CC e o portal do warlock (o alvo do cast: o inimigo que levou o stun)
                fc.utility_cast(rel, src_guid, spell_id, &spell_name, pos, f[5]);
            } else if let Some((x, y)) = here {
                fc.zone_unit_pos(src_guid, x, y);
            }
        }

        let counting = self.counting();
        if Self::is_enemy_caster(src_guid, src_flags) {
            if let Some(r) = self.rules.as_mut() {
                r.on_phase_cast(spell_id, rel);
            }
            if !counting {
                return;
            }
            if let Some(r) = self.rules.as_mut() {
                r.on_enemy_cast(spell_id, src_guid, src_name, rel);
                if let Some(a) = adv.as_ref().filter(|a| a.info_guid == src_guid) {
                    let target = self.boss_target.get(src_guid).map(String::as_str);
                    r.on_enemy_cast_at(spell_id, src_guid, npc_id(src_guid), a.x, a.y, a.facing.unwrap_or(f32::NAN), target, rel);
                }
            }
            let facing = adv.as_ref().filter(|a| a.info_guid == src_guid).and_then(|a| a.facing);
            // posição de quem lança na mesma linha (origem da onda de cast, `waves.cast_id`)
            let adv_xy = adv.as_ref().filter(|a| a.info_guid == src_guid).map(|a| (a.x, a.y));
            // só fecha o cast aberto se for o mesmo spell (um instantâneo no meio, ex.: o do add ao ser cortado, não fecha)
            let open = self.open_casts.get(src_guid).copied().filter(|&i| self.boss_casts[i].spell_id == spell_id);
            let i = match open {
                Some(i) => {
                    self.open_casts.remove(src_guid);
                    let c = &mut self.boss_casts[i];
                    c.end = Some(rel);
                    c.facing = facing;
                    c.x = adv_xy.map(|p| p.0);
                    c.y = adv_xy.map(|p| p.1);
                    i
                }
                None => {
                    self.boss_casts.push(BossCast { t: rel, end: None, guid: src_guid.to_string(), spell_id, name: spell_name.clone(), facing, x: adv_xy.map(|p| p.0), y: adv_xy.map(|p| p.1), interrupted: false, interrupted_by: None, slow_pct: None, cone: None, target: None, line: None });
                    self.boss_casts.len() - 1
                }
            };
            if Self::is_group_player(f[5], hex(f[7])) {
                self.boss_casts[i].target = Some(f[5].to_string());
            }
            // frontal em cone: aponta para o alvo do boss (o mais recente, se trocou durante o cast)
            if let Some(cone) = self.rules.as_ref().and_then(|r| r.cone_for(spell_id)) {
                let c = &mut self.boss_casts[i];
                c.cone = Some(cone);
                if let Some(tg) = self.boss_target.get(src_guid).filter(|_| c.target.is_none()) {
                    c.target = Some(tg.clone());
                }
            }
            let e = self.enemy_spells.entry(spell_id).or_default();
            e.name = spell_name;
            e.sources.insert(src_name.to_string());
            e.casts += 1;
            e.cast_times.push(rel);
            return;
        }
        if counting && data.interrupts.contains_key(&spell_id) {
            if let Some(owner) = self.owner_of(src_guid, src_flags) {
                let owner_name = if owner == src_guid { src_name } else { "" };
                let p = self.player(&owner, owner_name);
                p.interrupt_attempts += 1;
                p.interrupt_log.push(InterruptUse { t: rel, spell_id, spell: spell_name.clone(), target_spell_id: None, target_spell: None });
            }
        }
        if !Self::is_group_player(src_guid, src_flags) {
            return;
        }
        if let Some(fc) = self.fight.as_mut() {
            // Reincarnation vale como battle rez no replay: volta vivo (sem fonte: foi ele mesmo)
            let kind = if spell_id == REINCARNATION { fight::EV_RESURRECT } else { fight::EV_CAST };
            fc.event(rel, kind, src_guid, spell_id, &spell_name, 0, if kind == fight::EV_CAST { f[6] } else { "" });
        }
        let consumable = data.consumable(spell_id, &spell_name);
        let defensive = data.defensives.get(&spell_id).filter(|d| d.kind == "personal").map(|d| d.name.clone());
        let cut = self.cutoff_t;
        let p = self.player(src_guid, src_name);
        // o espírito da priest cura, mas ela segue morta até o fim dele
        if let Some(d) = (!p.redeemed).then(|| p.dead_since.take()).flatten() {
            // voltou (battle rez): o tempo morto conta só até o corte
            p.dead_ms += (cut.map_or(rel, |c| rel.min(c)) - d).max(0);
        }
        // mana de quem lançou (o bloco advanced do cast é de quem lança)
        if let Some((0, cur, max)) = adv.as_ref().filter(|a| a.info_guid == src_guid).and_then(|a| a.power) {
            if max > 0 && counting {
                let i = (rel.max(0) / TIMELINE_MS) as usize;
                if p.mana_timeline.len() <= i {
                    p.mana_timeline.resize(i + 1, -1);
                }
                p.mana_timeline[i] = (cur * 100 / max).clamp(0, 100) as i16;
            }
        }
        if counting {
            p.casts.entry(spell_id).or_insert_with(|| (spell_name.clone(), Vec::new())).1.push(rel);
            if let Some(r) = p.rotation.as_mut() {
                r.on_cast(rel, spell_id);
            }
            if let Some(b) = p.bursts.as_mut() {
                b.on_cast(rel, spell_id, &spell_name);
            }
        }
        match consumable {
            Some(Consumable::Healthstone) => p.healthstones.push(rel),
            Some(Consumable::HealthPotion) => p.health_potions.push(rel),
            None => {}
        }
        if let Some(name) = defensive {
            p.defensive_casts.push(SpellUse { spell_id, name: name.clone(), t: rel, source: Some(src_guid.to_string()) });
            push_recap(
                p,
                RecapEntry {
                    t: rel,
                    kind: RecapKind::Buff,
                    spell_id,
                    spell_name: name,
                    source: src_name.to_string(),
                    amount: 0,
                    overkill: 0,
                    absorbed: 0,
                    hp_pct: None,
                    mechanic: None,
                },
            );
        } else if consumable.is_some() {
            let label = f.get(10).unwrap_or(&"").to_string();
            push_recap(
                p,
                RecapEntry {
                    t: rel,
                    kind: RecapKind::Buff,
                    spell_id,
                    spell_name: label,
                    source: src_name.to_string(),
                    amount: 0,
                    overkill: 0,
                    absorbed: 0,
                    hp_pct: None,
                    mechanic: None,
                },
            );
        }
    }

    fn aura(&mut self, f: &[&str], t: i64, data: &GameData) {
        let (dst_guid, dst_name, dst_flags) = (f[5], f[6], hex(f[7]));
        if !Self::is_group_player(dst_guid, dst_flags) {
            return;
        }
        let spell_id: u32 = f.get(9).and_then(|v| v.parse().ok()).unwrap_or(0);
        let applied = f[0] == "SPELL_AURA_APPLIED";
        if spell_id == FEIGN_DEATH {
            self.player(dst_guid, dst_name).feigning = applied;
            return;
        }
        if spell_id == SPIRIT_OF_REDEMPTION {
            let rel = self.rel(t);
            if applied {
                // o golpe que mataria a priest: a morte conta aqui, não no fim do espírito
                if !self.players.get(dst_guid).is_some_and(|p| p.redeemed) {
                    if self.counting() {
                        if let Some(r) = self.rules.as_mut() {
                            r.on_unit_died(dst_guid, rel);
                        }
                    }
                    self.player_died(dst_guid, dst_name, rel);
                }
                let p = self.player(dst_guid, dst_name);
                p.redeemed = true;
                p.redeemed_end = None;
            } else {
                let p = self.player(dst_guid, dst_name);
                if p.redeemed {
                    p.redeemed = false;
                    p.redeemed_end = Some(rel);
                }
            }
            return;
        }
        if !applied {
            return;
        }
        if BLOODLUST.contains(&spell_id) || SATED.contains(&spell_id) || spell_id == POWER_INFUSION {
            let rel = self.rel(t);
            let (name, source) = (f.get(10).map_or("", |v| v.trim_matches('"')).to_string(), f[1].to_string());
            let p = self.player(dst_guid, dst_name);
            let lust = |id: u32| BLOODLUST.contains(&id) || SATED.contains(&id);
            // lust e Sated chegam juntos: um registro por lust
            if !(lust(spell_id) && p.buffs_received.iter().any(|u| lust(u.spell_id) && (rel - u.t).abs() < 2_000)) {
                let (spell_id, name) = if SATED.contains(&spell_id) { (BLOODLUST[0], "Bloodlust".to_string()) } else { (spell_id, name) };
                p.buffs_received.push(SpellUse { spell_id, name, t: rel, source: Some(source) });
            }
            return;
        }
        // defensivos externos/de raid recebidos (Pain Suppression, Ironbark, ...)
        let Some(def) = data.defensives.get(&spell_id).filter(|d| d.kind != "personal") else { return };
        let (name, src_guid, src_name) = (def.name.clone(), f[1].to_string(), f[2].to_string());
        let rel = self.rel(t);
        let p = self.player(dst_guid, dst_name);
        p.externals_received.push(SpellUse { spell_id, name: name.clone(), t: rel, source: Some(src_guid) });
        push_recap(
            p,
            RecapEntry {
                t: rel,
                kind: RecapKind::Buff,
                spell_id,
                spell_name: name,
                source: src_name,
                amount: 0,
                overkill: 0,
                absorbed: 0,
                hp_pct: None,
                mechanic: None,
            },
        );
    }

    fn unit_died(&mut self, f: &[&str], t: i64) {
        let (dst_guid, dst_name, dst_flags) = (f[5], f[6], hex(f[7]));
        // Spirit of Redemption: a morte já contou quando o espírito começou; o UNIT_DIED do fim
        // dele (sem Restitution) é a mesma morte
        let now = self.rel(t);
        if self.players.get_mut(dst_guid).is_some_and(|p| {
            let same = p.redeemed || p.redeemed_end.is_some_and(|e| now - e <= REDEMPTION_GRACE_MS);
            if same {
                p.redeemed = false;
                p.redeemed_end = None;
            }
            same
        }) {
            return;
        }
        if self.counting() {
            let rel = self.rel(t);
            if let Some(r) = self.rules.as_mut() {
                r.on_unit_died(dst_guid, rel);
            }
        }
        // o rastro de qualquer criatura acaba quando ela morre (o add do Coiled Altar morre marcado como
        // amigável, e o rastro dele seguia até o fim do pull)
        if !dst_guid.starts_with("Player-") {
            self.trails.on_enemy_died(dst_guid, self.rel(t));
        }
        // inimigo morto: fecha os DoTs que os players tinham nele
        if Self::is_enemy(dst_guid, dst_flags) {
            let rel = self.rel(t);
            for p in self.players.values_mut() {
                if let Some(r) = p.rotation.as_mut() {
                    r.on_enemy_died(rel, dst_guid);
                }
            }
        }
        if !Self::is_group_player(dst_guid, dst_flags) {
            return;
        }
        // Feign Death não é morte: no log do Midnight a aura nem aparece, só o UNIT_DIED com
        // unconsciousOnDeath = 1 (e o hunter segue castando)
        if f.get(9).is_some_and(|v| v.trim() == "1") || self.players.get(dst_guid).is_some_and(|p| p.feigning) {
            return;
        }
        // morreu de novo depois de voltar sem castar nada: o Restitution já tinha valido
        if let Some(end) = self.players.get_mut(dst_guid).and_then(|p| p.redeemed_end.take()) {
            self.rezzes.push((end, dst_guid.to_string()));
        }
        self.player_died(dst_guid, dst_name, self.rel(t));
    }

    /// Morte de um player do grupo (UNIT_DIED ou o começo do Spirit of Redemption).
    fn player_died(&mut self, dst_guid: &str, dst_name: &str, rel: i64) {
        self.injured.remove(dst_guid);
        if let Some(fc) = self.fight.as_mut() {
            fc.died(dst_guid, rel);
        }
        let order = self.deaths.len() as u32 + 1;
        // depois do corte a morte fica registrada (recap), mas não conta em nada
        let ignored = !self.counting();
        let positions = (!ignored).then(|| self.snapshot(rel));
        let idle_ms = self.last_cast.get(dst_guid).map(|&c| rel - c);
        let p = self.player(dst_guid, dst_name);
        if !ignored {
            p.deaths += 1;
            p.dead_since.get_or_insert(rel);
            if let Some(r) = p.rotation.as_mut() {
                r.on_death(rel);
            }
        }
        let recap: Vec<RecapEntry> = p.recap.iter().filter(|e| rel - e.t <= RECAP_WINDOW_MS).cloned().collect();
        let killing_blow = recap.iter().rev().find(|e| e.kind == RecapKind::Damage).cloned();
        let mut defensives_recent: Vec<SpellUse> = p
            .defensive_casts
            .iter()
            .chain(p.externals_received.iter())
            .filter(|u| u.t <= rel && rel - u.t <= RECENT_DEFENSIVE_MS)
            .cloned()
            .collect();
        defensives_recent.sort_by_key(|u| u.t);
        let casts_before = p.defensive_casts.iter().filter(|u| u.t <= rel).map(|u| (u.spell_id, u.t)).collect();
        let stats = death_stats(p, &recap, rel);
        let death_kind = classify_death(&stats).to_string();
        let mut debuffs: Vec<DeathAura> = p
            .debuffs
            .iter()
            .map(|(id, d)| DeathAura {
                spell_id: *id,
                name: d.name.clone(),
                stacks: d.stacks,
                source: d.source.clone(),
                applied_t: d.applied_t,
                mechanic: None,
                tip: None,
            })
            .collect();
        debuffs.sort_by_key(|d| (d.applied_t, d.spell_id));
        let mut death = Death {
            order,
            guid: dst_guid.to_string(),
            name: p.name.clone(),
            class: None,
            role: None,
            t: rel,
            ignored,
            killing_blow,
            killing_blow_mechanic: None,
            death_kind,
            stats,
            debuffs,
            mechanic_damage: Vec::new(),
            caused_by: None,
            recap,
            defensives_recent,
            defensives_available: Vec::new(),
            used_health_potion: p.health_potions.iter().any(|&x| x <= rel),
            used_healthstone: p.healthstones.iter().any(|&x| x <= rel),
            healthstone_known: false,
            positions,
            replay: None,
            idle_ms,
        };
        p.recap.clear();
        p.debuffs.clear();
        if let Some(r) = self.rules.as_ref() {
            attribute_death(&mut death, r);
        }
        self.deaths.push(PendingDeath { death, casts_before });

        // N-ésima morte: congela as estatísticas daqui em diante
        let counted = self.deaths.iter().filter(|d| !d.death.ignored).count() as u32;
        if !ignored && self.death_cutoff > 0 && counted == self.death_cutoff {
            self.cut_now(rel);
        }
    }

    /// Vida (%) dos bosses da fase em `t`, somada (fase com `hp` na regra): de cada npc, a unidade
    /// vista por último (o Zul'jan da P3 é outra unidade, com outra vida máxima).
    fn phase_hp(&self, t: i64) -> Option<f32> {
        let (_, npcs) = self.rules.as_ref()?.phase_hp_at(t);
        let mut latest: HashMap<u32, (i64, i64, i64, &String)> = HashMap::default();
        for (guid, e) in &self.enemies {
            let Some(n) = npc_id(guid).filter(|n| npcs.contains(n)) else { continue };
            let seen = e.pos.map_or(0, |p| p.2);
            // vistas no mesmo instante: vale o guid maior, não a ordem do HashMap
            if e.max_hp > 0 && latest.get(&n).is_none_or(|l| (seen, guid) > (l.2, l.3)) {
                latest.insert(n, (e.hp, e.max_hp, seen, guid));
            }
        }
        let (hp, max) = latest.values().fold((0, 0), |a, v| (a.0 + v.0, a.1 + v.1));
        if max == 0 {
            // a fase começou e o boss dela ainda não apareceu no log: vida cheia (sem advanced logging, nada)
            return (!npcs.is_empty() && !self.enemies.is_empty()).then_some(100.0);
        }
        Some((hp as f64 / max as f64 * 100.0).clamp(0.0, 100.0) as f32)
    }

    pub fn finish(mut self, end: Option<(&[&str], i64)>, id: usize, data: &GameData) -> FinishedPull {
        let (success, end_ms, incomplete) = match end {
            // ENCOUNTER_END,id,name,difficulty,size,success,fightTime
            Some((f, t)) => (f.get(5) == Some(&"1"), t, false),
            None => (false, self.last_ms, true),
        };
        let duration_ms = (end_ms - self.start_ms).max(1);
        // médias (DPS/HPS) sobre o tempo analisado: até o corte, se houver
        let analyzed_ms = self.cutoff_t.map_or(duration_ms, |c| c.max(1));
        let secs = analyzed_ms as f64 / 1000.0;
        let cutoff = self.cutoff_t;
        let before_cut = |t: i64| cutoff.is_none_or(|c| t <= c);
        let n_secs = (analyzed_ms / 1000) as usize + 1;
        self.snapshot_secs(n_secs);
        let (raid_series, enemy_hits) = raid_series(&self.players, n_secs, data);

        // bosses: inimigos com maior HP máximo (tolerância para lutas de conselho)
        let top_hp = self.enemies.values().map(|e| e.max_hp).max().unwrap_or(0);
        let mut bosses: Vec<BossState> = self
            .enemies
            .iter()
            .filter(|(_, e)| top_hp > 0 && e.max_hp as f64 >= top_hp as f64 * 0.5)
            .map(|(guid, e)| BossState {
                guid: guid.clone(),
                name: e.name.clone(),
                npc_id: npc_id(guid),
                max_hp: e.max_hp,
                hp_pct: Some(if success { 0.0 } else { (e.hp as f32 / e.max_hp as f32 * 100.0).clamp(0.0, 100.0) }),
                hp_pct_at_cutoff: self.hp_at_cutoff.get(guid).copied(),
            })
            .collect();
        bosses.sort_by(|a, b| b.max_hp.cmp(&a.max_hp).then(a.name.cmp(&b.name)).then(a.guid.cmp(&b.guid)));
        bosses.truncate(5);
        let phase_hp_pct = if success { self.phase_hp(duration_ms).map(|_| 0.0) } else { self.phase_hp(duration_ms) };
        let phase_hp_pct_at_cutoff = self.phase_hp_at_cutoff;
        // janela sem leitura repete a anterior (começa cheia)
        let boss_hp_timeline: Vec<u16> = if self.boss_hp_line.iter().all(|&v| v < 0) {
            Vec::new()
        } else {
            let mut last = 1000;
            (0..((analyzed_ms + TIMELINE_MS - 1) / TIMELINE_MS).max(0) as usize)
                .map(|i| {
                    if let Some(&v) = self.boss_hp_line.get(i).filter(|&&v| v >= 0) {
                        last = v as u16;
                    }
                    last
                })
                .collect()
        };
        let phase_count = self.rules.as_ref().map_or(0, |r| r.phase_count()) as u32;

        let mut defensives_by_player: HashMap<String, HashSet<u32>> = HashMap::default();
        let mut healthstone_users = HashSet::default();
        let mut players: Vec<PlayerStats> = Vec::new();
        // leitura da rotação: até o corte de mortes, como o resto das estatísticas
        let mut rotations: HashMap<String, RotationTracker> = self.players.iter_mut().filter_map(|(g, p)| Some((g.clone(), p.rotation.take()?))).collect();
        for (guid, p) in &self.players {
            if p.name.is_empty() {
                continue; // só apareceu no COMBATANT_INFO (fora do grupo ou sem eventos)
            }
            let spec = p.spec_id.and_then(|s| data.specs.get(&s));
            defensives_by_player.insert(guid.clone(), p.defensive_casts.iter().map(|u| u.spell_id).collect());
            if !p.healthstones.is_empty() {
                healthstone_users.insert(guid.clone());
            }
            let mut taken: Vec<AbilityDamage> = p
                .taken
                .iter()
                .map(|((id, source), (name, amount, hits))| AbilityDamage {
                    spell_id: *id,
                    name: name.clone(),
                    source: source.clone(),
                    amount: *amount,
                    hits: *hits,
                })
                .collect();
            taken.sort_by(|a, b| b.amount.cmp(&a.amount).then(a.spell_id.cmp(&b.spell_id)).then(a.source.cmp(&b.source)));
            taken.truncate(15);
            let mut defensives_used: Vec<SpellUse> =
                p.defensive_casts.iter().chain(p.externals_received.iter()).filter(|u| before_cut(u.t)).cloned().collect();
            defensives_used.sort_by_key(|u| u.t);
            let interrupts = p.interrupt_log.iter().filter(|u| u.target_spell_id.is_some()).count() as u32;
            let healer = spec.is_some_and(|s| s.role == "healer");
            players.push(PlayerStats {
                guid: guid.clone(),
                name: p.name.clone(),
                class: spec.map(|s| s.class.clone()),
                spec_id: p.spec_id,
                role: spec.map(|s| s.role.clone()),
                damage_done: p.damage_done,
                dps: p.damage_done as f64 / secs,
                healing_done: p.healing_done,
                hps: p.healing_done as f64 / secs,
                damage_taken: p.damage_taken,
                deaths: p.deaths,
                health_potions: p.health_potions.iter().filter(|&&t| before_cut(t)).count() as u32,
                healthstones: p.healthstones.iter().filter(|&&t| before_cut(t)).count() as u32,
                defensives_used,
                taken_by_ability: taken,
                interrupts,
                interrupt_attempts: p.interrupt_attempts.max(interrupts),
                can_interrupt: p.interrupt_attempts > 0 || p.spec_id.is_some_and(|s| data.spec_can_interrupt(s)),
                interrupt_log: p.interrupt_log.clone(),
                casts: {
                    let guide = p.spec_id.and_then(|s| RotationBook::embedded().get(s));
                    let mut v: Vec<SpellCasts> = p
                        .casts
                        .iter()
                        .map(|(id, (name, times))| SpellCasts { spell_id: *id, name: name.clone(), times: times.clone(), guide: guide.is_some_and(|g| g.in_guide(*id)) })
                        .collect();
                    v.sort_by(|a, b| b.times.len().cmp(&a.times.len()).then(a.spell_id.cmp(&b.spell_id)));
                    v
                },
                damage_by_spell: by_spell(&p.damage_by_spell),
                healing_by_spell: by_spell(&p.healing_by_spell),
                alive_ms: (analyzed_ms - p.dead_ms.min(analyzed_ms) - p.dead_since.map_or(0, |d| (analyzed_ms - d).max(0))).max(0),
                setup: p.setup.clone(),
                buffs_received: p.buffs_received.iter().filter(|u| before_cut(u.t)).cloned().collect(),
                // healer parado só conta com alguém da raid precisando de cura
                rotation: rotations.remove(guid).map(|r| r.finish(analyzed_ms, if healer { &self.injured_secs } else { &self.raid_active })),
                damage_timeline: timeline(&p.damage_timeline, analyzed_ms),
                damage_by_target: by_target(&p.damage_by_target, analyzed_ms),
                healing_timeline: timeline(&p.healing_timeline, analyzed_ms),
                overheal_by_spell: if healer { overheal_list(&p.overheal_by_spell) } else { Vec::new() },
                mana_timeline: if healer { mana_list(&p.mana_timeline, analyzed_ms) } else { Vec::new() },
                move_timeline: timeline(&p.move_timeline, analyzed_ms),
                cd_heals: {
                    let mut v: Vec<(u32, u32, i64, i64)> = p.cd_heals.iter().filter(|(&(sec, _), _)| (sec as usize) < n_secs).map(|(&(sec, cd), &(h, o))| (sec, cd, h, o)).collect();
                    v.sort_unstable();
                    v
                },
                bursts: p.bursts.as_ref().map(|b| b.finish(analyzed_ms)).unwrap_or_default(),
            });
        }
        players.sort_by(|a, b| b.damage_done.cmp(&a.damage_done).then(a.guid.cmp(&b.guid)));

        let mut pending = self.deaths;
        for d in &mut pending {
            if let Some(ps) = players.iter().find(|p| p.guid == d.death.guid) {
                d.death.class = ps.class.clone();
                d.death.role = ps.role.clone();
            }
            if let (Some(r), Some(kb)) = (self.rules.as_ref(), d.death.killing_blow.as_ref()) {
                d.death.killing_blow_mechanic = r.mechanic_for_damage(kb.spell_id).map(|(_, name)| name.to_string());
            }
        }

        let roles: HashMap<String, String> =
            players.iter().filter_map(|p| Some((p.guid.clone(), p.role.clone()?))).collect();
        // melee / ranged da spec (os grupos da atribuição por posição)
        let ranges: HashMap<String, String> =
            players.iter().filter_map(|p| Some((p.guid.clone(), data.specs.get(&p.spec_id?)?.range.clone()))).collect();
        let rules_file = self.rules.as_ref().and_then(|r| r.files.first().cloned());
        let mut ghosts = None;
        let phase_marks = self.rules.as_ref().map(|r| r.phase_marks()).unwrap_or_default();
        // replay completo: orbs e áreas das habilidades
        let full = self.fight.is_some();
        let orbs = self.rules.as_ref().filter(|_| full).and_then(|r| r.orb_tracks(duration_ms));
        let areas = self.rules.as_ref().filter(|_| full).map(|r| r.areas()).unwrap_or_default();
        let rule_spells = self.rules.as_ref().map(|r| r.rule_spells()).unwrap_or_default();
        // soaks: dados de cada mecânica com `soak` (antes de a regra ser consumida)
        let blast_specs = self.rules.as_ref().map(|rules| rules.blast_specs()).unwrap_or_default();
        let soak_meta: HashMap<usize, SoakInfo> = self
            .rules
            .as_ref()
            .map(|r| {
                self.spot_hits
                    .iter()
                    .map(|h| h.3)
                    .collect::<HashSet<usize>>()
                    .into_iter()
                    .filter_map(|i| r.soak_info(i).map(|s| (i, s)))
                    .chain(r.cast_soaks())
                    .collect()
            })
            .unwrap_or_default();
        let replay_npcs: HashSet<u32> = self.rules.as_ref().map(|r| r.replay_npcs().iter().copied().collect()).unwrap_or_default();
        let unit_clears = self.rules.as_ref().map(|r| r.unit_clears().to_vec()).unwrap_or_default();
        let seen_units = self.rules.as_ref().map(|r| r.seen_units().to_vec()).unwrap_or_default();
        let unit_looks = self.rules.as_ref().map(|r| r.unit_looks().to_vec()).unwrap_or_default();
        let pickup_kinds = self.rules.as_ref().map(|r| r.pickup_kinds()).unwrap_or_default();
        let pool_specs = self.rules.as_ref().map(|r| r.pool_specs()).unwrap_or_default();
        let interrupt_casters: Vec<String> = self.rules.as_ref().map(|r| self.boss_casts.iter().filter(|c| r.is_interrupt_cast(c.spell_id)).map(|c| c.guid.clone()).collect()).unwrap_or_default();
        // ondas de cast (`waves.cast_id`): lidas antes de a regra ser consumida
        let cast_wave_infos = self.rules.as_ref().map(|r| r.cast_waves()).unwrap_or_default();
        let mut mechanics = self
            .rules
            .map(|mut r| {
                let deaths: Vec<i64> = pending.iter().map(|d| d.death.t).collect();
                r.close_pull(duration_ms, success, &deaths);
                ghosts = r.ghost_paths();
                r.finish(&roles, &ranges)
            })
            .unwrap_or_default();
        // ondas de cast: direção pelos acertos; o resumo conta o pull inteiro, antes da janela do replay
        let (cast_waves, cast_wave_sums) = build_cast_waves(&self.spot_hits, &cast_wave_infos, &self.boss_casts);
        for m in &mut mechanics {
            if let Some(s) = cast_wave_sums.get(&m.key) {
                m.cast_waves = Some(s.clone());
            }
        }

        // call de wipe: quem morreu parado, todo mundo junto (todas as mortes, mesmo depois do corte);
        // gatilhos: a morte do tank, uma mecânica que matou muita gente, uma falha grave do raid
        let wipe_call = if success {
            None
        } else {
            let infos: Vec<crate::wipecall::DeathInfo> = pending
                .iter()
                .map(|d| crate::wipecall::DeathInfo {
                    t: d.death.t,
                    guid: &d.death.guid,
                    name: &d.death.name,
                    tank: d.death.role.as_deref() == Some("tank"),
                    idle_ms: d.death.idle_ms,
                    killer: d.death.killing_blow.as_ref().map(|k| (k.spell_name.as_str(), k.spell_id)),
                    environment: d.death.killing_blow.as_ref().is_some_and(|k| k.source == ENVIRONMENT),
                })
                .collect();
            let rezzes: Vec<(i64, &str)> = self.rezzes.iter().map(|(t, g)| (*t, g.as_str())).collect();
            let failures: Vec<crate::wipecall::Failure> = mechanics
                .iter()
                .filter(|m| matches!(m.severity.as_str(), "wipe" | "major") && WIPE_CALL_FAILURE_KINDS.contains(&m.kind.as_str()))
                .flat_map(|m| m.events.iter().map(move |e| crate::wipecall::Failure { t: e.t, name: &m.name, spell_id: m.spell_id }))
                .collect();
            crate::wipecall::detect(&infos, players.len(), &rezzes, &failures)
        };
        // o que derrubou a raide: no wipe, as mortes do colapso (até a call de wipe); no kill, o pull todo
        let deaths_view: Vec<&Death> = pending.iter().map(|d| &d.death).filter(|d| !d.ignored).collect();
        let collapse_end = (!success).then(|| collapse_end(&deaths_view, wipe_call.as_ref().map(|c| c.t))).flatten();
        let trigger = pull_trigger(&deaths_view, collapse_end);

        // replays: os segundos antes de cada morte (antes do corte) e de cada falha de mecânica
        for d in pending.iter_mut().filter(|d| !d.death.ignored) {
            d.death.replay = Some(replay::around(d.death.t, replay::DEATH_AFTER_MS, vec![d.death.guid.clone()]));
        }
        for ps in &players {
            self.trails.set_name(&ps.guid, &ps.name);
        }
        // replay completo: o pull inteiro é uma janela só
        let whole = self.fight.is_some().then(|| ReplayRef { t: 0, from: 0, to: duration_ms, focus: Vec::new(), stacks: Vec::new(), marks: Vec::new() });
        let refs: Vec<&ReplayRef> = whole
            .iter()
            .chain(pending.iter().filter_map(|d| d.death.replay.as_ref()))
            .chain(mechanics.iter().flat_map(|m| m.replays.iter().chain(m.pairings.iter().filter_map(|f| f.replay.as_ref()))))
            .collect();
        // quem solta um frontal entra no replay mesmo sem HP de boss (o cone sai dele)
        let mut cone_casters: HashSet<String> = self.boss_casts.iter().filter(|c| c.cone.is_some()).map(|c| c.guid.clone()).collect();
        // unidades das áreas (ex.: os machados) também entram, mesmo sem HP de boss
        // quem solta um cast que tem que ser interrompido (ex.: os adds do Gloombomb) também
        cone_casters.extend(interrupt_casters.iter().cloned());
        // adds marcados na regra (`units` com `replay: true`)
        if !replay_npcs.is_empty() {
            cone_casters.extend(self.trails.guids().filter(|g| npc_id(g).is_some_and(|n| replay_npcs.contains(&n))).cloned());
        }
        let area_npcs: HashSet<u32> = areas.iter().filter_map(|a| a.npc).collect();
        let area_units: HashSet<String> = self.trails.guids().filter(|g| npc_id(g).is_some_and(|n| area_npcs.contains(&n))).cloned().collect();
        cone_casters.extend(area_units.iter().cloned());
        // unidade com aura no mapa (o escudo do add) aparece desde a aura, no primeiro lugar em que o log a
        // viu: enquanto o escudo absorve tudo, o log não dá a posição dela (SPELL_ABSORBED sem o bloco advanced)
        for a in &self.unit_auras {
            self.trails.backfill(&a.guid, a.from, UNIT_BACKFILL_MAX_MS);
        }
        // unidade que o log só posiciona depois (o tumor, no fim do cast): desde a primeira linha que a cita
        for (g, &(n, first, _)) in &self.seen {
            if seen_units.iter().any(|u| u.npc == n && u.from_first_line) {
                self.trails.backfill(g, first, i64::MAX);
            }
        }
        // quantas estão vivas de cada tipo contado
        let unit_counts: Vec<UnitCount> = seen_units
            .iter()
            .filter(|u| u.count)
            .filter_map(|u| {
                let mut ev: Vec<(i64, i32)> = self.seen.values().filter(|s| s.0 == u.npc).flat_map(|s| std::iter::once((s.1, 1)).chain(s.2.map(|d| (d, -1)))).collect();
                if ev.is_empty() {
                    return None;
                }
                ev.sort();
                let mut n = 0i32;
                let mut series: Vec<(i64, u32)> = Vec::new();
                for (t, d) in ev {
                    n += d;
                    match series.last_mut() {
                        Some(last) if last.0 == t => last.1 = n.max(0) as u32,
                        _ => series.push((t, n.max(0) as u32)),
                    }
                }
                Some(UnitCount { npc: u.npc, name: u.name.clone(), series })
            })
            .collect();
        // unidades que o log nunca mata (o orb no chão, o ovo): somem no que vier antes: o soak que as limpa,
        // o fim da vida, a última linha que as cita ou a aura de quem as pegou
        let mut exits: HashMap<String, (Option<i64>, Option<i64>)> = HashMap::default();
        for c in &unit_clears {
            let mut guids: Vec<String> = self.trails.guids().filter(|g| npc_id(g) == Some(c.npc)).cloned().collect();
            guids.sort();
            let picked = c.by_aura.map(|a| match_aura_clears(&a, &guids, &self.aura_gains, &self.last_line, &self.trails)).unwrap_or_default();
            for g in guids {
                let Some((t0, x, y)) = self.trails.first(&g) else { continue };
                let cleared = c.cleared_by.and_then(|(i, r)| {
                    self.spot_hits.iter().filter(|h| h.3 == i && h.0 >= t0 && (h.1 - x).hypot(h.2 - y) <= r + UNIT_CLEAR_SLACK_YD).map(|h| h.0).min()
                });
                let last = c.until_last_line.then(|| self.last_line.get(&g).copied()).flatten();
                let ends = [cleared, c.lifetime_ms.map(|ms| t0 + ms), last, picked.get(&g).copied()];
                if let Some(end) = ends.into_iter().flatten().min() {
                    self.trails.on_enemy_died(&g, end);
                }
                if c.until_last_line || c.by_aura.is_some() {
                    exits.insert(g.clone(), (self.last_line.get(&g).copied(), picked.get(&g).copied()));
                }
            }
        }
        let mut tracks = self.trails.build(&refs, &cone_casters, &area_units);
        if let Some(t) = tracks.as_mut() {
            for u in &mut t.units {
                if let Some(&(last, picked)) = exits.get(&u.guid) {
                    (u.last_line, u.picked_at) = (last, picked);
                }
            }
        }
        if let (Some(t), Some((name, paths))) = (tracks.as_mut(), &ghosts) {
            t.units.extend(replay::ghost_tracks(paths, &refs, name));
        }
        // add que só entra por causa do interrupt (ex.: o Broodling): some logo depois do último cast
        // (cortado ou não), mesmo sem morrer no log
        if let Some(t) = tracks.as_mut() {
            let bosses: HashSet<&str> = self.enemies.iter().filter(|(_, e)| e.max_hp > 0).map(|(g, _)| g.as_str()).collect();
            let top = self.enemies.values().map(|e| e.max_hp).max().unwrap_or(0);
            for g in interrupt_casters.iter().filter(|g| !npc_id(g).is_some_and(|n| replay_npcs.contains(&n))) {
                let big = bosses.contains(g.as_str()) && self.enemies.get(g).is_some_and(|e| e.max_hp as f64 >= top as f64 * 0.3);
                // quem morre no log some na morte (o rastro já acaba ali)
                if big || self.trails.died(g).is_some() {
                    continue;
                }
                let Some(last) = self.boss_casts.iter().filter(|c| &c.guid == g).map(|c| c.end.unwrap_or(c.t)).max() else { continue };
                if let Some(u) = t.units.iter_mut().find(|u| &u.guid == g) {
                    replay::cut_after(u, last + INTERRUPT_ADD_LINGER_MS, t.step_ms);
                }
            }
        }
        let soaks = build_soaks(&self.spot_hits, &soak_meta, &self.boss_casts, &refs, &self.trails);
        // ondas de cast: só as que alguma janela de replay mostra (pelo próprio fim da onda)
        let cast_waves: Vec<WaveView> = cast_waves.into_iter().filter(|w| refs.iter().any(|r| w.from + w.duration_ms >= r.from && w.from <= r.to)).collect();
        let blasts = replay::build_blasts(&soaks, &self.blast_events, &blast_specs, &refs);
        let arena = tracks.as_ref().and_then(|_| self.trails.arena());
        let casts = {
            let bosses: HashSet<&str> = tracks.iter().flat_map(|t| t.units.iter()).filter(|u| u.kind == "enemy").map(|u| u.guid.as_str()).collect();
            let mut per_spell: HashMap<u32, u32> = HashMap::default();
            for c in self.boss_casts.iter().filter(|c| bosses.contains(c.guid.as_str())) {
                *per_spell.entry(c.spell_id).or_default() += 1;
            }
            let max_casts = (duration_ms / CAST_SPAM_MS).max(1) as u32;
            let inside = |c: &BossCast| refs.iter().any(|r| c.end.unwrap_or(c.t) >= r.from && c.t <= r.to);
            self.boss_casts
                .iter()
                .filter(|c| bosses.contains(c.guid.as_str()) && per_spell.get(&c.spell_id).is_some_and(|&n| n <= max_casts) && inside(c))
                .cloned()
                .collect::<Vec<_>>()
        };
        let pools = build_pools(&pool_specs, &self.boss_casts, &phase_marks);
        let ground = {
            let inside = |t: i64| refs.iter().any(|r| t >= r.from - GROUND_BEFORE_MS && t <= r.to);
            let marks: Vec<(i64, i32, i32, usize)> =
                self.ground_marks.iter().filter(|m| inside(m.0)).map(|&(t, x, y, k)| (t, (x * 10.0).round() as i32, (y * 10.0).round() as i32, k)).collect();
            (!marks.is_empty()).then_some(PullGround { kinds: self.ground_kinds, marks })
        };

        let mut enemy_spells: Vec<EnemySpell> = self
            .enemy_spells
            .into_iter()
            .map(|(id, e)| {
                let mut sources: Vec<String> = e.sources.into_iter().collect();
                sources.sort();
                EnemySpell {
                    spell_id: id,
                    name: e.name,
                    sources,
                    casts: e.casts,
                    cast_times: e.cast_times,
                    hits_on_players: e.hits,
                    damage_to_players: e.damage,
                    interrupted: e.interrupted,
                    interruptible: e.interrupted > 0,
                }
            })
            .collect();
        enemy_spells.sort_by(|a, b| b.damage_to_players.cmp(&a.damage_to_players).then(b.casts.cmp(&a.casts)).then(a.spell_id.cmp(&b.spell_id)));

        FinishedPull {
            pull: Pull {
                id,
                encounter_id: self.encounter_id,
                encounter_name: self.encounter_name,
                difficulty_id: self.difficulty_id,
                difficulty_name: crate::data::difficulty_name(self.difficulty_id).to_string(),
                group_size: self.group_size,
                dungeon: crate::data::is_dungeon(self.difficulty_id, self.group_size),
                pull_number: 0,
                pull_number_all: 0,
                start_ms: self.start_ms,
                start_local: self.start_local,
                tz_offset_hours: self.tz_offset_hours,
                duration_ms,
                cutoff_t: self.cutoff_t,
                analyzed_ms,
                success,
                incomplete,
                bosses,
                phase_hp_pct,
                phase_hp_pct_at_cutoff,
                phase_count,
                boss_hp_timeline,
                wipe_call,
                players,
                deaths: Vec::new(),
                enemy_spells,
                rules_file,
                mechanics,
                trigger,
                owner_guid: self.owner,
                tracks,
                ground,
                arena,
                casts,
                log_file: None,
                log_offset: None,
                phase_marks,
                fight: self.fight.take().map(|fc| fc.finish(duration_ms, rule_spells, &replay_npcs, &self.trails)),
                orbs,
                areas,
                soaks,
                blasts,
                markers: std::mem::take(&mut self.markers),
                cast_ms: cast_times(&self.boss_casts),
                pickups: (!self.pickups.is_empty()).then(|| Pickups {
                    kinds: pickup_kinds,
                    items: std::mem::take(&mut self.pickups),
                }),
                pools,
                // as da aura como hoje; as de cast depois
                waves: std::mem::take(&mut self.waves).into_iter().chain(cast_waves).collect(),
                unit_counts,
                unit_looks,
                raid_series,
                enemy_hits,
                unit_auras: {
                    // o que ficou aberto vai até o fim do pull
                    for &i in self.unit_aura_open.values() {
                        self.unit_auras[i].to = duration_ms;
                    }
                    std::mem::take(&mut self.unit_auras)
                },
            },
            pending_deaths: pending,
            defensives_by_player,
            healthstone_users,
        }
    }
}

/// Poças de tamanho conhecido (regra com `pool`): uma por cast, do tamanho daquela vez; com
/// `ends_on_phase_change`, some na troca de fase.
fn build_pools(specs: &[(String, String, u32, crate::rules::PoolSpec)], casts: &[BossCast], phases: &[PhaseMark]) -> Vec<PoolView> {
    let mut out = Vec::new();
    for (key, name, spell_id, spec) in specs {
        for (i, c) in casts.iter().filter(|c| c.spell_id == spec.cast_id).enumerate() {
            let Some(shape) = spec.shapes.get(i).or(spec.shapes.last()) else { continue };
            let from = c.end.unwrap_or(c.t);
            let on = from + (spec.delay_s * 1000.0) as i64;
            let next_phase = phases.iter().map(|p| p.t).find(|&t| t > from).filter(|_| spec.ends_on_phase_change).unwrap_or(i64::MAX);
            let to = (on + (spec.duration_s * 1000.0) as i64).min(next_phase);
            // a fase trocou antes de a poça cair: ela não chega a aparecer
            if to <= on {
                continue;
            }
            out.push(PoolView {
                key: key.clone(),
                name: name.clone(),
                spell_id: *spell_id,
                from,
                on,
                to,
                grow_ms: (spec.grow_s * 1000.0) as i64,
                circles: shape.centers.iter().map(|&(x, y)| (x, y, shape.radius)).collect(),
            });
        }
    }
    out
}

/// Números da janela antes da morte (HP ao longo do tempo, dano e cura recebidos).
fn death_stats(p: &PlayerAcc, recap: &[RecapEntry], death_t: i64) -> DeathStats {
    let window: Vec<&RecapEntry> = recap.iter().filter(|e| death_t - e.t <= DEATH_STATS_MS).collect();
    let damage_taken_10s = window.iter().filter(|e| e.kind == RecapKind::Damage).map(|e| e.amount + e.absorbed).sum();
    let healing_received_10s = window.iter().filter(|e| e.kind == RecapKind::Heal).map(|e| e.amount).sum();
    let hist: Vec<(i64, f32)> = p.hp_hist.iter().copied().filter(|&(t, _)| t <= death_t).collect();

    // tempo contínuo abaixo de 50% até a morte
    let below_half_ms = (!hist.is_empty()).then(|| match hist.iter().rposition(|&(_, v)| v >= 50.0) {
        Some(i) => hist.get(i + 1).map_or(0, |&(t, _)| death_t - t),
        None => death_t - hist[0].0, // o histórico todo já estava abaixo de 50%
    });
    // maior HP nos 3s finais, incluindo o HP com que o player entrou na janela
    let start = death_t - 3_000;
    let entering = hist.iter().rev().find(|&&(t, _)| t < start).map(|&(_, v)| v);
    let max_hp_pct_last_3s = hist
        .iter()
        .filter(|&&(t, _)| t >= start)
        .map(|&(_, v)| v)
        .chain(entering)
        .reduce(f32::max);
    let healing_pct_of_max_10s = p.max_hp.filter(|&m| m > 0).map(|m| healing_received_10s as f32 / m as f32 * 100.0);
    DeathStats {
        max_hp: p.max_hp,
        below_half_ms,
        max_hp_pct_last_3s,
        damage_taken_10s,
        healing_received_10s,
        healing_pct_of_max_10s,
        underhealed: healing_pct_of_max_10s.is_some_and(|v| v < 25.0),
    }
}

/// spike: saiu de >= 60% para 0 em até 3s. slow: >= 6s abaixo de 50% antes de morrer.
fn classify_death(s: &DeathStats) -> &'static str {
    match (s.max_hp_pct_last_3s, s.below_half_ms) {
        (Some(hp), _) if hp >= 60.0 => "spike",
        (_, Some(ms)) if ms >= 6_000 => "slow",
        (None, None) => "unknown",
        _ => "normal",
    }
}

/// Liga a morte às mecânicas com falha cujo dano aparece no recap.
fn attribute_death(d: &mut Death, rules: &RuleTracker) {
    for e in d.recap.iter_mut().filter(|e| e.kind == RecapKind::Damage) {
        e.mechanic = rules.mechanic_for_damage(e.spell_id).map(|(k, _)| k.to_string());
    }
    if let Some(kb) = d.killing_blow.as_mut() {
        kb.mechanic = rules.mechanic_for_damage(kb.spell_id).map(|(k, _)| k.to_string());
    }
    let dmg = |e: &RecapEntry| e.amount + e.absorbed;
    let total: i64 = d.recap.iter().filter(|e| e.kind == RecapKind::Damage).map(dmg).sum();
    let mut by_mech: Vec<(String, String, i64)> = Vec::new();
    for e in d.recap.iter().filter(|e| e.kind == RecapKind::Damage) {
        if let Some((key, name)) = rules.failure_mechanic(e.spell_id, dmg(e)) {
            match by_mech.iter_mut().find(|m| m.0 == key) {
                Some(m) => m.2 += dmg(e),
                None => by_mech.push((key.to_string(), name.to_string(), dmg(e))),
            }
        }
    }
    by_mech.sort_by_key(|m| std::cmp::Reverse(m.2));
    d.mechanic_damage = by_mech
        .into_iter()
        .map(|(key, name, amount)| MechanicShare {
            fail_t: rules.last_failure_before(&key, d.t),
            pct: if total > 0 { amount as f32 / total as f32 * 100.0 } else { 0.0 },
            key,
            name,
            amount,
        })
        .collect();
    let kb_mech = d.killing_blow.as_ref().and_then(|kb| rules.failure_mechanic(kb.spell_id, dmg(kb))).map(|(k, _)| k.to_string());
    for a in &mut d.debuffs {
        if let Some((name, tip)) = rules.aura_mechanic(a.spell_id) {
            a.mechanic = Some(name.to_string());
            a.tip = (!tip.is_empty()).then(|| tip.clone());
        }
    }
    d.caused_by = match kb_mech {
        Some(k) => d.mechanic_damage.iter().find(|m| m.key == k).cloned(),
        None => d.mechanic_damage.first().filter(|m| m.pct >= CAUSE_MIN_PCT).cloned(),
    };
}

/// Efeitos que aumentam o tempo de cast do alvo, em % (Wowhead): Curse of Tongues e Curse of the Satyr
/// (warlock, +30%), Numbing Poison (rogue, -15% de velocidade de cast).
const CAST_SLOWS: [(u32, u8); 3] = [(1714, 30), (442804, 30), (5760, 18)];

/// Tempo de cast de cada spell: a mediana dos casts que terminaram (começo do cast até o fim, sem os
/// cortados e sem os instantâneos).
fn cast_times(casts: &[BossCast]) -> std::collections::BTreeMap<u32, i64> {
    let mut by: HashMap<u32, Vec<i64>> = HashMap::default();
    for c in casts.iter().filter(|c| !c.interrupted) {
        if let Some(end) = c.end.filter(|&e| e - c.t >= MIN_CAST_MS) {
            // com curse, o cast terminou mais devagar: volta ao tempo base
            let slow = 1.0 + c.slow_pct.unwrap_or(0) as f64 / 100.0;
            by.entry(c.spell_id).or_default().push(((end - c.t) as f64 / slow).round() as i64);
        }
    }
    by.into_iter().map(|(s, mut v)| (s, median(&mut v))).collect()
}

fn median(v: &mut [i64]) -> i64 {
    v.sort_unstable();
    v[v.len() / 2]
}

/// Cast mais curto que isso é instantâneo (o começo e o fim no mesmo instante).
const MIN_CAST_MS: i64 = 200;

/// Acertos do mesmo soak: até isto depois do primeiro, e até tantos raios do centro.
const SOAK_HIT_WINDOW_MS: i64 = 600;
const SOAK_JOIN_RADII: f32 = 1.6;
/// Soak na frente de quem lança: quem tomou o acerto a até isto além do raio conta como dentro
/// (a direção do boss no log e a posição do player têm ~1-2 jd de folga).
const SOAK_AHEAD_SLACK_YD: f32 = 3.0;
/// Sem cast que anuncie, o círculo aparece isto antes de cair.
const SOAK_LEAD_MS: i64 = 3_000;
/// Unidade com aura no mapa: aparece desde a aura no primeiro lugar conhecido, se ele vem até isto depois
/// (o Shrouded Venom do Vashnik só ganha posição ~4s depois de nascer, quando o escudo cai).
const UNIT_BACKFILL_MAX_MS: i64 = 10_000;
/// Unidade limpa por um soak (`cleared_by`): quem pegou estava a até o raio do soak mais isto dela (o
/// player encosta na borda do orb; 99% a até 8 jd de um orb de 5 jd no Twin Fangs).
const UNIT_CLEAR_SLACK_YD: f32 = 3.0;

/// Idade máxima da posição do player que ganhou a aura de `cleared_by_aura` (no WCL a posição é esparsa).
const AURA_CLEAR_POS_MAX_AGE_MS: i64 = 3_000;

/// Quem cada aura de `cleared_by_aura` tirou do mapa: a aura não diz qual unidade foi pega, então vale a
/// unidade mais perto do player (até `radius`) cuja última linha vem até `within_ms` depois da aura. As
/// auras vão por ordem de tempo e cada uma tira uma unidade só; uma unidade sai por uma aura só.
fn match_aura_clears(a: &AuraClear, guids: &[String], gains: &[(i64, u32, f32, f32)], last_line: &HashMap<String, i64>, trails: &Trails) -> HashMap<String, i64> {
    let mut out: HashMap<String, i64> = HashMap::default();
    let mut gains: Vec<&(i64, u32, f32, f32)> = gains.iter().filter(|g| g.1 == a.aura).collect();
    gains.sort_by_key(|g| g.0);
    for &&(t, _, px, py) in &gains {
        let best = guids
            .iter()
            .filter(|g| !out.contains_key(*g))
            .filter(|g| last_line.get(*g).is_some_and(|&l| l >= t && l - t <= a.within_ms))
            .filter_map(|g| trails.position_at(g, t, i64::MAX).map(|(x, y)| (g, (x - px).hypot(y - py))))
            .filter(|&(_, d)| d <= a.radius)
            .min_by(|x, y| x.1.total_cmp(&y.1));
        if let Some((g, _)) = best {
            out.insert(g.clone(), t);
        }
    }
    out
}
/// O cast que anuncia o soak vem até isto antes dele cair (o Malignant Catalyst: 5s de cast e os
/// círculos ~7s depois do fim).
const SOAK_CAST_MAX_MS: i64 = 15_000;
/// Add de interrupt fica no mapa até isto depois do último cast.
const INTERRUPT_ADD_LINGER_MS: i64 = 1_000;

// Ondas de cast (`waves.cast_id`), medidas na cauda da Ula'tek (audit, 2026-11-12; reports kW7y, BPR9,
// pRJD, DVYR e JwC1): ver docs/designs/replay-cast-waves.md.
/// Folga entre a distância do acerto até a origem e `start + speed × tempo` (erro da frente: p5 −6,5,
/// p95 +4,0 jd).
const CAST_WAVE_TOL_YD: f32 = 7.0;
/// Vão de ângulo que separa dois grupos de acertos do mesmo cast (vãos entre vizinhos quase todos < 3°,
/// quebra entre 5° e 8°).
const CAST_WAVE_SPREAD_DEG: f32 = 6.0;
/// O segundo melhor cast tem de ser pior por isto para o acerto não ser ambíguo (casts em par no mesmo
/// instante: 75 dos 112 acertos que cabem nos dois ficam abaixo de 3 jd de diferença).
const CAST_WAVE_AMBIGUOUS_YD: f32 = 3.0;
/// A onda anda até o acerto mais distante do cast mais isto ("dentro e sem tomar": 60% tomam com o
/// corte, 50% sem).
const CAST_WAVE_REACH_YD: f32 = 5.0;

/// Separa ângulos (radianos) em grupos onde o vão passa de `gap`, contando a volta de ±π: começa depois
/// do maior vão. Devolve os índices de cada grupo.
fn angle_groups(angles: &[f32], gap: f32) -> Vec<Vec<usize>> {
    let mut order: Vec<usize> = (0..angles.len()).collect();
    order.sort_by(|&a, &b| angles[a].total_cmp(&angles[b]));
    let n = order.len();
    if n == 0 {
        return Vec::new();
    }
    // vão depois de cada posição (o último fecha a volta, +2π)
    let gap_after = |k: usize| {
        let (a, b) = (angles[order[k]], angles[order[(k + 1) % n]]);
        if k + 1 == n { b + std::f32::consts::TAU - a } else { b - a }
    };
    let widest = (0..n).max_by(|&a, &b| gap_after(a).total_cmp(&gap_after(b))).unwrap_or(n - 1);
    let mut groups: Vec<Vec<usize>> = Vec::new();
    for s in 0..n {
        let k = (widest + 1 + s) % n;
        let new_group = s == 0 || gap_after((k + n - 1) % n) > gap;
        if new_group {
            groups.push(Vec::new());
        }
        if let Some(g) = groups.last_mut() {
            g.push(order[k]);
        }
    }
    groups
}

/// Média circular de ângulos (radianos).
fn circular_mean(angles: impl Iterator<Item = f32>) -> f32 {
    let (s, c) = angles.fold((0.0f32, 0.0f32), |(s, c), a| (s + a.sin(), c + a.cos()));
    s.atan2(c)
}

/// Distância entre dois ângulos (radianos, 0..π).
fn angle_dist(a: f32, b: f32) -> f32 {
    (a - b).sin().atan2((a - b).cos()).abs()
}

/// Ondas de cast (`waves.cast_id`): para cada cast, os acertos que batem com a frente viram grupos por
/// ângulo, e cada grupo vira uma direção (inferida). Devolve as ondas de todos os casts (a janela do
/// replay fica com quem chama) e o resumo de cada mecânica, contado no pull inteiro.
fn build_cast_waves(hits: &[(i64, f32, f32, usize, String)], infos: &[CastWaveInfo], casts: &[BossCast]) -> (Vec<WaveView>, HashMap<String, CastWaveSummary>) {
    let mut views = Vec::new();
    let mut sums = HashMap::default();
    let spread = CAST_WAVE_SPREAD_DEG.to_radians();
    for info in infos {
        let mut sum = CastWaveSummary::default();
        // 1. casts com posição no fim do cast
        let mut origins: Vec<(&BossCast, i64, f32, f32)> = Vec::new();
        for c in casts.iter().filter(|c| c.spell_id == info.cast_id && !c.interrupted) {
            sum.casts += 1;
            match (c.x, c.y) {
                (Some(x), Some(y)) => origins.push((c, c.end.unwrap_or(c.t), x, y)),
                _ => sum.no_pos += 1,
            }
        }
        let max_ms = (info.duration_s * 1000.0) as i64;
        // (hora, x, y, player) e o erro da frente em cada cast candidato
        struct Hit<'a> {
            x: f32,
            y: f32,
            guid: &'a str,
            err: f32,
        }
        /// acerto que cabe em mais de um cast: os candidatos (cast, erro) a menos da margem do melhor
        struct Ambiguous<'a> {
            x: f32,
            y: f32,
            guid: &'a str,
            cand: Vec<(usize, f32)>,
        }
        let mut clear: Vec<Vec<Hit>> = (0..origins.len()).map(|_| Vec::new()).collect();
        let mut ambiguous: Vec<Ambiguous> = Vec::new();
        for h in hits.iter().filter(|h| h.3 == info.index) {
            // 2. candidatos
            let mut cand: Vec<(usize, f32)> = origins
                .iter()
                .enumerate()
                .filter(|(_, o)| (0..=max_ms).contains(&(h.0 - o.1)))
                .map(|(i, o)| (i, (info.start + info.speed * (h.0 - o.1) as f32 / 1000.0 - (h.1 - o.2).hypot(h.2 - o.3)).abs()))
                .filter(|(_, e)| *e <= CAST_WAVE_TOL_YD)
                .collect();
            if cand.is_empty() {
                sum.unassigned += 1;
                continue;
            }
            sum.hits += 1;
            cand.sort_by(|a, b| a.1.total_cmp(&b.1));
            // 3. acerto claro
            if cand.len() == 1 || cand[1].1 - cand[0].1 >= CAST_WAVE_AMBIGUOUS_YD {
                clear[cand[0].0].push(Hit { x: h.1, y: h.2, guid: &h.4, err: cand[0].1 });
            } else {
                let best = cand[0].1;
                cand.retain(|c| c.1 - best < CAST_WAVE_AMBIGUOUS_YD);
                ambiguous.push(Ambiguous { x: h.1, y: h.2, guid: &h.4, cand });
            }
        }
        // 4. grupos dos acertos claros, com a média de cada um (fixa no passo 5)
        let angle_of = |i: usize, x: f32, y: f32| (y - origins[i].3).atan2(x - origins[i].2);
        let mut groups: Vec<Vec<Vec<Hit>>> = Vec::new();
        let mut means: Vec<Vec<f32>> = Vec::new();
        for (i, hs) in clear.into_iter().enumerate() {
            let angles: Vec<f32> = hs.iter().map(|h| angle_of(i, h.x, h.y)).collect();
            let idx = angle_groups(&angles, spread);
            means.push(idx.iter().map(|g| circular_mean(g.iter().map(|&k| angles[k]))).collect());
            let mut slots: Vec<Option<Hit>> = hs.into_iter().map(Some).collect();
            groups.push(idx.iter().map(|g| g.iter().filter_map(|&k| slots[k].take()).collect()).collect());
        }
        // 5. ambíguo: entra se só um candidato tem grupo a até `spread`
        for Ambiguous { x, y, guid, cand } in ambiguous {
            let fits: Vec<(usize, usize, f32)> = cand
                .iter()
                .filter_map(|&(i, err)| {
                    let a = angle_of(i, x, y);
                    let (g, d) = means[i].iter().enumerate().map(|(g, &m)| (g, angle_dist(a, m))).min_by(|a, b| a.1.total_cmp(&b.1))?;
                    (d <= spread).then_some((i, g, err))
                })
                .collect();
            match fits.as_slice() {
                [(i, g, err)] => groups[*i][*g].push(Hit { x, y, guid, err: *err }),
                _ => sum.ambiguous += 1,
            }
        }
        // 6. uma por player por cast (o de menor erro), e a onda
        for (i, gs) in groups.into_iter().enumerate() {
            let mut best: HashMap<&str, f32> = HashMap::default();
            for h in gs.iter().flatten() {
                let e = best.entry(h.guid).or_insert(h.err);
                *e = e.min(h.err);
            }
            let mut kept: HashSet<&str> = HashSet::default();
            let (c, at, x0, y0) = origins[i];
            let mut angles = Vec::new();
            let mut reach = 0.0f32;
            for g in &gs {
                let mine: Vec<&Hit> = g.iter().filter(|h| best.get(h.guid) == Some(&h.err) && kept.insert(h.guid)).collect();
                if mine.is_empty() {
                    continue;
                }
                angles.push(circular_mean(mine.iter().map(|h| (h.y - y0).atan2(h.x - x0))));
                reach = mine.iter().map(|h| (h.x - x0).hypot(h.y - y0)).fold(reach, f32::max);
            }
            let dropped = gs.iter().map(Vec::len).sum::<usize>() - kept.len();
            sum.hits -= dropped as u32;
            if angles.is_empty() {
                sum.no_hits += 1;
                continue;
            }
            sum.drawn += 1;
            let duration_ms = (((reach + CAST_WAVE_REACH_YD - info.start) / info.speed.max(0.1)) * 1000.0) as i64;
            views.push(WaveView {
                key: info.key.clone(),
                name: info.name.clone(),
                spell_id: info.spell_id,
                guid: c.guid.clone(),
                from: at,
                at,
                x: x0,
                y: y0,
                angles,
                start: info.start,
                speed: info.speed,
                width: info.width,
                duration_ms: duration_ms.clamp(0, max_ms),
                inferred: true,
            });
        }
        sums.insert(info.key.clone(), sum);
    }
    (views, sums)
}

/// Soaks do pull: os acertos da mesma mecânica no mesmo instante, juntados por perto (vários círculos
/// ao mesmo tempo viram vários soaks); o centro é o meio de quem entrou. Só os que algum replay mostra.
fn build_soaks(hits: &[(i64, f32, f32, usize, String)], meta: &HashMap<usize, SoakInfo>, casts: &[BossCast], refs: &[&ReplayRef], trails: &Trails) -> Vec<SoakView> {
    let mut out = Vec::new();
    let mut by_mech: std::collections::BTreeMap<usize, Vec<(i64, f32, f32, &str)>> = Default::default();
    for (t, x, y, i, g) in hits {
        by_mech.entry(*i).or_default().push((*t, *x, *y, g.as_str()));
    }
    // soak na frente de quem lança: um círculo por cast, onde a direção dele aponta no fim do cast
    for (&i, m) in meta.iter().filter(|(_, m)| m.ahead.is_some()) {
        let (Some(id), Some(ahead)) = (m.cast_id, m.ahead) else { continue };
        for cast in casts.iter().filter(|c| c.spell_id == id && !c.interrupted) {
            let at = cast.end.unwrap_or(cast.t);
            let (Some(face), Some((bx, by))) = (cast.facing, trails.position_at(&cast.guid, at, GROUND_POS_MAX_AGE_MS)) else { continue };
            let (x, y) = (bx + ahead * face.cos(), by + ahead * face.sin());
            let inside: HashSet<&str> = hits.iter().filter(|h| h.3 == i && (h.0 - at).abs() <= SOAK_HIT_WINDOW_MS && (h.1 - x).hypot(h.2 - y) <= m.radius + SOAK_AHEAD_SLACK_YD).map(|h| h.4.as_str()).collect();
            if refs.iter().any(|r| at + 12_000 >= r.from && cast.t <= r.to) {
                out.push(SoakView { key: m.key.clone(), name: m.name.clone(), spell_id: m.spell_id, from: cast.t, at, x, y, radius: m.radius, needs: m.players, hit: inside.len() as u32, caster: Some(cast.guid.clone()) });
            }
        }
    }
    for (i, mut hs) in by_mech {
        let Some(m) = meta.get(&i).filter(|m| m.ahead.is_none()) else { continue };
        let radius = m.radius;
        hs.sort_by_key(|h| h.0);
        let mut k = 0;
        // vários impactos do mesmo cast (o boss salta de novo): o próximo aparece quando o anterior cai
        let mut prev_at = i64::MIN;
        while k < hs.len() {
            let t0 = hs[k].0;
            let end = hs[k..].iter().position(|h| h.0 - t0 > SOAK_HIT_WINDOW_MS).map_or(hs.len(), |p| k + p);
            // círculos do mesmo instante: junta cada acerto ao centro mais perto (ou abre outro)
            // cada player conta uma vez (dois ticks, ou dois spells do mesmo soak)
            let mut seen: HashSet<&str> = HashSet::default();
            let mut groups: Vec<(f32, f32, u32)> = Vec::new();
            for &(_, x, y, g) in &hs[k..end] {
                if !seen.insert(g) {
                    continue;
                }
                match groups.iter_mut().find(|g| (g.0 / g.2 as f32 - x).hypot(g.1 / g.2 as f32 - y) <= radius * SOAK_JOIN_RADII) {
                    Some(g) => {
                        g.0 += x;
                        g.1 += y;
                        g.2 += 1;
                    }
                    None => groups.push((x, y, 1)),
                }
            }
            let cast = m.cast_id.and_then(|id| {
                casts.iter().filter(|cast| cast.spell_id == id && !cast.interrupted && cast.t <= t0 && t0 - cast.t <= SOAK_CAST_MAX_MS && cast.end.is_some_and(|end| end <= t0)).max_by_key(|cast| cast.t)
            });
            let center = cast
                .and_then(|cast| trails.position_at(cast.target.as_deref()?, cast.end?, GROUND_POS_MAX_AGE_MS))
                .filter(|&(x, y)| hs[k..end].iter().all(|hit| (hit.1 - x).hypot(hit.2 - y) <= radius + 1.5));
            if let Some((x, y)) = center {
                groups = vec![(x * seen.len() as f32, y * seen.len() as f32, seen.len() as u32)];
            }
            let from = cast.map_or(t0 - SOAK_LEAD_MS, |cast| cast.t).max(prev_at);
            prev_at = t0;
            if refs.iter().any(|r| t0 + 12_000 >= r.from && from <= r.to) {
                for (sx, sy, n) in groups {
                    out.push(SoakView { key: m.key.clone(), name: m.name.clone(), spell_id: m.spell_id, from, at: t0, x: sx / n as f32, y: sy / n as f32, radius, needs: m.players, hit: n, caster: cast.map(|cast| cast.guid.clone()) });
                }
            }
            k = end;
        }
    }
    out.sort_by(|a, b| a.at.cmp(&b.at).then_with(|| a.key.cmp(&b.key)));
    out
}

/// O colapso do wipe vai de COLLAPSE_BEFORE_MS antes do fim até COLLAPSE_AFTER_MS depois (quem morre parado
/// logo depois da call ainda é do colapso: o wipe em massa do Serpent's Bite mata 18 em 5 s).
const COLLAPSE_BEFORE_MS: i64 = 30_000;
const COLLAPSE_AFTER_MS: i64 = 5_000;

/// Fim do wipe para achar o colapso: a call de wipe (quando o grupo parou de jogar), mas nunca depois da
/// última morte contada (com o corte de N mortes, o colapso é o das mortes que contam).
fn collapse_end(deaths: &[&Death], call: Option<i64>) -> Option<i64> {
    let last = deaths.iter().map(|d| d.t).max()?;
    Some(call.map_or(last, |c| c.min(last)))
}

/// Mecânica que puxou as mortes: a mais cedo entre as que causaram 2+ mortes; senão, a causa da primeira
/// morte. No wipe (`collapse_end`), só contam as mortes do colapso: duas mortes por uma onda aos 2 min não
/// são o gatilho de um wipe aos 9 min (sem causa conhecida no colapso, não há gatilho).
fn pull_trigger(deaths: &[&Death], collapse_end: Option<i64>) -> Option<PullTrigger> {
    let deaths: Vec<&Death> = match collapse_end {
        Some(end) => deaths.iter().copied().filter(|d| d.t >= end - COLLAPSE_BEFORE_MS && d.t <= end + COLLAPSE_AFTER_MS).collect(),
        None => deaths.to_vec(),
    };
    let mut groups: Vec<PullTrigger> = Vec::new();
    for d in &deaths {
        let Some(c) = &d.caused_by else { continue };
        let t = c.fail_t.unwrap_or(d.t);
        match groups.iter_mut().find(|g| g.key == c.key) {
            Some(g) => {
                g.deaths += 1;
                g.t = g.t.min(t);
            }
            None => groups.push(PullTrigger { key: c.key.clone(), name: c.name.clone(), t, deaths: 1 }),
        }
    }
    let first_death = deaths.iter().min_by_key(|d| d.t)?;
    groups
        .iter()
        .filter(|g| g.deaths >= 2)
        .min_by_key(|g| g.t)
        .cloned()
        .or_else(|| {
            let c = first_death.caused_by.as_ref()?;
            groups.iter().find(|g| g.key == c.key).cloned()
        })
}

/// Adiciona ao recap; sem HP no evento, usa o último HP conhecido do player.
fn push_recap(p: &mut PlayerAcc, mut e: RecapEntry) {
    if e.hp_pct.is_none() {
        e.hp_pct = p.last_hp_pct;
    }
    let t = e.t;
    p.recap.push_back(e);
    while p.recap.len() > MAX_RECAP_ENTRIES || p.recap.front().is_some_and(|f| t - f.t > RECAP_WINDOW_MS) {
        p.recap.pop_front();
    }
}

/// Pós-processamento com visão do log inteiro: numeração dos pulls por boss e
/// "defensivos disponíveis" (só conta defensivos que o player usou em algum pull).
/// Wipes mais curtos que isso são descartados (pull falso, reset, pull de posicionamento).
pub const MIN_PULL_MS: i64 = 30_000;

/// Pós-processamento com visão do log inteiro. Devolve os pulls e quantos wipes curtos
/// foram descartados.
pub(crate) fn finalize(mut finished: Vec<FinishedPull>, data: &GameData) -> (Vec<Pull>, u32) {
    // numeração com todos os pulls (igual à do Warcraft Logs), antes de descartar os curtos
    let mut all: HashMap<(u32, u32), u32> = HashMap::default();
    for fp in &mut finished {
        let c = all.entry((fp.pull.encounter_id, fp.pull.difficulty_id)).or_insert(0);
        *c += 1;
        fp.pull.pull_number_all = *c;
    }
    let total = finished.len();
    let finished: Vec<FinishedPull> =
        finished.into_iter().filter(|fp| fp.pull.success || fp.pull.duration_ms >= MIN_PULL_MS).collect();
    let ignored = (total - finished.len()) as u32;

    let mut known: HashMap<String, HashSet<u32>> = HashMap::default();
    let mut hs_known: HashSet<String> = HashSet::default();
    // casts inimigos cortados em algum pull = interrompíveis; players que tentaram cortar algo
    let mut interruptible: HashSet<u32> = HashSet::default();
    let mut kickers: HashSet<String> = HashSet::default();
    for fp in &finished {
        for (guid, set) in &fp.defensives_by_player {
            known.entry(guid.clone()).or_default().extend(set.iter().copied());
        }
        hs_known.extend(fp.healthstone_users.iter().cloned());
        interruptible.extend(fp.pull.enemy_spells.iter().filter(|e| e.interrupted > 0).map(|e| e.spell_id));
        kickers.extend(fp.pull.players.iter().filter(|p| p.interrupt_attempts > 0).map(|p| p.guid.clone()));
    }

    // tempo de cast de cada spell no log inteiro (o mesmo add castando em vários pulls)
    let mut durations: HashMap<u32, Vec<i64>> = HashMap::default();
    for fp in &finished {
        for (&spell, &ms) in &fp.pull.cast_ms {
            durations.entry(spell).or_default().push(ms);
        }
    }
    let cast_ms: std::collections::BTreeMap<u32, i64> = durations.into_iter().map(|(s, mut v)| (s, median(&mut v))).collect();

    let mut counters: HashMap<(u32, u32), u32> = HashMap::default();
    let pulls = finished
        .into_iter()
        .enumerate()
        .map(|(idx, fp)| {
            let mut pull = fp.pull;
            pull.id = idx;
            pull.cast_ms = cast_ms.clone();
            for e in &mut pull.enemy_spells {
                e.interruptible = interruptible.contains(&e.spell_id);
            }
            for p in &mut pull.players {
                p.can_interrupt |= kickers.contains(&p.guid);
            }
            let c = counters.entry((pull.encounter_id, pull.difficulty_id)).or_insert(0);
            *c += 1;
            pull.pull_number = *c;
            pull.deaths = fp
                .pending_deaths
                .into_iter()
                .map(|pd| {
                    let mut d = pd.death;
                    d.healthstone_known = hs_known.contains(&d.guid);
                    let mut available: Vec<AvailableSpell> = known
                        .get(&d.guid)
                        .into_iter()
                        .flatten()
                        .filter_map(|id| data.defensives.get(id))
                        .filter(|def| {
                            let last = pd.casts_before.iter().filter(|(sid, _)| *sid == def.id).map(|(_, t)| *t).max();
                            match last {
                                None => true,
                                Some(t) => d.t - t >= def.cd as i64 * 1000,
                            }
                        })
                        .map(|def| AvailableSpell { spell_id: def.id, name: def.name.clone(), kind: def.kind.clone() })
                        .collect();
                    available.sort_by(|a, b| a.name.cmp(&b.name).then(a.spell_id.cmp(&b.spell_id)));
                    d.defensives_available = available;
                    d
                })
                .collect();
            pull
        })
        .collect();
    (pulls, ignored)
}

#[cfg(test)]
mod tests {

    #[test]
    fn damage_by_target_keeps_the_cutoff_and_sorts_by_total() {
        let mut m = HashMap::default();
        m.insert("Add".to_string(), vec![5, 5, 0, 7, 0, 0]);
        m.insert("Boss".to_string(), vec![100, 0, 0]);
        m.insert("Nada".to_string(), vec![0, 0]);
        // corte aos 3 s: o segundo 3 (7 no Add) fica de fora; zeros do fim saem; sem dano, sem alvo
        let v = by_target(&m, 3_000);
        assert_eq!(v.iter().map(|t| t.target.as_str()).collect::<Vec<_>>(), ["Boss", "Add"]);
        assert_eq!(v[0].per_sec, [100]);
        assert_eq!(v[1].per_sec, [5, 5]);
    }

    use super::*;
    use crate::tokenizer::split_fields;

    fn wave_info() -> CastWaveInfo {
        CastWaveInfo { index: 0, key: "wave".into(), name: "Wave".into(), spell_id: 80, cast_id: 2, start: 0.0, speed: 13.5, width: 6.0, duration_s: 7.0 }
    }

    /// Cast da onda que termina em `end`, lançado de (x, y) (`None` = sem posição na linha).
    fn wave_cast(end: i64, pos: Option<(f32, f32)>) -> BossCast {
        BossCast {
            t: end - 2_400, end: Some(end), guid: format!("Tail-{end}-{pos:?}"), spell_id: 2, name: "Wave".into(),
            facing: None, x: pos.map(|p| p.0), y: pos.map(|p| p.1), interrupted: false, interrupted_by: None, slow_pct: None, cone: None, target: None, line: None,
        }
    }

    /// Acerto de `who` a `d` jardas de (x0, y0) no ângulo `deg`, na hora em que a frente (13,5 jd/s) passa.
    fn wave_hit(at: i64, (x0, y0): (f32, f32), deg: f32, d: f32, who: &str) -> (i64, f32, f32, usize, String) {
        let a = deg.to_radians();
        (at + (d / 13.5 * 1000.0) as i64, x0 + d * a.cos(), y0 + d * a.sin(), 0, who.to_string())
    }

    #[test]
    fn cast_wave_goes_toward_the_hits_and_stops_after_the_farthest() {
        let hits = vec![wave_hit(1_000, (0.0, 0.0), 30.0, 40.0, "A"), wave_hit(1_000, (0.0, 0.0), 30.0, 60.0, "B")];
        let (views, sums) = build_cast_waves(&hits, &[wave_info()], &[wave_cast(1_000, Some((0.0, 0.0)))]);
        assert_eq!(views.len(), 1);
        let w = &views[0];
        assert!(w.inferred && w.from == 1_000 && w.at == 1_000 && w.width == 6.0 && w.spell_id == 80);
        assert_eq!(w.angles.len(), 1);
        assert!((w.angles[0] - 30f32.to_radians()).abs() < 0.01);
        // até o acerto mais distante + 5 jd: 65 / 13,5 s
        assert!((w.duration_ms - 4_815).abs() <= 2, "{}", w.duration_ms);
        assert_eq!(sums["wave"], CastWaveSummary { casts: 1, drawn: 1, hits: 2, ..Default::default() });
    }

    #[test]
    fn cast_wave_groups_by_angle_across_the_wrap() {
        let o = (0.0, 0.0);
        let run = |degs: &[f32]| {
            let hits: Vec<_> = degs.iter().enumerate().map(|(i, &d)| wave_hit(0, o, d, 50.0, &format!("P{i}"))).collect();
            build_cast_waves(&hits, &[wave_info()], &[wave_cast(0, Some(o))]).0
        };
        assert_eq!(run(&[10.0, 30.0])[0].angles.len(), 2);
        assert_eq!(run(&[10.0, 13.0])[0].angles.len(), 1);
        let wrap = run(&[178.0, -178.0]);
        assert_eq!(wrap[0].angles.len(), 1);
        assert!((wrap[0].angles[0].abs() - std::f32::consts::PI).abs() < 0.01);
    }

    #[test]
    fn cast_wave_counts_one_hit_per_player_and_skips_off_front_hits() {
        let o = (0.0, 0.0);
        let mut hits = vec![wave_hit(0, o, 0.0, 40.0, "A"), wave_hit(0, o, 0.0, 41.0, "A")];
        // fora da frente: 20 jd a mais do que a frente andou
        let (t, x, y, i, g) = wave_hit(0, o, 0.0, 30.0, "B");
        hits.push((t, x + 20.0, y, i, g));
        let (views, sums) = build_cast_waves(&hits, &[wave_info()], &[wave_cast(0, Some(o))]);
        assert_eq!(views.len(), 1);
        assert_eq!(sums["wave"], CastWaveSummary { casts: 1, drawn: 1, hits: 1, unassigned: 1, ..Default::default() });
    }

    #[test]
    fn cast_wave_pair_leaves_the_center_hit_ambiguous_unless_a_group_explains_it() {
        let (a, b) = ((-30.0, 0.0), (30.0, 0.0));
        let casts = [wave_cast(0, Some(a)), wave_cast(0, Some(b))];
        // a 30 jd das duas caudas, no mesmo instante: não dá para saber de qual veio
        let center = wave_hit(0, a, 0.0, 30.0, "C");
        let (views, sums) = build_cast_waves(std::slice::from_ref(&center), &[wave_info()], &casts);
        assert!(views.is_empty());
        assert_eq!(sums["wave"], CastWaveSummary { casts: 2, no_hits: 2, hits: 1, ambiguous: 1, ..Default::default() });
        // um acerto claro da cauda da esquerda na mesma direção: o do centro vai para ela
        let clear = wave_hit(0, a, 1.0, 58.0, "D");
        let (views, sums) = build_cast_waves(&[center, clear], &[wave_info()], &casts);
        assert_eq!(views.len(), 1);
        assert_eq!(views[0].x, -30.0);
        assert_eq!(sums["wave"], CastWaveSummary { casts: 2, no_hits: 1, drawn: 1, hits: 2, ..Default::default() });
    }

    #[test]
    fn cast_wave_without_hits_position_or_after_interrupt_draws_nothing() {
        let mut cut = wave_cast(5_000, Some((0.0, 0.0)));
        cut.interrupted = true;
        let casts = [wave_cast(0, Some((0.0, 0.0))), wave_cast(10_000, None), cut];
        let (views, sums) = build_cast_waves(&[], &[wave_info()], &casts);
        assert!(views.is_empty());
        assert_eq!(sums["wave"], CastWaveSummary { casts: 2, no_pos: 1, no_hits: 1, ..Default::default() });
    }

    #[test]
    fn soak_uses_cast_target_and_real_cast_start() {
        let mut trails = Trails::default();
        trails.on_pos("Player-1-A", "Target", false, 100, 50.0, 0.0, 6_000);
        trails.on_pos("Player-1-A", "Target", false, 100, 52.0, 0.0, 7_000);
        let cast = BossCast {
            t: 3_000, end: Some(6_500), guid: "Boss".into(), spell_id: 1283489, name: "Guillotine".into(),
            facing: None, x: None, y: None, interrupted: false, interrupted_by: None, slow_pct: None, cone: None,
            target: Some("Player-1-A".into()), line: None,
        };
        let meta = HashMap::from_iter([(0, SoakInfo { key: "guillotine".into(), name: "Guillotine".into(), spell_id: 1283594, cast_id: Some(1283489), radius: 9.0, players: Some(5), ahead: None })]);
        let hits = vec![(8_000, 55.0, 0.0, 0, "Player-1-B".into()), (8_010, 57.0, 0.0, 0, "Player-1-C".into()), (8_020, 57.0, 0.0, 0, "Player-1-C".into())];
        let reference = replay::around(8_000, 1_000, vec![]);
        let soaks = build_soaks(&hits, &meta, &[cast], &[&reference], &trails);
        assert_eq!(soaks.len(), 1);
        assert_eq!((soaks[0].from, soaks[0].at, soaks[0].hit), (3_000, 8_000, 2));
        assert_eq!((soaks[0].x, soaks[0].y, soaks[0].radius), (51.0, 0.0, 9.0));
        let fallback = build_soaks(&hits, &meta, &[], &[&reference], &trails);
        assert_eq!((fallback[0].from, fallback[0].x, fallback[0].hit), (5_000, 56.0, 2));
    }

    #[test]
    fn aura_de_quem_pegou_tira_um_ovo_so_e_so_se_ele_some_logo_depois() {
        let mut trails = Trails::default();
        // três ovos parados: A e B lado a lado, C longe
        trails.on_pos("Egg-A", "Blightscale Spawn", true, 100, 0.0, 0.0, 1_000);
        trails.on_pos("Egg-B", "Blightscale Spawn", true, 100, 2.0, 0.0, 1_000);
        trails.on_pos("Egg-C", "Blightscale Spawn", true, 100, 40.0, 0.0, 1_000);
        let a = AuraClear { aura: 9, radius: 15.0, within_ms: 3_000 };
        let guids: Vec<String> = ["Egg-A", "Egg-B", "Egg-C"].iter().map(|g| g.to_string()).collect();
        // B some 2 s depois da aura; A fica no chão (última linha 20 s depois); C está longe demais
        let last = HashMap::from_iter([("Egg-A".to_string(), 25_000), ("Egg-B".to_string(), 7_000), ("Egg-C".to_string(), 6_000)]);
        // a aura do player perto de A e B, e outra aura sem relação (id 8)
        let gains = vec![(5_000, 9, 0.5, 0.0), (5_000, 8, 0.5, 0.0)];
        let out = match_aura_clears(&a, &guids, &gains, &last, &trails);
        // A é o mais perto, mas não some até 3 s depois: sai o B, na hora da aura
        assert_eq!(out, HashMap::from_iter([("Egg-B".to_string(), 5_000)]));
        // duas auras no mesmo lugar: cada uma tira um ovo; uma terceira não acha mais nenhum
        let last2 = HashMap::from_iter([("Egg-A".to_string(), 6_000), ("Egg-B".to_string(), 6_500), ("Egg-C".to_string(), 6_000)]);
        let out2 = match_aura_clears(&a, &guids, &[(5_200, 9, 1.0, 0.0), (5_000, 9, 1.0, 0.0), (5_400, 9, 1.0, 0.0)], &last2, &trails);
        assert_eq!(out2.len(), 2);
        assert_eq!((out2.get("Egg-A"), out2.get("Egg-B")), (Some(&5_000), Some(&5_200)));
    }

    #[test]
    fn gatilho_do_wipe_vem_das_mortes_do_colapso() {
        let death = |t: i64, key: Option<&str>| Death {
            order: 0, guid: format!("Player-{t}"), name: "P".into(), class: None, role: None, t, ignored: false,
            killing_blow: None, killing_blow_mechanic: None, death_kind: String::new(), stats: Default::default(),
            debuffs: vec![], mechanic_damage: vec![],
            caused_by: key.map(|k| crate::report::MechanicShare { key: k.into(), name: k.into(), amount: 1, pct: 100.0, fail_t: None }),
            recap: vec![], defensives_recent: vec![], defensives_available: vec![], used_health_potion: false,
            used_healthstone: false, healthstone_known: false, positions: None, idle_ms: None, replay: None,
        };
        // duas mortes pela onda aos 2 min; aos 9:45, o soak falha e mata 3 em 2 s; a call vem em 9:46
        let ds = [death(130_000, Some("waves")), death(137_000, Some("waves")), death(585_000, Some("bite")), death(586_000, Some("bite")), death(587_000, Some("bite"))];
        let view: Vec<&Death> = ds.iter().collect();
        assert_eq!(collapse_end(&view, Some(586_000)), Some(586_000));
        let wipe = pull_trigger(&view, collapse_end(&view, Some(586_000))).unwrap();
        assert_eq!((wipe.key.as_str(), wipe.deaths, wipe.t), ("bite", 3, 585_000));
        // no kill (sem colapso), vale o pull todo: a onda veio antes
        assert_eq!(pull_trigger(&view, None).unwrap().key, "waves");
        // colapso sem causa conhecida: sem gatilho, mesmo com a onda antes
        let ds2 = [death(130_000, Some("waves")), death(137_000, Some("waves")), death(400_000, None)];
        let view2: Vec<&Death> = ds2.iter().collect();
        assert!(pull_trigger(&view2, collapse_end(&view2, None)).is_none());
        // a call nunca passa da última morte contada (corte de N mortes)
        assert_eq!(collapse_end(&view2, Some(500_000)), Some(400_000));
    }

    #[test]
    fn soak_ahead_sits_in_front_of_the_caster_once_per_cast() {
        let mut trails = Trails::default();
        for t in (0..=5_000).step_by(500) {
            trails.on_pos("Boss", "Ithraz", true, 100, 100.0, 0.0, t);
        }
        let cast = |t: i64, facing: f32| BossCast {
            t, end: Some(t + 1_500), guid: "Boss".into(), spell_id: 7, name: "Stone Breaker".into(),
            facing: Some(facing), x: None, y: None, interrupted: false, interrupted_by: None, slow_pct: None, cone: None, target: None, line: None,
        };
        let meta = HashMap::from_iter([(0, SoakInfo { key: "smash".into(), name: "Stone Breaker".into(), spell_id: 8, cast_id: Some(7), radius: 3.0, players: Some(1), ahead: Some(25.0) })]);
        // o tank pega o primeiro (a 1 jd do ponto); ninguém pega o segundo, virado para o outro lado
        let hits = vec![(1_500, 76.0, 1.0, 0, "Player-1-T".into())];
        let reference = replay::around(2_000, 5_000, vec![]);
        let soaks = build_soaks(&hits, &meta, &[cast(0, std::f32::consts::PI), cast(3_000, 0.0)], &[&reference], &trails);
        assert_eq!(soaks.len(), 2);
        assert_eq!((soaks[0].from, soaks[0].at, soaks[0].hit), (0, 1_500, 1));
        assert!((soaks[0].x - 75.0).abs() < 0.01 && soaks[0].y.abs() < 0.01);
        assert_eq!((soaks[1].x, soaks[1].hit), (125.0, 0));
    }

    #[test]
    fn enemy_aura_confirms_ghost_cleanup() {
        let start = ["ENCOUNTER_START", "3429", "The Coiled Altar", "16", "20", "1"];
        let mut builder = PullBuilder::start(&start, 0, "", 0.0, &RuleBook::embedded(), 0);
        let ghost = "Creature-0-1-3004-1-261218-0000000001";
        let rules = builder.rules.as_mut().unwrap();
        rules.on_enemy_cast_at(1285911, ghost, Some(261218), 0.0, 0.0, 0.0, None, 0);
        rules.on_aura_from(ghost, 1285911, "Player-1-A", "Alice", true, 0);
        rules.on_player_pos("Player-1-A", 40.0, 0.0, 0.0, 10_000);
        let fields = ["SPELL_AURA_APPLIED", "Boss", "Malacrass", "0xa48", "0x0", ghost, "Manifestation of Dread", "0xa48", "0x0", "1307959", "Soul Sever", "0x20", "BUFF"];
        builder.aura_state(&fields, 5_055);
        let (_, paths) = builder.rules.as_mut().unwrap().ghost_paths().unwrap();
        assert_eq!(paths[0].pts.last().unwrap().0, 5_055);
    }

    #[test]
    fn fragmentos_pegos_e_escudos_dos_inimigos_no_replay_completo() {
        let data = GameData::embedded();
        let start = ["ENCOUNTER_START", "3429", "The Coiled Altar", "16", "20", "1"];
        let mut b = PullBuilder::start(&start, 0, "", 0.0, &RuleBook::embedded(), 0).capture_fight(&data);
        let boss = "Creature-0-1-3004-1-259854-01";
        let add = "Creature-0-1-3004-1-261521-02";
        let feed = |b: &mut PullBuilder, line: String, t: i64| {
            let mut f = Vec::new();
            split_fields(&line, &mut f);
            b.feed(&f, t, &data);
        };
        // Gravebound (3 fragmentos): cada acerto de 1308330 é um fragmento pego onde ela estava
        feed(&mut b, format!("SPELL_AURA_APPLIED,{boss},\"Hex Lord Malacrass\",0xa48,0x0,Player-1-A,\"Alice\",0x512,0x0,1286837,\"Gravebound\",0x20,DEBUFF"), 1_000);
        let hit = |x: f32| format!("SPELL_DAMAGE,{boss},\"Hex Lord Malacrass\",0xa48,0x0,Player-1-A,\"Alice\",0x512,0x0,1308330,\"Gravebound\",0x20,Player-1-A,0000000000000000,841255,925220,3830,3683,4319,787,480,178831,0,131681,260000,0,{x:.2},-17.03,2610,2.7327,330,61699,202459,-1,32,0,0,89228,nil,nil,nil,ST");
        feed(&mut b, hit(1150.0), 2_500);
        feed(&mut b, hit(1155.0), 3_200);
        // Spirit Shield no add: entra com 2 stacks (dois APPLIED), a bomba tira 1, depois sai
        let shield = |ev: &str, extra: &str| format!("{ev},{add},\"Spiteful Soulcoiler\",0xa48,0x0,{add},\"Spiteful Soulcoiler\",0xa48,0x0,1309105,\"Spirit Shield\",0x1,BUFF{extra}");
        feed(&mut b, shield("SPELL_AURA_APPLIED", ""), 4_000);
        feed(&mut b, shield("SPELL_AURA_APPLIED", ""), 4_000);
        feed(&mut b, shield("SPELL_AURA_REMOVED_DOSE", ",1"), 9_000);
        feed(&mut b, shield("SPELL_AURA_REMOVED", ""), 9_001);
        // Veil of Twilight no boss: o que ele absorve soma
        feed(&mut b, format!("SPELL_AURA_APPLIED,{boss},\"Hex Lord Malacrass\",0xa48,0x0,{boss},\"Hex Lord Malacrass\",0xa48,0x0,1286912,\"Veil of Twilight\",0x20,BUFF"), 10_000);
        let absorb = |amount: i64| format!("SPELL_ABSORBED,Player-1-B,\"Bob\",0x512,0x0,{boss},\"Hex Lord Malacrass\",0xa48,0x0,5374,\"Mutilate\",0x1,{boss},\"Hex Lord Malacrass\",0xa48,0x0,1286912,\"Veil of Twilight\",0x20,{amount},60000,nil");
        feed(&mut b, absorb(40_000), 10_500);
        feed(&mut b, absorb(20_000), 11_000);
        assert_eq!(b.pickups.iter().map(|p| (p.0, p.1.as_str(), p.2, p.3, p.4)).collect::<Vec<_>>(), vec![(0, "Player-1-A", 1_000, 2_500, 11_500), (0, "Player-1-A", 1_000, 3_200, 11_550)]);
        let shield = b.unit_auras.iter().find(|u| u.key == "spirit_shield").expect("escudo do add");
        assert_eq!((shield.from, shield.to, shield.stacks.clone()), (4_000, 9_001, vec![(4_000, 1), (4_000, 2), (9_000, 1)]));
        let veil = b.unit_auras.iter().find(|u| u.key == "eternal_nightfall").expect("véu do boss");
        assert_eq!(veil.absorbed.last().map(|a| a.1), Some(60_000));
    }

    #[test]
    fn gloombomb_culpa_quem_nao_chegou_ao_add_do_seu_canto() {
        let data = GameData::embedded();
        let start = ["ENCOUNTER_START", "3429", "The Coiled Altar", "16", "20", "1"];
        let mut b = PullBuilder::start(&start, 0, "", 0.0, &RuleBook::embedded(), 0);
        let boss = "Creature-0-1-3004-1-259854-01";
        let feed = |b: &mut PullBuilder, line: String, t: i64| {
            let mut f = Vec::new();
            split_fields(&line, &mut f);
            b.feed(&f, t, &data);
        };
        // dois adds: cima direita e baixo esquerda (o lugar vem do cast do escudo, com posição)
        let adds = [("Creature-0-1-3004-1-261521-0000A", 1176.74, -20.96), ("Creature-0-1-3004-1-261521-0000B", 1137.88, 20.76)];
        for (add, x, y) in adds {
            feed(&mut b, format!("SPELL_SUMMON,{boss},\"Hex Lord Malacrass\",0xa48,0x0,{add},\"Spiteful Soulcoiler\",0xa28,0x0,1286498,\"Spiritcackle\",0x1"), 1_000);
            feed(&mut b, format!("SPELL_CAST_SUCCESS,{add},\"Spiteful Soulcoiler\",0xa48,0x0,0000000000000000,nil,0x80000000,0x80000000,1309105,\"Spirit Shield\",0x1,{add},{boss},7993915,7993915,0,0,1470,0,0,0,3,0,100,0,{x:.2},{y:.2},2610,3.2642,92"), 1_030);
            for _ in 0..2 {
                feed(&mut b, format!("SPELL_AURA_APPLIED,{add},\"Spiteful Soulcoiler\",0xa48,0x0,{add},\"Spiteful Soulcoiler\",0xa48,0x0,1309105,\"Spirit Shield\",0x1,BUFF"), 1_030);
            }
        }
        // rangeds A e B, melees C e D; B fica no meio da sala
        let carriers = [("Player-1-A", "Alice", 1176.0, -19.0), ("Player-1-B", "Bob", 1157.0, 0.0), ("Player-1-C", "Carol", 1139.0, 19.0), ("Player-1-D", "Dave", 1140.0, 22.0)];
        for (guid, name, _, _) in carriers {
            feed(&mut b, format!("SPELL_AURA_APPLIED,{boss},\"Hex Lord Malacrass\",0xa48,0x0,{guid},\"{name}\",0x512,0x0,1310881,\"Gloombomb\",0x1,DEBUFF"), 3_500);
        }
        for (guid, name, _, _) in carriers {
            feed(&mut b, format!("SPELL_AURA_REMOVED,{boss},\"Hex Lord Malacrass\",0xa48,0x0,{guid},\"{name}\",0x512,0x0,1310881,\"Gloombomb\",0x1,DEBUFF"), 8_500);
        }
        // a própria bomba acerta o portador: é a posição dele na explosão
        for (guid, name, x, y) in carriers {
            feed(&mut b, format!("SPELL_DAMAGE,{boss},\"Hex Lord Malacrass\",0xa48,0x0,{guid},\"{name}\",0x512,0x0,1310883,\"Gloombomb\",0x20,{guid},0000000000000000,841255,925220,3830,3683,4319,787,480,178831,0,131681,260000,0,{x:.2},{y:.2},2610,2.7327,330,61699,202459,-1,32,0,0,89228,nil,nil,nil,AOE"), 8_501);
        }
        // o add de cima direita perde só 1 stack (o de A); o de baixo esquerda, os 2
        let shield = |add: &str, ev: &str, extra: &str| format!("{ev},{add},\"Spiteful Soulcoiler\",0xa48,0x0,{add},\"Spiteful Soulcoiler\",0xa48,0x0,1309105,\"Spirit Shield\",0x1,BUFF{extra}");
        feed(&mut b, shield(adds[0].0, "SPELL_AURA_REMOVED_DOSE", ",1"), 8_501);
        feed(&mut b, shield(adds[1].0, "SPELL_AURA_REMOVED_DOSE", ",1"), 8_501);
        feed(&mut b, shield(adds[1].0, "SPELL_AURA_REMOVED", ""), 8_501);
        let ranges: HashMap<String, String> =
            [("Player-1-A", "ranged"), ("Player-1-B", "ranged"), ("Player-1-C", "melee"), ("Player-1-D", "melee")].iter().map(|(g, r)| (g.to_string(), r.to_string())).collect();
        let results = b.rules.take().unwrap().finish(&HashMap::default(), &ranges);
        let m = results.iter().find(|m| m.key == "spirit_shield").expect("Spirit Shield");
        assert_eq!(m.failures, 1);
        assert_eq!(m.players.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), vec!["Bob"]);
        assert!(m.players[0].message.pt.contains("cima direita"), "{}", m.players[0].message.pt);
        assert!(m.events.iter().any(|e| e.detail.pt.starts_with("Lugares: cima direita + baixo esquerda; rangeds em cima direita, melees em baixo esquerda")));
        let s = m.assign.as_ref().expect("resumo");
        assert_eq!((s.waves, s.judged, s.shields_left, s.blamed), (1, 1, 1, 1));
    }

    #[test]
    fn pocas_de_tamanho_conhecido_por_cast_e_cortadas_na_troca_de_fase() {
        let shape = |r: f32| crate::rules::PoolShape { centers: vec![(1160.0, r), (1160.0, -r)], radius: r };
        let spec = crate::rules::PoolSpec { cast_id: 7, delay_s: 4.5, duration_s: 22.0, grow_s: 3.0, ends_on_phase_change: true, shapes: vec![shape(40.0), shape(42.5)] };
        let cast = |t: i64| BossCast { t, end: None, guid: "Boss".into(), spell_id: 7, name: "Fangs".into(), facing: None, x: None, y: None, interrupted: false, interrupted_by: None, slow_pct: None, cone: None, target: None, line: None };
        let phases = [PhaseMark { t: 0, key: "p1".into(), name: "P1".into() }, PhaseMark { t: 171_000, key: "p2".into(), name: "P2".into() }];
        let pools = build_pools(&[("pool".into(), "Pool".into(), 9, spec)], &[cast(0), cast(85_000), cast(170_000), cast(200_000)], &phases);
        // 1ª com o primeiro tamanho; as seguintes com o último; a que a troca de fase corta antes de cair some
        assert_eq!(pools.iter().map(|p| (p.from, p.on, p.to, p.circles[0].2)).collect::<Vec<_>>(), vec![(0, 4_500, 26_500, 40.0), (85_000, 89_500, 111_500, 42.5), (200_000, 204_500, 226_500, 42.5)]);
    }

    #[test]
    fn phase_hp_follows_the_bosses_of_each_phase() {
        let start = ["ENCOUNTER_START", "3429", "The Coiled Altar", "16", "20", "1"];
        let mut builder = PullBuilder::start(&start, 0, "", 0.0, &RuleBook::embedded(), 0);
        let unit = |hp: i64, max: i64, t: i64| UnitHp { name: String::new(), hp, max_hp: max, pos: Some((0.0, 0.0, t)) };
        builder.enemies.insert("Creature-0-1-3004-1-257911-01".into(), unit(450, 1_000, 1_000));
        builder.enemies.insert("Creature-0-1-3004-1-259854-02".into(), unit(1_000, 1_000, 1_000));
        // P1: só o Zul'jan
        assert_eq!(builder.phase_hp(1_000), Some(45.0));
        // o Zul'jan zera: abre a P2, que conta só o Malacrass (cheio, ainda sem dano)
        builder.enemies.get_mut("Creature-0-1-3004-1-257911-01").unwrap().hp = 0;
        builder.rules.as_mut().unwrap().on_enemy_zero(Some(257911), 2_000);
        assert_eq!(builder.phase_hp(2_000), Some(100.0));
        assert_eq!(builder.rules.as_ref().unwrap().phase_marks().last().map(|m| (m.key.as_str(), m.t)), Some(("p2", 2_000)));
        // P3: o Zul'jan volta como outra unidade (a vista por último vale) e soma com o Malacrass
        builder.rules.as_mut().unwrap().on_phase_cast(1298381, 3_000);
        builder.enemies.insert("Vehicle-0-1-3004-1-257911-03".into(), unit(905, 1_154, 3_500));
        builder.enemies.get_mut("Creature-0-1-3004-1-259854-02").unwrap().hp = 353;
        builder.enemies.get_mut("Creature-0-1-3004-1-259854-02").unwrap().max_hp = 376;
        let hp = builder.phase_hp(3_500).unwrap();
        assert!((hp - 82.2).abs() < 0.1, "{hp}");
    }

    #[test]
    fn ghost_yards_add_up_each_owner_path() {
        let start = ["ENCOUNTER_START", "3429", "The Coiled Altar", "16", "20", "1"];
        let mut builder = PullBuilder::start(&start, 0, "", 0.0, &RuleBook::embedded(), 0);
        let ghost = "Creature-0-1-3004-1-261218-0000000001";
        let rules = builder.rules.as_mut().unwrap();
        rules.on_enemy_cast_at(1285911, ghost, Some(261218), 0.0, 0.0, 0.0, None, 0);
        rules.on_aura_from(ghost, 1285911, "Player-1-A", "Alice", true, 0);
        // de costas para o fantasma (ele está a oeste, ela olha para o leste) o tempo todo
        for t in (0..=6_000).step_by(500) {
            rules.on_player_pos("Player-1-A", 40.0, 0.0, 0.0, t);
        }
        rules.on_aura_from(ghost, 1285911, "Player-1-A", "Alice", false, 6_000);
        rules.ghost_paths();
        let results = builder.rules.take().unwrap().finish(&HashMap::default(), &HashMap::default());
        let yards = results.iter().find_map(|m| m.ghost_yards.as_ref()).expect("jardas do fantasma");
        assert_eq!((yards.spell_id, yards.players.len(), yards.players[0].ghosts), (1285911, 1, 1));
        // anda a partir da espera (2s) até a fixação acabar (6s), a 4,5 jd/s
        assert!((16.0..=19.0).contains(&yards.players[0].yards), "{}", yards.players[0].yards);
    }

    // Linhas reais do build 12.1.0 (nomes trocados).
    const DMG_12_1: &str = "SPELL_DAMAGE,Player-3209-0B7FC171,\"Fulano-Azralon-US\",0x514,0x80000000,Creature-0-3778-3004-13995-257361-000035B455,\"Vexhul\",0x10a48,0x80000000,8092,\"Mind Blast\",0x20,Creature-0-3778-3004-13995-257361-000035B455,0000000000000000,734281151,734324750,0,0,1470,0,0,0,3,0,100,0,691.57,16.16,2607,3.4732,93,37899,36794,-1,32,0,0,0,nil,nil,nil,ST";
    const ENV_12_1: &str = "ENVIRONMENTAL_DAMAGE,0000000000000000,nil,0x80000000,0x80000000,Player-3209-0B7FC6E4,\"Fulano-Azralon-US\",0x514,0x80000000,Player-3209-0B7FC6E4,0000000000000000,1089460,1243920,4250,657,7380,598,116,0,0,250000,250000,0,530.82,0.16,2607,0.0006,324,Falling,44148,44148,0,1,0,0,0,nil,nil,nil";

    #[test]
    fn detects_advanced_block_length() {
        let mut f = Vec::new();
        split_fields(DMG_12_1, &mut f);
        let a = advanced_at(&f, 12).unwrap();
        assert_eq!((a.len, a.hp, a.max_hp), (19, 734281151, 734324750));
        assert_eq!(f[12 + a.len], "37899");

        // formato antigo com 17 campos
        let legacy = "SPELL_DAMAGE,Player-1-A,\"A\",0x514,0x0,Creature-0-1-2-3-4-5,\"B\",0x10a48,0x0,1,\"X\",0x1,Creature-0-1-2-3-4-5,0000000000000000,50,100,0,0,0,0,0,0,0,0,1.00,2.00,2607,0.5000,80,10,10,-1,1,0,0,0,nil,nil,nil";
        split_fields(legacy, &mut f);
        assert_eq!(advanced_at(&f, 12).unwrap().len, 17);
    }

    #[test]
    fn missing_facing_preserves_position_without_inventing_a_heading() {
        let line = DMG_12_1.replace("3.4732", "nil");
        let mut fields = Vec::new();
        split_fields(&line, &mut fields);
        let advanced = advanced_at(&fields, 12).unwrap();
        assert_eq!((advanced.x, advanced.y), (691.57, 16.16));
        assert_eq!(advanced.facing, None);
    }

    // Linhas reais do build 12.1.0 (nomes trocados): cast com mana no bloco advanced e escudo segurando dano.
    const PWS_CAST_12_1: &str = "SPELL_CAST_SUCCESS,Player-3209-0B7FC171,\"Fulano-Azralon-US\",0x514,0x80000000,Player-3209-0B7FC171,\"Fulano-Azralon-US\",0x514,0x80000000,17,\"Power Word: Shield\",0x2,Player-3209-0B7FC171,0000000000000000,945960,945960,321,3510,678,187,624,33154,0,187500,250000,25000,534.62,-0.53,2607,0.1669,327";
    const ABSORBED_12_1: &str = "SPELL_ABSORBED,Creature-0-3783-3004-41340-261490-0002C82864,\"Venomfang Seer\",0xa48,0x80000000,Player-3209-0B58762E,\"Beltrano-Azralon-US\",0x514,0x80000000,1290147,\"Poison Bolt\",0x8,Player-3209-0B7FC171,\"Fulano-Azralon-US\",0x514,0x80000000,17,\"Power Word: Shield\",0x2,25970,39669,nil";

    #[test]
    fn measures_time_moving_from_positions() {
        let data = GameData::embedded();
        let start = ["ENCOUNTER_START", "1", "Boss", "16", "20", "1"];
        let mut b = PullBuilder::start(&start, 0, "", 0.0, &RuleBook::default(), 0);
        // parado, 7 jardas em 1s (1s andando), um blink de 70 jardas em 0,5s (no máximo 0,5s) e uma
        // posição 4s depois (sem posição no meio: não conta)
        for (t, x) in [(1_000, "534.62"), (1_500, "534.62"), (2_500, "541.62"), (3_000, "611.62"), (7_000, "620.00")] {
            let line = PWS_CAST_12_1.replace("534.62", x);
            let mut f = Vec::new();
            split_fields(&line, &mut f);
            b.feed(&f, t, &data);
        }
        let p = b.players.get("Player-3209-0B7FC171").unwrap();
        assert_eq!(p.move_timeline, vec![1_500]);
    }

    #[test]
    fn reads_mana_and_credits_absorbs_as_healing() {
        let mut f = Vec::new();
        split_fields(PWS_CAST_12_1, &mut f);
        assert_eq!(advanced_at(&f, 12).unwrap().power, Some((0, 187500, 250000)));

        let data = GameData::embedded();
        let start = ["ENCOUNTER_START", "1", "Boss", "16", "20", "1"];
        let mut b = PullBuilder::start(&start, 0, "", 0.0, &RuleBook::default(), 0);
        b.feed(&f, 1000, &data);
        split_fields(ABSORBED_12_1, &mut f);
        b.feed(&f, 2000, &data);
        let p = b.players.get("Player-3209-0B7FC171").unwrap();
        assert_eq!(p.healing_done, 25970);
        assert_eq!(p.healing_by_spell.get(&(17, false)).map(|x| x.amount), Some(25970));
        assert_eq!(p.mana_timeline, vec![75]);
    }

    #[test]
    fn records_bloodlust_once_and_power_infusion() {
        let data = GameData::embedded();
        let start = ["ENCOUNTER_START", "1", "Boss", "16", "20", "1"];
        let mut b = PullBuilder::start(&start, 0, "", 0.0, &RuleBook::default(), 0);
        let me = "Player-3209-0B7FC171,\"Fulano-Azralon-US\",0x514,0x80000000";
        let lines = [
            (5000, format!("SPELL_AURA_APPLIED,Player-3209-0B7FC6E4,\"Xama-Azralon-US\",0x514,0x80000000,{me},2825,\"Bloodlust\",0x1,BUFF")),
            (5000, format!("SPELL_AURA_APPLIED,Player-3209-0B7FC6E4,\"Xama-Azralon-US\",0x514,0x80000000,{me},57724,\"Sated\",0x1,DEBUFF")),
            (9000, format!("SPELL_AURA_APPLIED,Player-3209-0B7FC6E5,\"Padre-Azralon-US\",0x514,0x80000000,{me},10060,\"Power Infusion\",0x2,BUFF")),
            // tambores: só o Exhaustion aparece
            (300000, format!("SPELL_AURA_APPLIED,Player-3209-0B7FC6E4,\"Xama-Azralon-US\",0x514,0x80000000,{me},57723,\"Exhaustion\",0x1,DEBUFF")),
        ];
        let mut f = Vec::new();
        for (t, l) in &lines {
            split_fields(l, &mut f);
            b.feed(&f, *t, &data);
        }
        let p = b.players.get("Player-3209-0B7FC171").unwrap();
        let got: Vec<(u32, &str, i64)> = p.buffs_received.iter().map(|u| (u.spell_id, u.name.as_str(), u.t)).collect();
        assert_eq!(got, vec![(2825, "Bloodlust", 5000), (10060, "Power Infusion", 9000), (2825, "Bloodlust", 300000)]);
    }

    #[test]
    fn raid_series_counts_low_life_unavoidable_damage_and_cd_heals() {
        let data = GameData::embedded();
        let start = ["ENCOUNTER_START", "1", "Boss", "16", "20", "1"];
        let mut b = PullBuilder::start(&start, 0, "", 0.0, &RuleBook::default(), 0);
        for (g, spec) in [("Player-1-A", 63), ("Player-1-B", 63), ("Player-1-T", 73), ("Player-1-D", 105)] {
            b.players.entry(g.to_string()).or_default().spec_id = Some(spec);
        }
        let boss = "Creature-0-1-1-1-999-0001,\"Boss\",0xa48,0x80000000";
        let hit = |dst: &str, spell: u32, hp: i64, amount: i64| {
            format!("SPELL_DAMAGE,{boss},{dst},\"{dst}\",0x514,0x80000000,{spell},\"Hit\",0x20,{dst},0000000000000000,{hp},1000000,0,0,0,0,0,0,0,0,0,0,0.0,0.0,2607,0.0,80,{amount},{amount},-1,32,0,0,0,nil,nil,nil")
        };
        let lines = [
            (500, hit("Player-1-A", 111, 400_000, 600_000)),
            (600, hit("Player-1-B", 222, 900_000, 100_000)),
            (700, hit("Player-1-T", 333, 100_000, 900_000)),
            // Tranquility (157982) do druida: cura 300 mil, 100 mil de overheal
            (800, "SPELL_PERIODIC_HEAL,Player-1-D,\"Druida\",0x514,0x80000000,Player-1-B,\"Player-1-B\",0x514,0x80000000,157982,\"Tranquility\",0x8,Player-1-B,0000000000000000,1000000,1000000,0,0,0,0,0,0,0,0,0,0,0.0,0.0,2607,0.0,80,300000,300000,100000,0,nil".to_string()),
            (2500, "UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Player-1-B,\"Player-1-B\",0x514,0x80000000,0".to_string()),
            (3500, hit("Player-1-A", 111, 500_000, 1_000)),
        ];
        let mut f = Vec::new();
        for (t, l) in &lines {
            split_fields(l, &mut f);
            b.feed(&f, *t, &data);
        }
        let end = ["ENCOUNTER_END", "1", "Boss", "16", "20", "0", "4000"];
        let done = b.finish(Some((&end, 4000)), 0, &data);
        let s = done.pull.raid_series.expect("série da raide");
        // segundo 0: A abaixo de 50%, B vivo, o tank fora, o druida sem vida no log
        assert_eq!((s.alive[0], s.low.as_ref().unwrap()[0], s.max_hp_k[0], s.unavoidable_k[0]), (2, 1, 2000, 700));
        // B morreu no segundo 2
        assert_eq!(s.alive[2], 1);
        assert_eq!(done.pull.enemy_hits, vec![(0, 111, 600_000), (0, 222, 100_000)]);
        let d = done.pull.players.iter().find(|p| p.guid == "Player-1-D").unwrap();
        assert_eq!(d.cd_heals, vec![(0, 740, 200_000, 100_000)]);
    }

    #[test]
    fn environmental_damage_reads_type_after_advanced() {
        let data = GameData::embedded();
        let start = ["ENCOUNTER_START", "1", "Boss", "16", "20", "1"];
        let mut b = PullBuilder::start(&start, 0, "", 0.0, &RuleBook::default(), 0);
        let mut f = Vec::new();
        split_fields(ENV_12_1, &mut f);
        b.feed(&f, 1000, &data);
        let p = b.players.get("Player-3209-0B7FC6E4").unwrap();
        assert_eq!(p.damage_taken, 44148);
        let e = p.recap.back().unwrap();
        assert_eq!((e.spell_name.as_str(), e.source.as_str()), ("Falling", ENVIRONMENT));
    }

    fn pull_sem_regras() -> PullBuilder {
        let start = ["ENCOUNTER_START", "1", "Boss", "16", "20", "1"];
        PullBuilder::start(&start, 0, "", 0.0, &RuleBook::default(), 0)
    }

    fn alimenta(b: &mut PullBuilder, data: &GameData, line: &str, t: i64) {
        let mut f = Vec::new();
        split_fields(line, &mut f);
        b.feed(&f, t, data);
    }

    const MORTE_DA_ALICE: &str = "UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Player-1-A,\"Alice\",0x512,0x80000000,0";

    fn inimigos_na_morte(enemies: &[(&str, i64)]) -> Vec<String> {
        let mut b = pull_sem_regras();
        for &(guid, max_hp) in enemies {
            b.enemies.insert(guid.to_string(), UnitHp { name: "Boss".into(), hp: max_hp, max_hp, pos: Some((1.0, 1.0, 1_000)) });
        }
        b.snapshot(1_000).units.into_iter().map(|u| u.guid).collect()
    }

    #[test]
    fn empate_de_vida_na_morte_mostra_sempre_os_mesmos_inimigos() {
        let mut enemies = [("E7", 1_000), ("E3", 1_000), ("E5", 1_000), ("E1", 1_000), ("E6", 1_000), ("E2", 1_000), ("E4", 1_000)];
        for _ in 0..32 {
            enemies.rotate_left(1);
            assert_eq!(inimigos_na_morte(&enemies), ["E1", "E2", "E3", "E4", "E5", "E6"]);
        }
    }

    #[test]
    fn vida_maior_vem_antes_do_guid_na_morte() {
        let mut enemies = [("E9", 1_000), ("E6", 900), ("E5", 900), ("E4", 900), ("E3", 900), ("E2", 900), ("E1", 900)];
        for _ in 0..32 {
            enemies.rotate_left(1);
            assert_eq!(inimigos_na_morte(&enemies), ["E1", "E2", "E3", "E4", "E5", "E9"]);
        }
    }

    /// P1 do Coiled Altar (só o Zul'jan) com várias unidades dele: (fim do guid, vida, visto em).
    fn vida_do_zuljan(units: &[(u32, i64, i64)]) -> Option<f32> {
        let start = ["ENCOUNTER_START", "3429", "The Coiled Altar", "16", "20", "1"];
        let mut b = PullBuilder::start(&start, 0, "", 0.0, &RuleBook::embedded_shared(), 0);
        for &(n, hp, t) in units {
            let unit = UnitHp { name: String::new(), hp, max_hp: 1_000, pos: Some((0.0, 0.0, t)) };
            b.enemies.insert(format!("Creature-0-1-3004-1-257911-0{n}"), unit);
        }
        b.phase_hp(1_000)
    }

    #[test]
    fn boss_visto_no_mesmo_instante_vale_o_guid_maior() {
        let mut units = [(3, 300, 1_000), (1, 100, 1_000), (5, 500, 1_000), (2, 200, 1_000), (4, 400, 1_000)];
        for _ in 0..32 {
            units.rotate_left(1);
            assert_eq!(vida_do_zuljan(&units), Some(50.0));
        }
    }

    #[test]
    fn boss_visto_por_ultimo_vale_mais_que_o_guid() {
        let mut units = [(1, 100, 900), (5, 500, 800), (3, 300, 700)];
        for _ in 0..32 {
            units.rotate_left(1);
            assert_eq!(vida_do_zuljan(&units), Some(10.0));
        }
    }

    /// Um soak por mecânica, cada uma com um acerto: (chave, hora do acerto), na ordem dada.
    fn ordem_dos_soaks(mechs: &[(&str, i64)]) -> Vec<String> {
        let mut meta = HashMap::default();
        let mut hits = Vec::new();
        for (i, &(key, at)) in mechs.iter().enumerate() {
            meta.insert(i, SoakInfo { key: key.into(), name: key.into(), spell_id: 1, cast_id: None, radius: 3.0, players: None, ahead: None });
            hits.push((at, 0.0, 0.0, i, "Player-1-A".to_string()));
        }
        let reference = replay::around(2_000, 5_000, vec![]);
        build_soaks(&hits, &meta, &[], &[&reference], &Trails::default()).into_iter().map(|s| s.key).collect()
    }

    #[test]
    fn soaks_no_mesmo_instante_saem_pela_chave_da_mecanica() {
        let mut mechs = [("d", 1_500), ("a", 1_500), ("f", 1_500), ("c", 1_500), ("e", 1_500), ("b", 1_500)];
        for _ in 0..32 {
            mechs.rotate_left(1);
            assert_eq!(ordem_dos_soaks(&mechs), ["a", "b", "c", "d", "e", "f"]);
        }
    }

    #[test]
    fn soak_que_cai_antes_vem_antes_da_chave() {
        let mut mechs = [("z", 1_000), ("a", 3_000), ("m", 2_000)];
        for _ in 0..32 {
            mechs.rotate_left(1);
            assert_eq!(ordem_dos_soaks(&mechs), ["z", "m", "a"]);
        }
    }

    /// Debuffs que a Alice tinha ao morrer: (spell, hora em que entrou), aplicados na ordem dada.
    fn debuffs_na_morte(debuffs: &[(u32, i64)]) -> Vec<u32> {
        let data = GameData::embedded();
        let mut b = pull_sem_regras();
        for &(spell, t) in debuffs {
            let line = format!("SPELL_AURA_APPLIED,Creature-0-1-1-1-999-0001,\"Boss\",0xa48,0x80000000,Player-1-A,\"Alice\",0x512,0x80000000,{spell},\"Debuff\",0x20,DEBUFF");
            alimenta(&mut b, &data, &line, t);
        }
        alimenta(&mut b, &data, MORTE_DA_ALICE, 5_000);
        b.deaths[0].death.debuffs.iter().map(|d| d.spell_id).collect()
    }

    #[test]
    fn debuffs_no_mesmo_milissegundo_saem_por_spell() {
        let mut debuffs = [(900_004, 1_000), (900_001, 1_000), (900_006, 1_000), (900_002, 1_000), (900_005, 1_000), (900_003, 1_000)];
        for _ in 0..32 {
            debuffs.rotate_left(1);
            assert_eq!(debuffs_na_morte(&debuffs), [900_001, 900_002, 900_003, 900_004, 900_005, 900_006]);
        }
    }

    #[test]
    fn debuff_mais_antigo_vem_antes_do_spell() {
        let mut debuffs = [(900_009, 1_000), (900_005, 2_000), (900_001, 3_000)];
        for _ in 0..32 {
            debuffs.rotate_left(1);
            assert_eq!(debuffs_na_morte(&debuffs), [900_009, 900_005, 900_001]);
        }
    }

    fn ordem_por_spell(entries: &[(u32, bool, i64)]) -> Vec<(u32, bool)> {
        let m: HashMap<(u32, bool), SpellAcc> = entries.iter().map(|&(id, pet, amount)| ((id, pet), SpellAcc { amount, ..Default::default() })).collect();
        by_spell(&m).into_iter().map(|s| (s.spell_id, s.pet)).collect()
    }

    #[test]
    fn player_e_pet_empatados_no_spell_saem_o_player_primeiro() {
        let mut entries = [(1, true, 50), (2, false, 50), (3, true, 50), (1, false, 50), (2, true, 50), (3, false, 50)];
        for _ in 0..32 {
            entries.rotate_left(1);
            assert_eq!(ordem_por_spell(&entries), [(1, false), (1, true), (2, false), (2, true), (3, false), (3, true)]);
        }
    }

    #[test]
    fn valor_e_spell_vem_antes_do_pet() {
        let mut entries = [(2, false, 10), (1, true, 10), (9, true, 90)];
        for _ in 0..32 {
            entries.rotate_left(1);
            assert_eq!(ordem_por_spell(&entries), [(9, true), (1, true), (2, false)]);
        }
    }

    /// Defensivos disponíveis na morte da Alice, que usou em algum pull os `(id, nome)` dados.
    fn disponiveis_na_morte(defensives: &[(u32, &str)]) -> Vec<u32> {
        let mut data = GameData::embedded();
        let base = data.defensives.values().next().expect("tabela de defensivos").clone();
        for &(id, name) in defensives {
            data.defensives.insert(id, crate::data::Defensive { id, name: name.into(), ..base.clone() });
        }
        let mut b = pull_sem_regras();
        alimenta(&mut b, &data, MORTE_DA_ALICE, 5_000);
        let end = ["ENCOUNTER_END", "1", "Boss", "16", "20", "0", "40000"];
        let mut done = b.finish(Some((&end, 40_000)), 0, &data);
        done.defensives_by_player.insert("Player-1-A".to_string(), defensives.iter().map(|d| d.0).collect());
        let (pulls, _) = finalize(vec![done], &data);
        pulls[0].deaths[0].defensives_available.iter().map(|s| s.spell_id).collect()
    }

    #[test]
    fn defensivos_de_mesmo_nome_saem_por_spell() {
        let mut defs = [(900_004, "Mesmo"), (900_001, "Mesmo"), (900_006, "Mesmo"), (900_002, "Mesmo"), (900_005, "Mesmo"), (900_003, "Mesmo")];
        for _ in 0..32 {
            defs.rotate_left(1);
            assert_eq!(disponiveis_na_morte(&defs), [900_001, 900_002, 900_003, 900_004, 900_005, 900_006]);
        }
    }

    #[test]
    fn nome_do_defensivo_vem_antes_do_spell() {
        let mut defs = [(900_009, "Alfa"), (900_001, "Gama"), (900_005, "Beta")];
        for _ in 0..32 {
            defs.rotate_left(1);
            assert_eq!(disponiveis_na_morte(&defs), [900_009, 900_005, 900_001]);
        }
    }

    #[test]
    fn numbers_and_advanced_block_equal_the_old_parsers() {
        let odd = ["", "0", "007", "+5", "-5", "1e3", "-1.5e2", "999999999999999", "000000000000001", "9999999999999999", "9007199254740993", "99999999999999999999", "NaN", "inf", "-inf", "1.", ".5", ".", "1.0e40", "1.0e400", "-1.0e-60", "nil", "0x10", "٣", "1 "];
        for s in odd {
            let old = Some(&s).and_then(|v| v.parse::<f64>().ok()).map(|v| v as i64).unwrap_or(0);
            assert_eq!(num(Some(&s)), old, "{s:?}");
        }
        assert_eq!(num(None), 0);
        let is_decimal = |s: &str| s.contains('.') && s.parse::<f64>().is_ok();
        for total in 16..=23usize {
            for len in ADVANCED_LENS {
                for slot in 1..=5usize {
                    for v in odd {
                        let mut f = vec!["1"; total];
                        f[0] = "Player-3209-0A1B2C3D";
                        f[1] = NIL_GUID;
                        for (back, x) in [(5, "12.5"), (4, "-3.25"), (3, "2900"), (2, "1.57"), (1, "80")] {
                            if len <= total { f[len - back] = x; }
                        }
                        if len <= total { f[len - slot] = v; }
                        let old = (total >= 17).then(|| ADVANCED_LENS.into_iter().find(|&l| total >= l && {
                            let e = &f[l - 5..l];
                            is_decimal(e[0]) && is_decimal(e[1]) && e[2].parse::<i64>().is_ok() && (is_decimal(e[3]) || e[3] == "nil") && e[4].parse::<i64>().is_ok()
                        })).flatten().map(|l| {
                            let x: f32 = f[l - 5].parse().unwrap_or(0.0);
                            let y: f32 = f[l - 4].parse().unwrap_or(0.0);
                            let facing = f[l - 2].parse::<f32>().ok().filter(|a| a.is_finite());
                            (l, x.to_bits(), y.to_bits(), facing.map(f32::to_bits))
                        });
                        let new = advanced_at(&f, 0).map(|a| (a.len, a.x.to_bits(), a.y.to_bits(), a.facing.map(f32::to_bits)));
                        assert_eq!(new, old, "{f:?}");
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod values {
    use super::*;

    /// sorteio fixo (xorshift)
    fn dice(mut x: u64) -> impl FnMut(usize) -> usize {
        move |n| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            (x >> 33) as usize % n
        }
    }

    #[test]
    fn hex_e_decimal_iguais_ao_parse() {
        let slow_hex = |s: &str| u32::from_str_radix(s.trim_start_matches("0x"), 16).unwrap_or(0);
        let slow_decimal = |s: &str| if s.contains('.') { s.parse::<f32>().ok() } else { None };
        let check = |s: &str| {
            assert_eq!(hex(s), slow_hex(s), "{s:?}");
            assert_eq!(decimal(s).map(f32::to_bits), slow_decimal(s).map(f32::to_bits), "{s:?}");
        };
        for s in ["", "0x", "0x0", "0x0x5", "0x+5", "+5", "0xFFFFFFFF", "0x100000000", "0xç", "nil", ".", "-.", "1.", ".5", "-.5", "-0.00", "0.0", "1..2", ".1.2", "1.2.3", "-", "--1.5", "+1.5", "1e3.", "1.5e3", "16777216.0", "16777215.", "1677721.5", "1677721.7", "NaN", "inf", "-inf.", "0.00000001", "00000000.1"] {
            check(s);
        }
        let mut n = dice(0xDEAD_BEEF_CAFE_F00D);
        let bits = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "9", "a", "F", "x", "0x", "-", ".", ".", "+", "e", "ç", "g"];
        for _ in 0..1_000_000 {
            check(&(0..n(11)).map(|_| bits[n(bits.len())]).collect::<String>());
        }
        // números como os do log, e todo numerador possível com duas e com quatro casas
        for _ in 0..1_000_000 {
            check(&format!("{}{}.{:02}", ["", "-"][n(2)], n(20_000), n(100)));
            check(&format!("{}.{:04}", n(700), n(10_000)));
        }
    }
}

#[cfg(test)]
mod unused_events {
    use super::*;
    use crate::tokenizer::split_fields;

    /// Os eventos que o `feed` não usa dão o mesmo pull com 9 campos ou com todos; os outros vêm inteiros.
    #[test]
    fn nove_campos_bastam() {
        let (book, data) = (RuleBook::embedded(), GameData::shared());
        let who = "Player-1-0A,\"Um, Dois\",0x511,0x0,Creature-0-1-2-3-257361-5,\"B\",0x10a48,0x0";
        let tail = "1,\"X\",0x1,Creature-0-1-2-3-257361-5,0000000000000000,50,100,0,0,0,0,0,0,0,0,0,0,1.00,2.00,2607,0.5000,80,10,10,-1,1,0,0,0,nil,nil,nil";
        let names = [
            "SPELL_AURA_REFRESH", "SPELL_CAST_FAILED", "SPELL_DAMAGE_SUPPORT", "SPELL_PERIODIC_DAMAGE_SUPPORT", "SWING_DAMAGE_LANDED_SUPPORT", "SPELL_HEAL_SUPPORT", "SPELL_PERIODIC_ENERGIZE",
            "SPELL_DRAIN", "SPELL_LEECH", "SPELL_CREATE", "SPELL_STOLEN", "SPELL_EXTRA_ATTACKS", "SPELL_INSTAKILL", "SPELL_AURA_BROKEN_SPELL", "SPELL_EMPOWER_END", "SPELL_HEAL_ABSORBED", "SPELL_X(1,2)",
            "SPELL_DAMAGE", "SPELL_PERIODIC_DAMAGE", "RANGE_DAMAGE", "RANGE_MISSED", "SPELL_BUILDING_DAMAGE", "SWING_DAMAGE", "ENVIRONMENTAL_DAMAGE", "SPELL_MISSED", "SPELL_PERIODIC_MISSED", "SWING_MISSED", "SWING_DAMAGE_LANDED",
            "SPELL_HEAL", "SPELL_PERIODIC_HEAL", "SPELL_ABSORBED", "SPELL_CAST_SUCCESS", "SPELL_ENERGIZE", "SPELL_CAST_START", "SPELL_EMPOWER_START", "SPELL_AURA_APPLIED", "SPELL_AURA_REMOVED",
            "SPELL_AURA_APPLIED_DOSE", "SPELL_AURA_REMOVED_DOSE", "SPELL_INTERRUPT", "SPELL_RESURRECT", "SPELL_DISPEL", "SPELL_SUMMON", "UNIT_DIED", "PARTY_KILL", "\"SPELL_DAMAGE\"", "\"SPELL_AURA_REFRESH\"", "ENCOUNTER_END", "COMBATANT_INFO", "WORLD_MARKER_PLACED",
        ];
        let mut short = 0;
        for name in names {
            let line = format!("{name},{who},{tail}");
            let (mut all, mut some) = (Vec::new(), Vec::new());
            split_fields(&line, &mut all);
            feed_fields(&line, &mut some);
            if some.len() < all.len() {
                short += 1;
                assert_eq!(some, all[..9], "{name}");
                assert!(!names[17..].contains(&name), "{name} é usado");
            } else {
                assert_eq!(some, all, "{name}");
            }
            let start = ["ENCOUNTER_START", "3421", "The Twin Fangs", "16", "20", "1"];
            let pull = |f: &[&str]| {
                let mut b = PullBuilder::start(&start, 0, "", 0.0, &book, 0).capture_fight(data);
                for t in [1_000, 2_000, 40_000] {
                    b.feed(f, t, data);
                }
                serde_json::to_value(b.finish(None, 0, data).pull).unwrap()
            };
            assert_eq!(pull(&all), pull(&some), "{name}");
        }
        assert_eq!(short, 17);
    }
}

#[cfg(test)]
mod npc_ids {
    use super::*;

    #[test]
    fn npc_id_igual_ao_rsplit() {
        let slow = |g: &str| if g.starts_with("Creature-") || g.starts_with("Vehicle-") { g.rsplit('-').nth(1).and_then(|s| s.parse::<u32>().ok()) } else { None };
        let bits = ["Creature-", "Vehicle-", "Creature", "Player-", "-", "0", "1", "2900", "257361", "4294967295", "4294967296", "+7", " ", "é", "0000ABCDEF", "x", ""];
        let (mut x, mut found) = (0x9E37_79B9_7F4A_7C15u64, 0);
        for _ in 0..300_000 {
            let mut g = String::new();
            for k in 0..8 {
                x ^= x << 13;
                x ^= x >> 7;
                x ^= x << 17;
                g.push_str(bits[if k == 0 { (x >> 33) as usize % 4 } else { (x >> 33) as usize % bits.len() }]);
            }
            assert_eq!(npc_id(&g), slow(&g), "{g}");
            found += usize::from(npc_id(&g).is_some());
        }
        assert!(found > 1_000);
        assert_eq!(npc_id("Creature-0-3767-2769-12345-257361-0000ABCDEF"), Some(257361));
        assert_eq!(npc_id("Creature-"), None);
    }
}

#[cfg(test)]
mod short_lines {
    use super::*;

    /// Todo evento do `feed`, cortado em todo número de campos, com e sem replay: nenhum panic.
    #[test]
    fn linha_cortada_em_qualquer_campo() {
        const EVENTS: [&str; 34] = [
            "SPELL_DAMAGE", "SPELL_PERIODIC_DAMAGE", "RANGE_DAMAGE", "RANGE_MISSED", "SPELL_BUILDING_DAMAGE", "SWING_DAMAGE", "ENVIRONMENTAL_DAMAGE",
            "SPELL_MISSED", "SPELL_PERIODIC_MISSED", "SWING_MISSED", "SWING_DAMAGE_LANDED", "SPELL_HEAL", "SPELL_PERIODIC_HEAL", "SPELL_ABSORBED",
            "SPELL_CAST_SUCCESS", "SPELL_ENERGIZE", "SPELL_CAST_START", "SPELL_EMPOWER_START", "SPELL_AURA_APPLIED", "SPELL_AURA_REMOVED",
            "SPELL_AURA_APPLIED_DOSE", "SPELL_AURA_REMOVED_DOSE", "SPELL_INTERRUPT", "SPELL_RESURRECT", "SPELL_DISPEL", "SPELL_SUMMON", "UNIT_DIED",
            "COMBATANT_INFO", "WORLD_MARKER_PLACED", "WORLD_MARKER_REMOVED", "SPELL_AURA_REFRESH", "PARTY_KILL", "ENCOUNTER_START", "ENCOUNTER_END",
        ];
        let (book, data) = (RuleBook::embedded(), GameData::embedded());
        let data = &data;
        let player = ["Player-1-00000001", "P-X", "0x511", "0x0"];
        let boss = ["Creature-0-1-2900-1-250000-0000000001", "Boss", "0xa48", "0x0"];
        let spell = ["1234", "Crush", "0x1"];
        let state = ["Player-1-00000001", NIL_GUID, "500000", "900000", "0", "0", "0", "0", "0", "0", "100", "100", "0", "10.50", "20.50", "2900", "1.5000", "80"];
        let end = ["500", "500", "-1", "1", "0", "0", "0", "nil", "nil", "nil"];
        let odd = ["x", "", "-", "4294967296", "[(1", "nil"];
        for encounter in ["3421", "3429", "3492", "9999"] {
            let start = ["ENCOUNTER_START", encounter, "T", "15", "20", "2900"];
            for replay in [false, true] {
                let mut b = PullBuilder::start(&start, 0, "9/28/2026 21:00:00.000", 0.0, &book, 0);
                if replay {
                    b = b.capture_fight(data);
                }
                let mut t = 1_000;
                for (event, (src, dst), advanced, bad) in EVENTS.iter().flat_map(|e| {
                    [(boss, player), (player, boss), (player, player), (boss, boss)].into_iter().flat_map(move |u| [true, false].into_iter().flat_map(move |a| (0..=odd.len()).map(move |i| (*e, u, a, i))))
                }) {
                    let mut f = vec![event];
                    f.extend(src.iter().chain(&dst));
                    if !event.starts_with("SWING_") && event != "ENVIRONMENTAL_DAMAGE" {
                        f.extend(spell);
                    }
                    if advanced {
                        f.extend(state);
                    }
                    f.extend(end);
                    for n in 1..=f.len() {
                        let mut cut = f[..n].to_vec();
                        // o último campo cortado no meio ou estragado
                        if let Some(v) = odd.get(bad) {
                            cut[n - 1] = v;
                        }
                        t += 1;
                        b.feed(&cut, t, data);
                    }
                }
                b.finish(None, 0, data);
                // a linha que abre e a que fecha o pull, também cortadas
                let over = ["ENCOUNTER_END", encounter, "T", "15", "20", "1", "60000"];
                for n in 1..=start.len() {
                    PullBuilder::start(&start[..n], 0, "", 0.0, &book, 0).finish(None, 0, data);
                }
                for n in 1..=over.len() {
                    let mut b = PullBuilder::start(&start, 0, "9/28/2026 21:00:00.000", 0.0, &book, 0);
                    if replay {
                        b = b.capture_fight(data);
                    }
                    b.finish(Some((&over[..n], 60_000)), 0, data);
                }
            }
        }
    }
}
