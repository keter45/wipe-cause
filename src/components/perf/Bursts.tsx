import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Clock3, ExternalLink } from 'lucide-react';
import type { Burst } from '../../types';
import { BURST_LEAD_MS, BURST_SHIFT_MS, burstLane, burstMissing, burstsRead, critRate, pairBursts, type BurstPair } from '../../lib/bursts';
import { fraction, mmss, wholeSecs } from '../../lib/format';
import type { Sample } from '../../lib/performance';
import { openExternal } from '../../lib/api';
import { wclCompareUrl } from '../../lib/wclApi';
import { useSeek } from '../../lib/wcr';
import { useMessages } from '../../i18n';
import { SpellIcon, SpellName } from '../SpellIcon';
import { PlayAt } from '../VideoPanel';
import type { AdvantageWcl } from './Advantage';
import { CastTimeline } from './CastTimeline';
import { signed } from './CauseCards';
import { CritDots, critScale, DamageBar, diffTone } from './DamageCompare';
import { burstsMsg } from './bursts.i18n';

const signedS = (ms: number) => `${ms < 0 ? '−' : '+'}${(Math.abs(ms) / 1000).toFixed(1)}s`;
const signedSecs = (ms: number) => signed(ms, wholeSecs);

/** Bursts que não foram usados ou renderam bem menos: o contador da aba. */
export const weakBursts = (pairs: BurstPair[]) => pairs.filter((p) => !p.mine || (p.diff != null && p.diff <= -0.2)).length;

/**
 * Todos os bursts da luta, pareados por ordem: o mapa (duas faixas ligadas) e uma linha por burst, com o
 * dano e o crítico dos dois. O clique abre os casts. `open`: o burst pedido de fora (o link da página Você).
 * `opener`: o que faltou na abertura, dentro do burst 1. `expanded`: todos abertos e sem botões (imagem de compartilhar).
 */
export function Bursts({ me, ref_, refName, wcl, open, opener, expanded = false }: { me: Sample; ref_: Sample; refName: string; wcl?: AdvantageWcl; open?: { n: number } | null; opener?: ReactNode; expanded?: boolean }) {
  const t = useMessages(burstsMsg);
  const read = burstsRead(me.player) && burstsRead(ref_.player);
  const pairs = useMemo(() => (read ? pairBursts(me, ref_) : []), [me, ref_, read]);
  const worst = useMemo(() => [...pairs].filter((p) => p.diff != null).sort((a, b) => (a.you ?? 0) - (a.other ?? 0) - ((b.you ?? 0) - (b.other ?? 0)))[0]?.n ?? null, [pairs]);
  const [sel, setSel] = useState<number | null | undefined>(undefined);
  const list = useRef<HTMLOListElement>(null);
  // veio de um link: abre aquele burst e leva até ele
  useEffect(() => {
    if (!open) return;
    setSel(open.n);
    list.current?.children[open.n - 1]?.scrollIntoView?.({ block: 'center' });
  }, [open]);
  if (pairs.length === 0) return <p className="muted small">{read ? t.none : t.noData}</p>;
  const cur = sel === undefined ? worst : sel;
  const max = Math.max(1, ...pairs.flatMap((p) => [p.you ?? 0, p.other ?? 0]));
  const sides = pairs.flatMap((p) => [p.mine, p.ref]);
  const scale = critScale(sides);
  return (
    <div className="bursts">
      <BurstMap pairs={pairs} endMs={Math.max(me.player.aliveMs ?? me.pull.analyzedMs, ...pairs.map((p) => (p.ref ?? p.mine!).end))} refName={refName} onPick={expanded ? undefined : setSel} />
      <div className="burst-row burst-head small muted" aria-hidden>
        <span />
        <span>{t.you}</span>
        <span>{refName}</span>
        <span>{t.damage}</span>
        <span />
        <span>{sides.some((b) => critRate(b) != null) && t.crit}</span>
        <span />
      </div>
      <ol className="plain burst-list" ref={list}>
        {pairs.map((p) => (
          <BurstRow key={p.n} p={p} me={me} ref_={ref_} refName={refName} max={max} scale={scale} wcl={wcl} extra={p.n === 1 ? opener : null} expanded={expanded} open={expanded || cur === p.n} onToggle={() => setSel(cur === p.n ? null : p.n)} />
        ))}
      </ol>
    </div>
  );
}

