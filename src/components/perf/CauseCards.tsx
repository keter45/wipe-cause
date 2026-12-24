import { Clock3, ListOrdered, Sparkles, Swords, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { Cause, CauseKey, CauseSplit, Fact } from '../../lib/causes';
import { statLabel } from '../../lib/performance';
import { decimals, fraction, num } from '../../lib/format';
import { useMessages } from '../../i18n';
import { SpellName } from '../SpellIcon';
import { Bar } from '../ui/Bar';
import { Hint } from '../ui/Hint';
import { PairBars } from '../ui/CompareBar';
import { causesMsg } from './causes.i18n';

const ICON: Record<CauseKey, LucideIcon> = { rhythm: Clock3, casts: ListOrdered, crit: Sparkles, power: Swords, hits: Swords };

export const signed = (v: number, text: (abs: number) => string) => `${v < 0 ? '−' : '+'}${text(Math.abs(v))}`;

/** O tamanho da perda pelo que ela é da diferença: 8% ou mais do dano da referência é grave; quase nada fica neutro. */
export function causeTone(c: Cause, ref: number): 'major' | 'warn' | 'good' | 'series' {
  const share = c.perSec / Math.max(1, ref);
  return share <= -0.08 ? 'major' : share <= -0.01 ? 'warn' : share >= 0.01 ? 'good' : 'series';
}
/** As causas, o que mudar (`children`) e, ao lado, os números da causa aberta (a que mais custou, até você escolher outra). */
export function Why({ split, gap, children }: { split: CauseSplit; gap?: ReactNode; children?: ReactNode }) {
  const [open, setOpen] = useState<CauseKey | null>(null);
  const cur = split.causes.find((c) => c.key === open) ?? split.causes[0];
  return (
    <>
      <CauseCards split={split} open={cur.key} onOpen={setOpen} gap={gap} />
      <div className="why-mid">
        {children}
        <CauseFacts cause={cur} />
      </div>
    </>
  );
}

const TEXT = { major: 'serious', warn: 'warn', good: 'good', series: 'muted' } as const;

/**
 * A diferença e as suas causas, que somam o total: um cartão por causa (valor, barra e o número que mais a
 * explica). O cartão escolhido abre os números dele (`CauseFacts`). `gap` troca o primeiro cartão (o robô
 * mostra o % do potencial). Sem `onOpen`, os cartões não são botões (imagem de compartilhar).
 * docs/designs/burst-comparison.md
 */
export function CauseCards({ split, open, onOpen, gap }: { split: CauseSplit; open?: CauseKey; onOpen?: (k: CauseKey) => void; gap?: ReactNode }) {
  const t = useMessages(causesMsg);
  const max = Math.max(1, ...split.causes.map((c) => Math.abs(c.perSec)));
  const total = split.diff <= -0.15 ? 'serious' : split.diff < -0.03 ? 'warn' : 'good';
  return (
    <section className="why" aria-label={t.title}>
      {gap ?? (
        <div className="why-gap">
          <span className="muted small">{t.perSecond}</span>
          <strong className={`why-diff tabular ${total}`}>{signed(split.diff, (v) => fraction(v))}</strong>
          <FactBars you={split.you} other={split.ref} text={num} label={t.perSecond} />
        </div>
      )}
      <div className="why-causes">
        {split.causes.map((c) => {
          const Icon = ICON[c.key];
          const tone = causeTone(c, split.ref);
          const value = signed(c.perSec, num);
          const main = c.facts[0];
          const body = (
            <>
              <span className="why-cause-head">
                <Icon size={16} strokeWidth={1.75} aria-hidden /> {t.causes[c.key]}
                {c.tag && (
                  <span className="chip" title={t.tagHints[c.tag]}>
                    {t.tags[c.tag]}
                  </span>
                )}
              </span>
              <strong className={`why-cause-value tabular ${TEXT[tone]}`}>{value}</strong>
              <Bar value={Math.abs(c.perSec)} max={max} tone={tone} />
              {main && (
                <span className="muted small tabular">
                  {factText(main, main.you)} │ {factText(main, main.ref)} <FactLabel f={main} plain />
                </span>
              )}
            </>
          );
          return onOpen ? (
            <button key={c.key} type="button" className="why-cause" aria-pressed={open === c.key} aria-label={t.aria(t.causes[c.key], value, c.tag ? t.tags[c.tag] : '')} title={t.hints[c.key]} onClick={() => onOpen(c.key)}>
              {body}
            </button>
          ) : (
            <div key={c.key} className="why-cause">
              {body}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function factText(f: Fact, v: number): string {
  switch (f.kind) {
    case 'rate':
      return fraction(v);
    case 'secs':
      return `${decimals(v, 2, 2)} s`;
    case 'perMin':
      return decimals(v, 1);
    case 'count':
    case 'points':
      return decimals(v, 0);
  }
}

function FactLabel({ f, plain = false }: { f: Fact; plain?: boolean }) {
  const t = useMessages(causesMsg);
  if (f.key === 'stat') return <>{statLabel(f.stat!)}</>;
  if (!f.spell) return <>{t.facts[f.key]}</>;
  return plain ? (
    <>
      {f.spell.name} {t.facts[f.key as 'spell']}
    </>
  ) : (
    <>
      <SpellName spellId={f.spell.spellId} name={f.spell.name} size={16} /> {t.facts[f.key as 'spell']}
    </>
  );
}

/** Você e a referência, um em cima do outro, com o número ao lado de cada barra. */
function FactBars({ you, other, text, label, bad = false }: { you: number; other: number; text: (v: number) => string; label: string; bad?: boolean }) {
  const t = useMessages(causesMsg);
  return (
    <span className="why-pair small tabular">
      <span className="why-pair-names muted">
        <span>{t.you}</span>
        <span>{t.ref}</span>
      </span>
      <PairBars you={you} other={other} max={Math.max(you, other, 1e-9)} label={`${label}. ${t.you}: ${text(you)}. ${t.ref} ${text(other)}.`} />
      <span className="why-pair-values">
        <strong className={bad ? 'warn' : ''}>{text(you)}</strong>
        <span className="muted">{text(other)}</span>
      </span>
    </span>
  );
}

/** Pior que a referência por mais de um décimo: o número ganha cor. */
const isBad = (f: Fact) => (f.better === 'more' ? f.you < f.ref * 0.9 : f.better === 'less' ? f.you > f.ref * 1.1 : false);

/** Os números da causa aberta. */
export function CauseFacts({ cause }: { cause: Cause }) {
  const t = useMessages(causesMsg);
  return (
    <section className="why-facts" aria-live="polite">
      <h4>
        {t.causes[cause.key]} <Hint>{t.hints[cause.key]}</Hint>
      </h4>
      <div className="why-facts-grid">
        {cause.facts.map((f) => (
          <div key={f.key} className="why-fact">
            <span className="muted small">
              <FactLabel f={f} />
            </span>
            <FactBars you={f.you} other={f.ref} text={(v) => factText(f, v)} label={f.spell?.name ?? (f.key === 'stat' ? statLabel(f.stat!) : t.facts[f.key])} bad={isBad(f)} />
          </div>
        ))}
      </div>
    </section>
  );
}
