import type { ReactNode } from 'react';
import type { Burst } from '../../types';
import { critRate } from '../../lib/bursts';
import { fraction, num } from '../../lib/format';
import { useMessages } from '../../i18n';
import { signed } from './CauseCards';
import { burstsMsg } from './bursts.i18n';

// As peças que comparam o dano de uma janela, as mesmas nos bursts, nos trechos e nos cooldowns: duas
// barras, a diferença e o crítico em posição. docs/designs/burst-comparison.md

/** Golpes e críticos de uma janela (só existem dentro dos bursts). */
export type Crits = Pick<Burst, 'hits' | 'crits'> | null;

export const diffTone = (diff: number | null) => (diff == null ? 'muted' : diff <= -0.2 ? 'serious' : diff <= -0.03 ? 'warn' : 'good');

/** A régua do crítico que cabe todas as taxas, com folga. */
export function critScale(sides: Crits[]): [number, number] {
  const rates = sides.map(critRate).filter((x): x is number => x != null);
  return [Math.max(0, Math.min(...rates, 1) - 0.05), Math.min(1, Math.max(...rates, 0) + 0.05)];
}

export function DamageBar({ v, max, who, faded = false, title, text }: { v: number | null; max: number; who: 'you' | 'ref'; faded?: boolean; title?: string; text?: string }) {
  return (
    <span className={`burst-bar ${faded ? 'faded' : ''}`} title={title}>
      <span className="burst-bar-track">
        <span className={`burst-bar-fill ${who}`} style={{ width: `${((v ?? 0) / Math.max(1, max)) * 100}%` }} />
      </span>
      <span className={who === 'ref' || faded ? 'muted' : ''}>{v != null ? (text ?? num(v)) : '—'}</span>
    </span>
  );
}

/** As duas taxas de crítico na mesma régua, em posição. */
export function CritDots({ mine, theirs, refName, scale: [lo, hi] }: { mine: Crits; theirs: Crits; refName: string; scale: [number, number] }) {
  const t = useMessages(burstsMsg);
  const [you, ref] = [critRate(mine), critRate(theirs)];
  if (you == null && ref == null) return <span />;
  const at = (v: number) => `${((v - lo) / Math.max(1e-9, hi - lo)) * 100}%`;
  // perto demais para centrar: um rótulo para cada lado, senão um cobre o outro
  const near = you != null && ref != null && Math.abs(you - ref) / Math.max(1e-9, hi - lo) <= 0.35;
  const side = (mineSide: boolean) => (near ? (mineSide === you >= ref ? 'after' : 'before') : '');
  const label = t.critTitle(you != null ? fraction(you) : '—', mine?.hits ?? 0, refName, ref != null ? fraction(ref) : '—', theirs?.hits ?? 0);
  return (
    <span className="crit-dots small tabular" role="img" aria-label={label} title={label}>
      <span className="crit-line" />
      {ref != null && <span className="crit-dot ref" style={{ left: at(ref) }} />}
      {you != null && <span className="crit-dot you" style={{ left: at(you) }} />}
      {ref != null && (
        <span className={`crit-label muted ${side(false)}`} style={{ left: at(ref) }}>
          {fraction(ref)}
        </span>
      )}
      {you != null && (
        <strong className={`crit-label ${side(true)}`} style={{ left: at(you) }}>
          {fraction(you)}
        </strong>
      )}
    </span>
  );
}

/**
 * O dano (ou a cura) dos dois numa janela só, com quem é quem ao lado da barra. `approx`: veio da linha do
 * tempo de 5 s; aí não há golpes nem críticos, e o crítico fica de fora. `missing`: quem não
 * usou o burst; o dano dele é o do mesmo trecho.
 */
export function WindowDamage({ you, other, refName, crits, approx = false, note, missing }: { you: number | null; other: number | null; refName: string; crits?: { mine: Crits; theirs: Crits } | null; approx?: boolean; note?: ReactNode; missing?: 'you' | 'ref' | null }) {
  const t = useMessages(burstsMsg);
  const max = Math.max(1, you ?? 0, other ?? 0);
  const diff = !note && you != null && other ? (you - other) / other : null;
  const text = (v: number | null) => (v == null ? undefined : `${approx ? '≈ ' : ''}${num(v)}`);
  return (
    <div className="window-damage small tabular" title={approx ? t.approx : undefined}>
      <span className="window-damage-who">{t.you}</span>
      <DamageBar v={you} max={max} who="you" text={text(you)} faded={missing === 'you'} title={missing === 'you' ? t.here : undefined} />
      <span className="window-damage-who muted">{refName}</span>
      <DamageBar v={other} max={max} who="ref" text={text(other)} faded={missing === 'ref'} title={missing === 'ref' ? t.here : undefined} />
      <strong className={`burst-diff ${diffTone(diff)}`}>{note ?? (diff != null ? signed(diff, fraction) : '')}</strong>
      {crits && (crits.mine || crits.theirs) && (
        <span className="window-damage-crit">
          <span className="muted">{t.crit}</span>
          <CritDots mine={crits.mine} theirs={crits.theirs} refName={refName} scale={critScale([crits.mine, crits.theirs])} />
        </span>
      )}
    </div>
  );
}