/** Os dois na linha do tempo da luta, com cada par ligado: torto = tempo diferente, tracejado = não usou. */
function BurstMap({ pairs, endMs, refName, onPick }: { pairs: BurstPair[]; endMs: number; refName: string; onPick?: (n: number) => void }) {
  const t = useMessages(burstsMsg);
  const x = (ms: number) => (ms / Math.max(1, endMs)) * 100;
  const box = (b: Burst) => ({ left: `${x(b.start)}%`, width: `${x(b.end) - x(b.start)}%` });
  const times = (k: 'mine' | 'ref') => pairs.flatMap((p) => (p[k] ? [mmss(p[k].start)] : [])).join(', ');
  const minutes = Array.from({ length: Math.floor(endMs / 60_000) + 1 }, (_, i) => i * 60_000);
  return (
    <div className="burst-map" role="img" aria-label={t.map(times('mine'), refName, times('ref'))}>
      <span className="small burst-map-who">{t.you}</span>
      <span className="small burst-map-who ref">{refName}</span>
      <div className="burst-map-area">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          {pairs.map(
            (p) =>
              p.mine &&
              p.ref && (
                <line key={p.n} x1={x((p.mine.start + p.mine.end) / 2)} x2={x((p.ref.start + p.ref.end) / 2)} y1="0" y2="100" className={Math.abs(p.shiftMs!) > BURST_SHIFT_MS ? 'late' : ''} vectorEffect="non-scaling-stroke" />
              ),
          )}
        </svg>
        {pairs.map((p) => (
          <span key={p.n} onClick={onPick && (() => onPick(p.n))} className={onPick ? 'burst-map-pick' : ''}>
            <span className={`burst-block ${p.mine ? 'mine' : 'missing'}`} style={box(p.mine ?? p.ref!)} title={p.mine ? mmss(p.mine.start) : t.notUsed}>
              {p.n}
            </span>
            <span className={`burst-block ref ${p.ref ? '' : 'none'}`} style={box(p.ref ?? p.mine!)} title={p.ref ? mmss(p.ref.start) : t.onlyYou}>
              {p.n}
            </span>
          </span>
        ))}
        {minutes.map((m) => (
          <span key={m} className="burst-tick tabular" style={{ left: `${x(m)}%` }}>
            {mmss(m)}
          </span>
        ))}
      </div>
    </div>
  );
}

/** "+14 s": o seu burst fora do tempo do dela; nada quando a diferença é pequena. */
export function Late({ shiftMs, refName }: { shiftMs?: number | null; refName?: string }) {
  const t = useMessages(burstsMsg);
  if (shiftMs == null || Math.abs(shiftMs) <= BURST_SHIFT_MS) return null;
  return (
    <span className="burst-late small" title={t.shift(signedSecs(shiftMs), refName ?? '')}>
      <Clock3 size={12} strokeWidth={2} aria-hidden /> {signedSecs(shiftMs)}
    </span>
  );
}

function When({ b, empty, tone = '', shiftMs, refName }: { b: Burst | null; empty: string; tone?: string; shiftMs?: number | null; refName?: string }) {
  const seek = useSeek();
  if (!b) return <span className={`burst-when small ${tone}`}>{empty}</span>;
  return (
    <span className="burst-when">
      <span className="tabular">
        <strong>{mmss(b.start)}</strong>
        <Late shiftMs={shiftMs} refName={refName} />
        {shiftMs !== undefined && <PlayAt t={b.start} seek={seek} />}
      </span>
      <span className="burst-cds">
        {b.cooldowns.map((c) => (
          <SpellIcon key={c.spellId} spellId={c.spellId} size={18} title={c.name} />
        ))}
      </span>
    </span>
  );
}

