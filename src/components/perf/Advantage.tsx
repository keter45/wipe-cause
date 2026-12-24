import { useEffect, useMemo, useState } from 'react';
import type { Sample } from '../../lib/performance';
import { mmss, num } from '../../lib/format';
import { advantageWindows, castDiff, relevantSpells, takenMoreThan, timelineOf, type AdvantageWindow } from '../../lib/solo';
import { useSeek } from '../../lib/wcr';
import { PlayAt } from '../VideoPanel';
import { SpellName } from '../SpellIcon';
import { ExternalLink } from 'lucide-react';
import { openExternal } from '../../lib/api';
import { wclCompareUrl, wclRangeUrl, type WclFightRef, type WclView } from '../../lib/wclApi';

/** Os fights no Warcraft Logs (se houver), para cada trecho abrir lá recortado no mesmo tempo. */
export interface AdvantageWcl {
  mine: WclFightRef | null;
  ref: WclFightRef | null;
  type: WclView;
}
import { OutputChart } from '../SoloCharts';
import { messagesOf, useMessages } from '../../i18n';
import { soloPullMsg } from '../SoloPullView.i18n';
import { Hint } from '../ui/Hint';
import { CastTimeline } from './CastTimeline';

/** 3:07.4: o instante com décimo, para a linha do tempo dos casts */
const mmssTenth = (ms: number) => `${mmss(ms)}.${Math.floor((Math.max(0, ms) % 1000) / 100)}`;

// Comparação com uma referência (top do Warcraft Logs, alguém da raid ou você em outro pull): o
// dano ao longo do pull, os trechos em que a referência abriu vantagem e o dano tomado a mais.

/** Momento do pull: o horário sempre, e o ▶ quando o pull tem vídeo. */
function At({ t, seek }: { t: number; seek: ((t: number) => void) | null }) {
  return (
    <span className="solo-at small tabular">
      {mmss(t)}
      <PlayAt t={t} seek={seek} />
    </span>
  );
}

// ---- vantagem da referência

/**
 * `casts`: mostrar os casts dos trechos (só faz sentido com a mesma spec). `pick`: um trecho por vez,
 * escolhido no gráfico (a página Desempenho); `idle` e `marks` vão para o gráfico; `stretch`: o trecho pedido de fora (o link da página Você).
 */
export function Advantage({
  me,
  ref_,
  refLabel,
  unit,
  casts,
  wcl,
  pick = false,
  idle,
  marks,
  stretch,
}: {
  me: Sample;
  ref_: Sample;
  refLabel: string;
  unit: string;
  casts: boolean;
  wcl?: AdvantageWcl;
  pick?: boolean;
  idle?: [number, number][];
  marks?: { t: number; label: string }[];
  stretch?: { startMs: number } | null;
}) {
  const [mine, ref] = [timelineOf(me.player), timelineOf(ref_.player)];
  const windows = useMemo(() => {
    const top = advantageWindows(me, ref_);
    // o trecho do link pode estar logo abaixo dos três maiores: entra também
    const asked = stretch && !top.some((w) => w.startMs === stretch.startMs) ? advantageWindows(me, ref_, 3, 6).find((w) => w.startMs === stretch.startMs) : null;
    return asked ? [...top, asked].sort((a, b) => a.startMs - b.startMs) : top;
  }, [me, ref_, stretch]);
  const relevant = useMemo(() => relevantSpells(me.player, ref_.player), [me, ref_]);
  const [sel, setSel] = useState(0);
  useEffect(() => {
    const i = stretch ? windows.findIndex((w) => w.startMs === stretch.startMs) : -1;
    if (i >= 0) setSel(i);
  }, [stretch, windows]);
  const idles = { mine: me.player.rotation?.idle, ref: ref_.player.rotation?.idle };
  const t = messagesOf(soloPullMsg);
  if (!mine.length) return <p className="muted small">{t.oldAnalysis}</p>;
  if (!ref.length) return <p className="muted small">{t.refNoTimeline}</p>;
  const cur = Math.min(sel, Math.max(0, windows.length - 1));
  return (
    <>
      <OutputChart mine={mine} ref={ref} windows={windows} unit={unit} refLabel={refLabel} idle={idle} marks={marks} selected={pick ? cur : null} onSelect={pick ? setSel : undefined} />
      {windows.length === 0 ? (
        <p className="muted small">{t.neverAhead}</p>
      ) : pick ? (
        <div className="solo-windows">
          <WindowCard key={windows[cur].startMs} n={cur + 1} w={windows[cur]} unit={unit} relevant={relevant} casts={casts} wcl={wcl} idle={idles} />
        </div>
      ) : (
        <div className="solo-windows">
          {windows.map((w, i) => (
            <WindowCard key={w.startMs} n={i + 1} w={w} unit={unit} relevant={relevant} casts={casts} wcl={wcl} idle={idles} />
          ))}
        </div>
      )}
    </>
  );
}


