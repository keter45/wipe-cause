// "Mesmo pull" e "mesma noite", num lugar só: juntar log do PC e Warcraft Logs, não contar a
// mesma raide duas vezes na Evolução, achar o pull de uma simulação e a noite de uma nota.

/** Wipes mais curtos que isso a análise descarta (pull falso / reset). O mesmo `MIN_PULL_MS` do núcleo (analysis.rs). */
export const MIN_PULL_MS = 30_000;

/**
 * Pulls do mesmo boss que começam com menos disso de diferença são o mesmo pull (log e WCL
 * arredondam diferente). Menor que MIN_PULL_MS: dois pulls de verdade nunca ficam tão perto.
 */
export const SAME_PULL_MS = 20_000;

export const samePullStart = (a: number, b: number) => Math.abs(a - b) < SAME_PULL_MS;

/**
 * Índice em O(1) amortizado para checar pulls já vistos com tolerância `SAME_PULL_MS`.
 * Como `|a - b| < SAME_PULL_MS`, os buckets `Math.floor(t / SAME_PULL_MS)` diferem em no máximo 1.
 */
export class PullStartIndex {
  private readonly buckets = new Map<string | number, Map<number, number[]>>();

  has(key: string | number, startMs: number): boolean {
    const byBucket = this.buckets.get(key);
    if (!byBucket) return false;
    const b = Math.floor(startMs / SAME_PULL_MS);
    for (let d = -1; d <= 1; d++) {
      const arr = byBucket.get(b + d);
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        if (samePullStart(arr[i], startMs)) return true;
      }
    }
    return false;
  }

  add(key: string | number, startMs: number): void {
    let byBucket = this.buckets.get(key);
    if (!byBucket) {
      byBucket = new Map();
      this.buckets.set(key, byBucket);
    }
    const b = Math.floor(startMs / SAME_PULL_MS);
    const arr = byBucket.get(b);
    if (arr) arr.push(startMs);
    else byBucket.set(b, [startMs]);
  }
}

/** A madrugada conta para a noite anterior: até essa hora local, ainda é a raide de ontem. */
const NIGHT_ROLLOVER_H = 6;

/** A noite de um pull (YYYY-MM-DD): a data local, com a madrugada contando para o dia anterior. */
export const nightDate = (startMs: number, tzOffsetHours: number | null | undefined) =>
  new Date(startMs + ((tzOffsetHours ?? 0) - NIGHT_ROLLOVER_H) * 3_600_000).toISOString().slice(0, 10);
