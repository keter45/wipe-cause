import { useState } from 'react';
import { Check, ChevronDown, ShieldAlert, Skull } from 'lucide-react';
import { mmss, num, uniqueSeconds } from '../../lib/format';
import { casesToFix, costTier, type Loss, type LossVs } from '../../lib/solo';
import { PlayAt } from '../VideoPanel';
import { SpellIcon } from '../SpellIcon';
import { Colored, useMentionsSpell } from '../Names';
import { Clamp } from '../ui/Clamp';
import { CompareBar } from '../ui/CompareBar';
import { useMessages } from '../../i18n';
import { perfPageMsg } from './page.i18n';

const LOSS_ICON: Partial<Record<Loss['kind'], typeof Skull>> = { death: Skull, mechanic: ShieldAlert, avoidable: ShieldAlert };
const TONE = { high: 'bad', mid: 'warn', low: 'warn' } as const;

/** O número da barra no formato do tipo: fração em %, contagem, por minuto ou segundos. */
export function vsText(v: number, kind: LossVs['kind']): string {
  if (kind === 'rate') return `${Math.round(v * 100)}%`;
  if (kind === 'perMin') return `${v.toFixed(1)}/min`;
  if (kind === 'secs') return mmss(v * 1000);
  return String(Math.round(v * 10) / 10);
}

const vsMax = (v: LossVs) => (v.kind === 'rate' ? 1 : Math.max(v.you, v.ref, 1e-9) * 1.1);

/**
 * "Para o próximo pull": uma lista só, ordenada pelo que cada erro custou. Três à vista, o resto em
 * "Mais N"; o que está certo vira uma linha de ✓ (`fine`). `who`: o nome curto da referência nas barras.
 */
export function FixList({ losses, healer, who, fine = [], seek }: { losses: Loss[]; healer: boolean; who: string; fine?: string[]; seek: ((t: number) => void) | null }) {
  const t = useMessages(perfPageMsg);
  const [all, setAll] = useState(false);
  const { top, rest } = casesToFix(losses);
  const shown = all ? losses : top;
  const maxWeight = Math.max(1e-9, ...losses.map((l) => l.weightSec));
  return (
    <section className="fix-section" aria-labelledby="fix-title">
      <h4 className="fix-head">
        <span id="fix-title">{t.nextPull}</span> <span className="muted small">{t.byCost}</span>
      </h4>
      {losses.length === 0 ? (
        <p className="muted">{t.nothing}</p>
      ) : (
        <ol className="fix-list">
          {shown.map((l, i) => (
            <FixRow key={l.key} n={i + 1} l={l} healer={healer} who={who} share={l.weightSec / maxWeight} seek={seek} />
          ))}
        </ol>
      )}
      {(rest.length > 0 || fine.length > 0) && (
        <div className="fix-foot small">
          {rest.length > 0 && (
            <button className="link more-toggle" onClick={() => setAll(!all)} aria-expanded={all}>
              <ChevronDown size={14} strokeWidth={1.5} className={`chev-down ${all ? 'open' : ''}`} aria-hidden />
              {all ? t.less : t.more(rest.length)}
            </button>
          )}
          {fine.map((f) => (
            <span key={f} className="fix-fine muted">
              <Check size={13} strokeWidth={2} className="good" aria-hidden /> <Colored text={f} />
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

function FixRow({ n, l, healer, who, share, seek }: { n: number; l: Loss; healer: boolean; who: string; share: number; seek: ((t: number) => void) | null }) {
  const t = useMessages(perfPageMsg);
  const mentions = useMentionsSpell();
  const tier = costTier(l);
  const Icon = LOSS_ICON[l.kind];
  const times = uniqueSeconds(l.times);
  return (
    <li className={`fix-row cost-${tier}`}>
      <span className="fix-n tabular" aria-hidden>
        {n}
      </span>
      <div className="fix-main">
        <div className="fix-title">
          {l.spellId != null ? !mentions(l.title) && <SpellIcon spellId={l.spellId} size={18} /> : Icon && <Icon size={16} strokeWidth={1.5} aria-hidden />}
          <strong>
            <Colored text={l.title} />
          </strong>
        </div>
        {l.tip && (
          <p className="muted small fix-tip">
            <Clamp lines={1}>
              <Colored text={l.tip} />
            </Clamp>
          </p>
        )}
        {times.length > 0 && (
          <span className="fix-times">
            {times.slice(0, 5).map((at) => (
              <span key={at} className="fix-time small tabular">
                {mmss(at)}
                <PlayAt t={at} seek={seek} />
              </span>
            ))}
            {times.length > 5 && <span className="muted small">+{times.length - 5}</span>}
          </span>
        )}
      </div>
      <div className="fix-cost">
        <span className="small tabular">{l.lost != null ? <strong>{t.lost(num(l.lost), healer)}</strong> : <span className="muted">{t.cost[tier]}</span>}</span>
        <span className={`fix-cost-bar tone-${TONE[tier]}`} aria-hidden>
          <span style={{ width: `${Math.max(4, share * 100)}%` }} />
        </span>
      </div>
      <div className="fix-vs small">
        {l.vs && (
          <>
            <span className="tabular">{t.vsYou(vsText(l.vs.you, l.vs.kind))}</span>
            <CompareBar value={l.vs.you} mark={l.vs.ref} max={vsMax(l.vs)} tone={TONE[tier]} label={t.barLabel(vsText(l.vs.you, l.vs.kind), l.vs.of ? t.possible : who, vsText(l.vs.ref, l.vs.kind))} />
            <span className="muted tabular">{t.vs(l.vs.of ? t.possible : who, vsText(l.vs.ref, l.vs.kind))}</span>
          </>
        )}
      </div>
    </li>
  );
}
