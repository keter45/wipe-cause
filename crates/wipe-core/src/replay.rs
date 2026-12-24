//! Replays: posições de players e bosses ao longo do pull, guardadas só nos trechos que algum
//! replay usa (antes de cada morte e de cada falha de mecânica que depende de movimentação).
//!
//! Durante o streaming, `Trails` anota as posições do advanced logging (com um mínimo de
//! intervalo, para não pesar). No fim do pull, cada morte e cada falha vira um `ReplayRef`
//! (momento, janela, quem acompanhar, stacks, acertos) e `Trails::build` amostra as posições nos
//! trechos pedidos, num passo fixo, para o `Pull.tracks`.

use crate::gaze::GhostPath;
use crate::orbs::pos_at;
use crate::report::{Arena, PullTracks, ReplayRef, StackLine, TrackSeg, UnitTrack};
use crate::report::{BlastView, SoakView};
use crate::rules::BlastInfo;
use crate::{HashMap, HashSet};

/// Segundos antes do momento que o replay mostra, e depois (falha de mecânica / morte).
pub const BEFORE_MS: i64 = 15_000;
pub const AFTER_MS: i64 = 2_000;
pub const DEATH_AFTER_MS: i64 = 1_000;
/// Passo das posições guardadas no relatório.
pub const STEP_MS: i64 = 250;

pub fn build_blasts(soaks: &[SoakView], events: &[(i64, u32, String)], specs: &[BlastInfo], refs: &[&ReplayRef]) -> Vec<BlastView> {
    let mut blasts = Vec::new();
    for info in specs {
        for soak in soaks.iter().filter(|soak| soak.key == info.spec.from_soak) {
            let expected = soak.at + info.spec.delay_ms;
            let candidates: Vec<_> = events.iter().filter(|(t, spell, caster)| {
                (*spell == info.spell_id || info.spec.event_ids.contains(spell))
                    && (*t - expected).abs() <= 1_500 && *t > soak.at
                    && soak.caster.as_ref().is_none_or(|source| source == caster)
            }).collect();
            let sources: HashSet<_> = candidates.iter().map(|event| &event.2).collect();
            let observed = (sources.len() <= 1).then(|| candidates.iter().map(|event| event.0).min()).flatten();
            let at = observed.unwrap_or(expected);
            if !refs.iter().any(|reference| soak.at <= reference.to && at + 1_000 >= reference.from) {
                continue;
            }
            blasts.push(BlastView {
                key: info.key.clone(), name: info.name.clone(), spell_id: info.spell_id,
                from: soak.at, at, x: soak.x, y: soak.y, radius: info.spec.radius,
                timing_estimated: observed.is_none(),
            });
        }
    }
    blasts.sort_by_key(|blast| blast.at);
    blasts
}
/// Na gravação: posição nova só depois disso (ou se andou mais que MIN_MOVE_YD).
const MIN_GAP_MS: i64 = 100;
const MIN_MOVE_YD: f32 = 1.5;
/// Inimigos no replay: os de HP de boss (este tanto do maior HP) e no máximo estes.
const ENEMY_MIN_HP_SHARE: f64 = 0.3;
const MAX_ENEMIES: usize = 6;
/// Chão da arena: lado de cada célula (jardas) e quantas posições bastam para contar.
const ARENA_CELL_YD: f32 = 4.0;
const ARENA_MIN_HITS: u32 = 2;

#[derive(Clone)]
struct Unit {
    name: String,
    enemy: bool,
    max_hp: i64,
    pts: Vec<(i64, f32, f32)>,
    died: Option<i64>,
}

/// Um ponto do mapa (jardas, coordenadas do log).
pub type Point = (f32, f32);

/// Posições de cada unidade ao longo do pull (ms desde o início).
#[derive(Clone, Default)]
pub struct Trails {
    units: crate::GuidMap<Unit>,
}