function WindowCard({
  n,
  w,
  unit,
  relevant,
  casts,
  wcl,
  idle,
}: {
  n: number;
  w: AdvantageWindow;
  unit: string;
  relevant: Set<string>;
  casts: boolean;
  wcl?: AdvantageWcl;
  /** tempo parado de cada um no pull (ms do pull) */
  idle: { mine?: [number, number][]; ref?: [number, number][] };
}) {
  const seek = useSeek();
  const t = useMessages(soloPullMsg);
  const diff = casts ? castDiff(w, relevant) : [];
  const sec = (w.endMs - w.startMs) / 1000;
  const [focus, setFocus] = useState<string | null>(null);
  const rel = (xs?: [number, number][]) => xs?.map(([a, b]) => [a - w.startMs, b - w.startMs] as [number, number]);
  return (
    <div className="solo-window">
      <div className="solo-window-head">
        <span className="out-band-n small">{n}</span>
        <strong>
          {mmss(w.startMs)}–{mmss(w.endMs)}
        </strong>
        <span className="muted small">{t.windowLine(num(w.ref / sec), num(w.mine / sec), unit)}</span>
        <At t={w.startMs} seek={seek} />
      </div>
      {w.deadAt != null && <p className="small bad">{t.youDied(mmss(w.deadAt))}</p>}
      {wcl && (wcl.ref || wcl.mine) && <WindowLinks w={w} wcl={wcl} />}
      {diff.length > 0 && (
        <p className="small">
          {t.refUsedMore}{' '}
          {diff.map((d) => (
            <button
              key={d.name}
              type="button"
              className={`solo-diff ${focus === d.name ? 'active' : ''}`}
              aria-pressed={focus === d.name}
              onClick={() => setFocus(focus === d.name ? null : d.name)}
            >
              <SpellName spellId={d.spellId} name={d.name} size={16} /> <span className="muted">{t.timesVsYou(d.ref, d.mine)}</span>
            </button>
          ))}
        </p>
      )}
      {casts && (
        <>
          <CastTimeline
            from={0}
            to={w.endMs - w.startMs}
            lanes={[
              { label: t.you, casts: w.myCasts, idle: rel(idle.mine), deadAt: w.deadAt != null ? w.deadAt - w.startMs : null, empty: t.noCasts },
              { label: t.reference, casts: w.refCasts, idle: rel(idle.ref), empty: t.noCasts },
            ]}
            fmt={(x) => mmssTenth(w.startMs + x)}
            tick={(x) => mmss(w.startMs + x)}
            focus={focus}
            onFocus={setFocus}
          />
        </>
      )}
    </div>
  );
}

/** Habilidades do boss que pegaram mais em você que na referência (por minuto vivo). */
export function TakenMore({ me, ref_ }: { me: Sample; ref_: Sample }) {
  const t = useMessages(soloPullMsg);
  const taken = takenMoreThan(me, ref_);
  if (!taken.length) return null;
  return (
    <section className="perf-section">
      <h4>{t.takenMore} <Hint>{t.avoidableHint}</Hint></h4>
      <div className="table-scroll">
        <table className="perf-table">
          <thead>
            <tr>
              <th>{t.ability}</th>
              <th className="num">{t.you}</th>
              <th className="num">{t.refShort}</th>
              <th className="num">{t.shareOfTaken}</th>
            </tr>
          </thead>
          <tbody>
            {taken.slice(0, 6).map((row) => (
              <tr key={row.name}>
                <td>
                  <SpellName spellId={row.spellId} name={row.name} size={16} />
                </td>
                <td className="num">{num(row.minePerMin)}</td>
                <td className="num muted">{num(row.refPerMin)}</td>
                <td className="num">{(row.share * 100).toFixed(0)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** O trecho no Warcraft Logs, recortado no mesmo tempo: o da referência, o seu e os dois lado a lado. */
function WindowLinks({ w, wcl }: { w: AdvantageWindow; wcl: AdvantageWcl }) {
  const t = useMessages(soloPullMsg);
  const url = (f: WclFightRef) => wclRangeUrl(f, wcl.type, w.startMs, w.endMs);
  const links = [
    wcl.ref && { label: t.wclRef, url: url(wcl.ref) },
    wcl.mine && { label: t.wclYou, url: url(wcl.mine) },
    wcl.mine && wcl.ref && { label: t.wclBoth, url: wclCompareUrl(wcl.mine, wcl.ref, wcl.type, w.startMs, w.endMs) },
  ].filter((l): l is { label: string; url: string } => !!l);
  return (
    <p className="small perf-links">
      <span className="muted">{t.wclStretch} </span>
      {links.map((l, i) => (
        <span key={l.url}>
          {i > 0 && ' · '}
          <button className="link" onClick={() => openExternal(l.url)}>
            {l.label} <ExternalLink size={12} strokeWidth={1.5} aria-hidden />
          </button>
        </span>
      ))}
    </p>
  );
}
