import type { BossState, Pull } from '../types';

/** Abaixo disso o boss conta como morto (a vida pode parar em 1 ponto na troca de fase). */
const DEAD_PCT = 0.1;

export interface HeaderBoss {
  name: string;
  hp: number | null;
}
export interface HeaderAdds {
  name: string;
  count: number;
  /** a menor vida entre eles */
  hp: number | null;
}

/**
 * A vida dos alvos no cabeçalho do pull: o boss principal em destaque, os outros bosses menores e os
 * adds agrupados por nome. O núcleo manda como "boss" todo inimigo com 50%+ da maior vida máxima, o
 * que pega adds grandes (Manifestation of Dread ×3); nome repetido com a mesma vida máxima é add.
 * Nome repetido com vida máxima diferente é o mesmo boss que volta como outra unidade (o Zul'jan da P3):
 * fica uma só, a que ainda está viva.
 */
export function bossHeader(pull: Pull): { main: HeaderBoss | null; others: HeaderBoss[]; adds: HeaderAdds[] } {
  const hpOf = (b: BossState) => (pull.cutoffT != null ? (b.hpPctAtCutoff ?? b.hpPct) : b.hpPct);
  const byName = new Map<string, BossState[]>();
  for (const b of pull.bosses) byName.set(b.name, [...(byName.get(b.name) ?? []), b]);

  const bosses: HeaderBoss[] = [];
  const adds: HeaderAdds[] = [];
  for (const [name, units] of byName) {
    const hps = units.map(hpOf).filter((h): h is number => h != null);
    const low = hps.length ? Math.min(...hps) : null;
    if (units.length > 1 && new Set(units.map((u) => u.maxHp)).size === 1) {
      adds.push({ name, count: units.length, hp: low });
      continue;
    }
    // o mesmo boss em mais de uma unidade: a viva (a de menor vida entre as vivas)
    const alive = hps.filter((h) => h > DEAD_PCT);
    bosses.push({ name, hp: alive.length ? Math.min(...alive) : low });
  }
  if (bosses.length === 0) return { main: null, others: [], adds };

  // principal: o que ainda está vivo com menos vida (o progresso do pull); kill ou todos mortos: o primeiro
  // (a lista vem da maior vida máxima para a menor)
  const alive = bosses.filter((b) => b.hp != null && b.hp > DEAD_PCT);
  const main = pull.success || alive.length === 0 ? bosses[0] : alive.reduce((a, b) => (b.hp! < a.hp! ? b : a));
  return { main, others: bosses.filter((b) => b !== main), adds };
}