impl Trails {
    #[allow(clippy::too_many_arguments)]
    pub fn on_pos(&mut self, guid: &str, name: &str, enemy: bool, max_hp: i64, x: f32, y: f32, t: i64) {
        let u = match self.units.get_mut(guid) {
            Some(u) => u,
            None => self.units.entry(guid.to_string()).or_insert(Unit { name: name.to_string(), enemy, max_hp, pts: Vec::new(), died: None }),
        };
        if u.name.is_empty() && !name.is_empty() {
            u.name = name.to_string();
        }
        u.max_hp = u.max_hp.max(max_hp);
        let keep = u.pts.last().is_none_or(|&(lt, lx, ly)| t - lt >= MIN_GAP_MS || (x - lx).hypot(y - ly) > MIN_MOVE_YD);
        if keep {
            u.pts.push((t, x, y));
        }
    }

    /// Quando a unidade morreu (UNIT_DIED), se morreu.
    pub fn died(&self, guid: &str) -> Option<i64> {
        self.units.get(guid).and_then(|u| u.died)
    }

    /// Unidades com posição no pull.
    pub fn guids(&self) -> impl Iterator<Item = &String> {
        self.units.keys()
    }

    pub fn position_at(&self, guid: &str, t: i64, max_age_ms: i64) -> Option<(f32, f32)> {
        let pts = &self.units.get(guid)?.pts;
        let index = pts.partition_point(|sample| sample.0 <= t);
        let previous = index.checked_sub(1).and_then(|index| pts.get(index));
        let next = pts.get(index);
        match (previous, next) {
            (Some(previous), Some(next)) if t - previous.0 <= max_age_ms && next.0 - t <= max_age_ms => {
                let share = (t - previous.0) as f32 / (next.0 - previous.0).max(1) as f32;
                Some((previous.1 + (next.1 - previous.1) * share, previous.2 + (next.2 - previous.2) * share))
            }
            (Some(previous), _) if t - previous.0 <= max_age_ms => Some((previous.1, previous.2)),
            _ => None,
        }
    }

    /// Os dois lados de uma viagem rápida que começa em `t` (portal): onde a unidade estava logo antes
    /// (até `max_age_ms`) e o ponto mais longe dali nos `travel_ms` seguintes (a viagem não é instantânea:
    /// o log mostra o meio do caminho).
    pub fn travel(&self, guid: &str, t: i64, travel_ms: i64, max_age_ms: i64) -> (Option<Point>, Option<Point>) {
        let Some(u) = self.units.get(guid) else { return (None, None) };
        let i = u.pts.partition_point(|p| p.0 <= t);
        let Some(before) = i.checked_sub(1).map(|j| u.pts[j]).filter(|p| t - p.0 <= max_age_ms).map(|p| (p.1, p.2)) else { return (None, None) };
        let far = u.pts[i..].iter().take_while(|p| p.0 <= t + travel_ms).map(|p| (p.1, p.2)).max_by(|a, b| (a.0 - before.0).hypot(a.1 - before.1).total_cmp(&(b.0 - before.0).hypot(b.1 - before.1)));
        (Some(before), far)
    }

    /// Primeira posição da unidade no pull (t, x, y).
    pub fn first(&self, guid: &str) -> Option<(i64, f32, f32)> {
        self.units.get(guid)?.pts.first().copied()
    }

    /// A unidade já existia em `t` (uma aura dela) mas o log só deu a posição depois: fica parada no
    /// primeiro lugar conhecido desde `t`, se ele vem até `max_ms` depois.
    pub fn backfill(&mut self, guid: &str, t: i64, max_ms: i64) {
        let Some(u) = self.units.get_mut(guid) else { return };
        if let Some(&(_, x, y)) = u.pts.first().filter(|p| p.0 > t && p.0 - t <= max_ms) {
            u.pts.insert(0, (t, x, y));
        }
    }

    /// Inimigo morto: some do replay a partir daqui.
    pub fn on_enemy_died(&mut self, guid: &str, t: i64) {
        if let Some(u) = self.units.get_mut(guid) {
            u.died.get_or_insert(t);
        }
    }

