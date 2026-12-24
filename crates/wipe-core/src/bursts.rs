//! Janelas de burst de um player: abrem no primeiro cooldown marcado com `burst` na rotação da spec
//! (`rotations/`) e duram `burst_ms`, o mesmo para todo mundo da spec, para o dano de dois players na
//! mesma janela ser comparável. Outro cooldown de burst com a janela aberta entra nela, sem esticar.
//! docs/designs/burst-comparison.md

use crate::report::{Burst, SpellUse};
use crate::rotation::RotationSpec;
use crate::HashMap;

#[derive(Clone)]
struct Window {
    start: i64,
    cooldowns: Vec<SpellUse>,
    damage: i64,
    hits: u32,
    crits: u32,
    crit_amount: i64,
    /// habilidade -> (dano, golpes, críticos)
    spells: HashMap<u32, (i64, u32, u32)>,
}

#[derive(Clone)]
pub(crate) struct BurstTracker {
    spec: &'static RotationSpec,
    windows: Vec<Window>,
}

impl BurstTracker {
    /// `None` se a spec não marca nenhum cooldown de burst.
    pub fn new(spec: &'static RotationSpec) -> Option<Self> {
        (spec.abilities.values().any(|a| a.burst) || !spec.burst_buffs.is_empty()).then(|| BurstTracker { spec, windows: Vec::new() })
    }

    fn open(&mut self, t: i64) -> Option<&mut Window> {
        let ms = self.spec.burst_ms;
        self.windows.last_mut().filter(|w| t >= w.start && t < w.start + ms)
    }

    pub fn on_cast(&mut self, t: i64, spell_id: u32, name: &str) {
        if !self.spec.abilities.values().any(|a| a.burst && (a.id == spell_id || a.alt_ids.contains(&spell_id))) {
            return;
        }
        self.used(t, spell_id, name);
    }

    /// Buff que entrou no player.
    pub fn on_buff(&mut self, t: i64, spell_id: u32, name: &str) {
        if self.spec.burst_buffs.iter().any(|b| b.id == spell_id) {
            self.used(t, spell_id, name);
        }
    }

    fn used(&mut self, t: i64, spell_id: u32, name: &str) {
        let used = SpellUse { t, spell_id, name: name.to_string(), source: None };
        match self.open(t) {
            // o mesmo botão de novo (segunda carga, evento repetido) não vira outro ícone
            Some(w) if w.cooldowns.iter().any(|c| c.name == used.name) => {}
            Some(w) => w.cooldowns.push(used),
            None => self.windows.push(Window { start: t, cooldowns: vec![used], damage: 0, hits: 0, crits: 0, crit_amount: 0, spells: HashMap::default() }),
        }
    }

    /// Dano do player ou dos pets dele em inimigo.
    pub fn on_damage(&mut self, t: i64, spell_id: u32, amount: i64, crit: bool) {
        let Some(w) = self.open(t) else { return };
        let s = w.spells.entry(spell_id).or_default();
        w.damage += amount;
        w.hits += 1;
        s.0 += amount;
        s.1 += 1;
        if crit {
            w.crits += 1;
            w.crit_amount += amount;
            s.2 += 1;
        }
    }

    pub fn finish(&self, end_ms: i64) -> Vec<Burst> {
        self.windows
            .iter()
            .filter(|w| w.start < end_ms)
            .map(|w| {
                let mut spells: Vec<(u32, i64, u32, u32)> = w.spells.iter().map(|(&id, &(amount, hits, crits))| (id, amount, hits, crits)).collect();
                spells.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
                spells.truncate(MAX_SPELLS);
                Burst {
                    start: w.start,
                    end: (w.start + self.spec.burst_ms).min(end_ms),
                    cooldowns: w.cooldowns.clone(),
                    damage: w.damage,
                    hits: w.hits,
                    crits: w.crits,
                    crit_amount: w.crit_amount,
                    spells,
                }
            })
            .collect()
    }
}

/// Habilidades guardadas por janela (as de mais dano).
const MAX_SPELLS: usize = 8;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rotation::RotationBook;

    /// Elemental: Stormkeeper e Ascendance abrem janela.
    fn elemental() -> BurstTracker {
        BurstTracker::new(RotationBook::embedded().get(262).unwrap()).unwrap()
    }

    #[test]
    fn cooldowns_together_are_one_window_with_its_damage_and_crits() {
        let mut b = elemental();
        b.on_damage(500, 51505, 999, true); // antes da janela
        b.on_cast(1_000, 191634, "Stormkeeper");
        b.on_cast(3_000, 114050, "Ascendance");
        b.on_damage(4_000, 51505, 100, false);
        b.on_damage(5_000, 51505, 200, true);
        b.on_damage(5_500, 188196, 50, false);
        let ms = b.spec.burst_ms;
        b.on_damage(1_000 + ms, 51505, 999, true); // já fechou
        let v = b.finish(600_000);
        assert_eq!(v.len(), 1);
        let w = &v[0];
        assert_eq!((w.start, w.end, w.damage, w.hits, w.crits, w.crit_amount), (1_000, 1_000 + ms, 350, 3, 1, 200));
        assert_eq!(w.cooldowns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["Stormkeeper", "Ascendance"]);
        assert_eq!(w.spells[0], (51505, 300, 2, 1));
    }

    #[test]
    fn a_new_use_after_the_window_opens_another_and_the_cut_shortens_the_last() {
        let mut b = elemental();
        b.on_cast(0, 191634, "Stormkeeper");
        b.on_cast(5_000, 51505, "Lava Burst"); // não é burst
        b.on_cast(60_000, 191634, "Stormkeeper");
        b.on_cast(120_000, 191634, "Stormkeeper"); // depois do corte
        let v = b.finish(65_000);
        assert_eq!(v.iter().map(|w| (w.start, w.end)).collect::<Vec<_>>(), [(0, b.spec.burst_ms), (60_000, 65_000)]);
    }

    /// Spec de dano sem burst marcado ficaria sem a aba Bursts, em silêncio.
    #[test]
    fn every_damage_spec_marks_its_burst_cooldowns() {
        let missing: Vec<&str> =
            RotationBook::embedded().specs.values().filter(|s| s.role.as_deref() != Some("healer") && BurstTracker::new(s).is_none()).map(|s| s.name.as_str()).collect();
        assert!(missing.is_empty(), "sem `burst: true` em rotations/: {missing:?}");
    }
}