function BurstRow({ p, me, ref_, refName, max, scale, wcl, extra, open, expanded, onToggle }: { p: BurstPair; me: Sample; ref_: Sample; refName: string; max: number; scale: [number, number]; wcl?: AdvantageWcl; extra?: ReactNode; open: boolean; expanded: boolean; onToggle: () => void }) {
  const t = useMessages(burstsMsg);
  const diff = p.diff != null ? signed(p.diff, fraction) : '';
  const body = (
    <>
      <span className="fix-n tabular" aria-hidden>
        {p.n}
      </span>
      <When b={p.mine} empty={t.notUsed} tone="serious" shiftMs={p.shiftMs} refName={refName} />
      <When b={p.ref} empty={t.onlyYou} tone="muted" />
      <span className="burst-dmg small tabular">
        <DamageBar v={p.you} max={max} who="you" faded={!p.mine} title={p.mine ? undefined : t.here} />
        <DamageBar v={p.other} max={max} who="ref" faded={!p.ref} title={p.ref ? undefined : t.here} />
      </span>
      <strong className={`burst-diff tabular ${diffTone(p.diff)}`}>
        {diff}
        {p.cut && (
          <span className="chip" title={t.cutHint}>
            {t.cut}
          </span>
        )}
      </strong>
      <CritDots mine={p.mine} theirs={p.ref} refName={refName} scale={scale} />
    </>
  );
  return (
    <li>
      {expanded ? (
        <div className="burst-row">{body}</div>
      ) : (
        <div className="burst-row clickable" onClick={onToggle}>
          {body}
          <button type="button" className="burst-toggle" aria-expanded={open} aria-controls={`burst-${p.n}`} aria-label={t.row(p.n, diff)}>
            <ChevronDown size={16} strokeWidth={1.75} className={`chev-down ${open ? 'open' : ''}`} aria-hidden />
          </button>
        </div>
      )}
      {open && (
        <div className="burst-detail" id={`burst-${p.n}`}>
          <BurstCasts p={p} me={me} ref_={ref_} refName={refName} wcl={expanded ? undefined : wcl} still={expanded} />
          {extra}
        </div>
      )}
    </li>
  );
}

/** Uma habilidade que a referência usou mais vezes; o clique destaca os casts dela na faixa. */
export function MissingSpell({ d, focus, onFocus }: { d: { spellId: number; name: string; mine: number; ref: number }; focus: string | null; onFocus?: (name: string | null) => void }) {
  const body = (
    <>
      <SpellName spellId={d.spellId} name={d.name} size={16} /> <strong className="tabular">−{d.ref - d.mine}</strong>
    </>
  );
  if (!onFocus) return <span className="solo-diff">{body}</span>;
  return (
    <button type="button" className={`solo-diff ${focus === d.name ? 'active' : ''}`} aria-pressed={focus === d.name} onClick={() => onFocus(focus === d.name ? null : d.name)}>
      {body}
    </button>
  );
}

/** Os casts da janela de cada um, contados do cooldown, e o que faltou. */
export function BurstCasts({ p, me, ref_, refName, wcl, still }: { p: BurstPair; me: Sample; ref_: Sample; refName: string; wcl?: AdvantageWcl; still: boolean }) {
  const t = useMessages(burstsMsg);
  const [focus, setFocus] = useState<string | null>(null);
  const [mine, theirs] = [p.mine ?? p.ref!, p.ref ?? p.mine!];
  const missing = useMemo(() => burstMissing(me, ref_, p), [me, ref_, p]);
  const compare = wcl?.mine && wcl.ref ? wclCompareUrl(wcl.mine, wcl.ref, wcl.type, Math.min(mine.start, theirs.start), Math.max(mine.end, theirs.end)) : null;
  return (
    <>
      <CastTimeline
        from={-BURST_LEAD_MS}
        to={Math.max(mine.end - mine.start, theirs.end - theirs.start)}
        zero={0}
        still={still}
        lanes={[
          { label: t.you, ...burstLane(me, mine.start, mine.end) },
          { label: refName, ...burstLane(ref_, theirs.start, theirs.end) },
        ]}
        fmt={signedS}
        tick={(x) => (x === 0 ? t.start : `${x < 0 ? '−' : '+'}${Math.abs(x) / 1000}s`)}
        focus={focus}
        onFocus={setFocus}
      />
      {(missing.length > 0 || compare) && (
        <p className="small burst-missing">
          {missing.length > 0 && <span className="muted">{t.fewer}</span>}
          {missing.map((d) => (
            <MissingSpell key={d.name} d={d} focus={focus} onFocus={still ? undefined : setFocus} />
          ))}
          {compare && (
            <button className="link burst-wcl" onClick={() => openExternal(compare)}>
              {t.wcl} <ExternalLink size={12} strokeWidth={1.5} aria-hidden />
            </button>
          )}
        </p>
      )}
    </>
  );
}