    /// Nome do player para o replay (o advanced logging não traz o nome).
    pub fn set_name(&mut self, guid: &str, name: &str) {
        if let Some(u) = self.units.get_mut(guid) {
            if u.name.is_empty() {
                u.name = name.to_string();
            }
        }
    }

    /// Chão da arena: as células em que algum player esteve no pull (pelo menos ARENA_MIN_HITS
    /// posições, para um teleporte ou uma posição errada não abrir chão no vazio).
    pub fn arena(&self) -> Option<Arena> {
        let mut count: HashMap<(i32, i32), u32> = HashMap::default();
        for u in self.units.values().filter(|u| !u.enemy) {
            for &(_, x, y) in &u.pts {
                *count.entry(((x / ARENA_CELL_YD).floor() as i32, (y / ARENA_CELL_YD).floor() as i32)).or_default() += 1;
            }
        }
        let mut cells: Vec<(i32, i32)> = count.into_iter().filter(|&(_, n)| n >= ARENA_MIN_HITS).map(|(c, _)| c).collect();
        cells.sort_unstable();
        (!cells.is_empty()).then_some(Arena { cell_yd: ARENA_CELL_YD, cells })
    }

    /// Posições nos trechos de todos os replays, num passo fixo. `keep`: inimigos que entram mesmo
    /// sem HP de boss (quem solta um frontal, ex.: o Weakened Doomscale da Ula'tek).
    /// `keep`: inimigos que entram mesmo sem HP de boss; `seen_for`: os que levam os momentos em que
    /// o log os viu (`UnitTrack.seen`).
    pub fn build(&self, replays: &[&ReplayRef], keep: &HashSet<String>, seen_for: &HashSet<String>) -> Option<PullTracks> {
        let windows = merge(replays.iter().map(|r| (r.from, r.to)).collect());
        if windows.is_empty() {
            return None;
        }
        let top = self.units.values().filter(|u| u.enemy).map(|u| u.max_hp).max().unwrap_or(0);
        let mut enemies: Vec<(&String, &Unit)> =
            self.units.iter().filter(|(_, u)| u.enemy && top > 0 && u.max_hp as f64 >= top as f64 * ENEMY_MIN_HP_SHARE).collect();
        enemies.sort_by(|(ga, a), (gb, b)| b.max_hp.cmp(&a.max_hp).then_with(|| ga.cmp(gb)));
        let mut chosen: Vec<(&String, &Unit)> = self.units.iter().filter(|(_, u)| !u.enemy).collect();
        chosen.extend(enemies.into_iter().take(MAX_ENEMIES));
        for (g, u) in self.units.iter().filter(|(g, u)| u.enemy && keep.contains(*g)) {
            if !chosen.iter().any(|(c, _)| *c == g) {
                chosen.push((g, u));
            }
        }
        let mut units: Vec<UnitTrack> = chosen
            .into_iter()
            .filter_map(|(guid, u)| {
                let segs: Vec<TrackSeg> = windows.iter().flat_map(|&(a, b)| sample(u, a, b)).collect();
                let seen = seen_for.contains(guid).then(|| seen_steps(u, &windows));
                (!segs.is_empty()).then(|| UnitTrack { guid: guid.clone(), name: u.name.clone(), kind: if u.enemy { "enemy" } else { "player" }.into(), segs, owner: None, estimated_from: None, seen, last_line: None, picked_at: None })
            })
            .collect();
        if units.iter().all(|u| u.kind == "enemy") {
            return None;
        }
        units.sort_by(|a, b| a.guid.cmp(&b.guid));
        Some(PullTracks { step_ms: STEP_MS, units })
    }
}

/// Fantasmas (caminho simulado) que aparecem em algum replay: a vida inteira de cada um, para o
/// replay mostrar quanto ele já tinha andado.
pub fn ghost_tracks(paths: &[GhostPath], replays: &[&ReplayRef], name: &str) -> Vec<UnitTrack> {
    paths
        .iter()
        .filter(|p| {
            let (Some(a), Some(b)) = (p.pts.first(), p.pts.last()) else { return false };
            replays.iter().any(|r| a.0 <= r.to && b.0 >= r.from)
        })
        .map(|p| {
            let t0 = (p.pts[0].0 + STEP_MS - 1) / STEP_MS * STEP_MS;
            let end = p.pts[p.pts.len() - 1].0;
            let mut xy = Vec::new();
            let mut t = t0;
            while t <= end {
                let i = p.pts.partition_point(|q| q.0 <= t).saturating_sub(1);
                xy.push((p.pts[i].1 * 10.0).round() as i32);
                xy.push((p.pts[i].2 * 10.0).round() as i32);
                t += STEP_MS;
            }
            UnitTrack {
                guid: p.ghost.clone(),
                name: name.to_string(),
                kind: "ghost".into(),
                segs: vec![TrackSeg { t0, xy }],
                owner: Some(p.owner.clone()),
                estimated_from: p.estimated_from,
                seen: None,
                last_line: None,
                picked_at: None,
            }
        })
        .collect()
}

/// Corta a trilha da unidade depois de `t` (a unidade sumiu sem morrer no log).
pub fn cut_after(u: &mut UnitTrack, t: i64, step_ms: i64) {
    for s in &mut u.segs {
        let keep = ((t - s.t0) / step_ms + 1).max(0) as usize * 2;
        s.xy.truncate(keep.min(s.xy.len()));
    }
    u.segs.retain(|s| !s.xy.is_empty());
}

/// Passos (t / STEP_MS) com uma posição de verdade da unidade dentro das janelas, sem repetir.
fn seen_steps(u: &Unit, windows: &[(i64, i64)]) -> Vec<u32> {
    let mut out: Vec<u32> = Vec::new();
    for &(t, ..) in &u.pts {
        if !windows.iter().any(|&(a, b)| t >= a && t <= b) {
            continue;
        }
        let s = ((t + STEP_MS / 2) / STEP_MS) as u32;
        if out.last() != Some(&s) {
            out.push(s);
        }
    }
    out
}

/// Trechos de `[a, b]` em que a unidade tem posição (antes da primeira e depois de morrer, nada).
fn sample(u: &Unit, a: i64, b: i64) -> Vec<TrackSeg> {
    let Some(&(first, ..)) = u.pts.first() else { return Vec::new() };
    let end = u.died.map_or(b, |d| d.min(b));
    let start = a + ((first - a).max(0) + STEP_MS - 1) / STEP_MS * STEP_MS;
    if start > end {
        return Vec::new();
    }
    let mut xy = Vec::new();
    let mut t = start;
    while t <= end {
        let Some((x, y)) = pos_at(&u.pts, t) else { break };
        xy.push((x * 10.0).round() as i32);
        xy.push((y * 10.0).round() as i32);
        t += STEP_MS;
    }
    if xy.is_empty() {
        return Vec::new();
    }
    vec![TrackSeg { t0: start, xy }]
}

/// Janelas sobrepostas (ou coladas) viram uma, alinhadas no passo.
fn merge(mut w: Vec<(i64, i64)>) -> Vec<(i64, i64)> {
    for x in &mut w {
        x.0 = (x.0.max(0) / STEP_MS) * STEP_MS;
    }
    w.sort();
    let mut out: Vec<(i64, i64)> = Vec::new();
    for (a, b) in w {
        match out.last_mut() {
            Some(last) if a <= last.1 + STEP_MS => last.1 = last.1.max(b),
            _ => out.push((a, b)),
        }
    }
    out
}

/// Replay de um momento: `BEFORE_MS` antes e `after` depois.
pub fn around(t: i64, after: i64, focus: Vec<String>) -> ReplayRef {
    ReplayRef { t, from: (t - BEFORE_MS).max(0), to: t + after, focus, stacks: Vec::new(), marks: Vec::new() }
}

/// Stacks de cada player dentro da janela, a partir do histórico (t, stacks) de cada um.
pub fn stack_lines(hist: &HashMap<String, Vec<(i64, u32)>>, from: i64, to: i64) -> Vec<StackLine> {
    let mut out: Vec<StackLine> = hist
        .iter()
        .filter_map(|(guid, h)| {
            let mut pts: Vec<(i64, i32)> = Vec::new();
            if let Some(&(_, n)) = h.iter().rev().find(|(t, _)| *t <= from) {
                pts.push((from, n as i32));
            }
            pts.extend(h.iter().filter(|(t, _)| *t > from && *t <= to).map(|&(t, n)| (t, n as i32)));
            pts.iter().any(|p| p.1 != 0).then(|| StackLine { guid: guid.clone(), pts })
        })
        .collect();
    out.sort_by(|a, b| a.guid.cmp(&b.guid));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blast_uses_soak_center_and_matching_observed_source() {
        let soak = SoakView { key: "axe".into(), name: "Axe".into(), spell_id: 1, from: 0, at: 2_000,
            x: 30.0, y: 40.0, radius: 9.0, needs: None, hit: 5, caster: Some("Boss".into()) };
        let spec = BlastInfo { key: "blast".into(), name: "Blast".into(), spell_id: 2,
            spec: crate::rules::BlastSpec { from_soak: "axe".into(), radius: 40.0, delay_ms: 6_000, event_ids: vec![3] } };
        let reference = around(8_000, 1_000, vec![]);
        let events = vec![(7_900, 2, "Other".into()), (8_100, 3, "Boss".into())];
        let measured = build_blasts(std::slice::from_ref(&soak), &events, std::slice::from_ref(&spec), &[&reference]);
        assert_eq!(measured.len(), 1);
        assert_eq!((measured[0].x, measured[0].y, measured[0].radius), (30.0, 40.0, 40.0));
        assert_eq!((measured[0].from, measured[0].at, measured[0].timing_estimated), (2_000, 8_100, false));
        let predicted = build_blasts(std::slice::from_ref(&soak), &[], std::slice::from_ref(&spec), &[&reference]);
        assert_eq!((predicted[0].at, predicted[0].timing_estimated), (8_000, true));
        let mut unknown = soak.clone();
        unknown.caster = None;
        let ambiguous = build_blasts(&[unknown], &events, std::slice::from_ref(&spec), &[&reference]);
        assert!(ambiguous[0].timing_estimated);
        let outside = around(30_000, 1_000, vec![]);
        assert!(build_blasts(&[soak], &events, &[spec], &[&outside]).is_empty());
    }

    #[test]
    fn target_position_requires_recent_observations() {
        let mut trails = Trails::default();
        trails.on_pos("Player-1-A", "Target", false, 100, 0.0, 0.0, 1_000);
        trails.on_pos("Player-1-A", "Target", false, 100, 10.0, 0.0, 2_000);
        assert_eq!(trails.position_at("Player-1-A", 1_500, 500), Some((5.0, 0.0)));
        assert_eq!(trails.position_at("Player-1-A", 2_100, 500), Some((10.0, 0.0)));
        assert_eq!(trails.position_at("Player-1-A", 5_000, 500), None);
        assert_eq!(trails.position_at("Player-1-A", 0, 500), None);
    }

    #[test]
    fn guarda_so_os_trechos_dos_replays() {
        let mut tr = Trails::default();
        for t in (0..=60_000).step_by(100) {
            tr.on_pos("P1", "Alice", false, 100, t as f32 / 1000.0, 0.0, t);
            tr.on_pos("B1", "Boss", true, 10_000, 0.0, 0.0, t);
        }
        tr.on_pos("A1", "Add", true, 100, 5.0, 5.0, 0); // HP pequeno: fica de fora
        let r1 = around(20_000, AFTER_MS, vec!["P1".into()]);
        let r2 = around(30_000, AFTER_MS, vec![]);
        let out = tr.build(&[&r1, &r2], &HashSet::default(), &HashSet::default()).unwrap();
        assert_eq!(out.units.iter().map(|u| u.guid.as_str()).collect::<Vec<_>>(), ["B1", "P1"]);
        let p = out.units.iter().find(|u| u.guid == "P1").unwrap();
        // 5s..22s e 15s..32s viram um trecho só: 5s..32s
        assert_eq!(p.segs.len(), 1);
        assert_eq!(p.segs[0].t0, 5_000);
        assert_eq!(p.segs[0].xy.len() as i64, ((32_000 - 5_000) / STEP_MS + 1) * 2);
        assert_eq!(&p.segs[0].xy[..2], &[50, 0]);
    }

    #[test]
    fn inimigo_morto_sai_do_replay() {
        let mut tr = Trails::default();
        for t in (0..=20_000).step_by(500) {
            tr.on_pos("P1", "Alice", false, 100, 0.0, 0.0, t);
            tr.on_pos("B1", "Boss", true, 10_000, 1.0, 1.0, t);
        }
        tr.on_enemy_died("B1", 10_000);
        let out = tr.build(&[&around(15_000, AFTER_MS, vec![])], &HashSet::default(), &HashSet::default()).unwrap();
        let b = out.units.iter().find(|u| u.guid == "B1").unwrap();
        assert_eq!(b.segs[0].t0 + (b.segs[0].xy.len() as i64 / 2 - 1) * STEP_MS, 10_000);
    }

    #[test]
    fn chao_da_arena_onde_alguem_pisou() {
        let mut tr = Trails::default();
        for t in (0..=2_000).step_by(100) {
            tr.on_pos("P1", "Alice", false, 100, 1.0, 1.0, t); // parado na célula (0, 0)
            tr.on_pos("B1", "Boss", true, 10_000, 50.0, 50.0, t); // inimigo não abre chão
        }
        tr.on_pos("P1", "Alice", false, 100, -9.0, 5.0, 3_000); // uma posição só: não conta
        let a = tr.arena().unwrap();
        assert_eq!(a.cells, vec![(0, 0)]);
    }

    #[test]
    fn stacks_na_janela() {
        let mut h = HashMap::default();
        h.insert("A".to_string(), vec![(1_000, 1), (5_000, 3), (9_000, 0)]);
        h.insert("B".to_string(), vec![(1_000, 1), (2_000, 0)]);
        let l = stack_lines(&h, 4_000, 10_000);
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].pts, vec![(4_000, 1), (5_000, 3), (9_000, 0)]);
    }

    fn trilhas_empatadas(enemies: &[(&str, i64)]) -> Trails {
        let mut tr = Trails::default();
        for t in [0, 1_000] {
            tr.on_pos("P1", "Alice", false, 100, 0.0, 0.0, t);
            for &(guid, max_hp) in enemies {
                tr.on_pos(guid, "Boss", true, max_hp, 1.0, 1.0, t);
            }
        }
        tr
    }

    fn guids_do_replay(tr: &Trails) -> Vec<String> {
        let r = around(1_000, 0, vec![]);
        let out = tr.build(&[&r], &HashSet::default(), &HashSet::default()).unwrap();
        out.units.into_iter().map(|u| u.guid).collect()
    }

    #[test]
    fn empate_de_vida_escolhe_sempre_os_mesmos_inimigos() {
        let mut enemies = [("E7", 1_000), ("E3", 1_000), ("E5", 1_000), ("E1", 1_000), ("E6", 1_000), ("E2", 1_000), ("E4", 1_000)];
        // cada HashMap novo tem outra semente: repete para pegar a ordem aleatória
        for _ in 0..32 {
            enemies.rotate_left(1);
            assert_eq!(guids_do_replay(&trilhas_empatadas(&enemies)), ["E1", "E2", "E3", "E4", "E5", "E6", "P1"]);
        }
    }

    #[test]
    fn vida_maior_vem_antes_do_guid_no_replay() {
        let mut enemies = [("E9", 1_000), ("E6", 900), ("E5", 900), ("E4", 900), ("E3", 900), ("E2", 900), ("E1", 900)];
        for _ in 0..32 {
            enemies.rotate_left(1);
            assert_eq!(guids_do_replay(&trilhas_empatadas(&enemies)), ["E1", "E2", "E3", "E4", "E5", "E9", "P1"]);
        }
    }
}
