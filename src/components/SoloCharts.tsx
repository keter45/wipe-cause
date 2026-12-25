import { useRef, useState } from 'react';
import { mmss, num } from '../lib/format';
import { useMessages } from '../i18n';
import { soloChartMsg } from './misc.i18n';
import { BUCKET_MS } from '../lib/solo';

/**
 * Dano (ou cura) por segundo ao longo do pull, você × referência, em janelas de 5s. Os trechos em
 * que a referência abriu vantagem ficam destacados e numerados; passar o mouse mostra os valores.
 */
export function OutputChart({
  mine,
  ref,
  windows,
  unit,
  refLabel,
  idle,
  marks,
  selected,
  onSelect,
}: {
  mine: number[];
  ref: number[] | null;
  /** `theirs`: quando a referência fez o mesmo burst em outra hora, a janela dela (tracejada) */
  windows: { startMs: number; endMs: number; theirs?: { start: number; end: number } | null }[];
  unit: string;
  refLabel: string;
  /** trechos em que você ficou parado (ms do pull), sombreados */
  idle?: [number, number][];
  /** habilidades do boss marcadas no topo (◆), com o texto do tooltip */
  marks?: { t: number; label: string }[];
  /** trecho escolhido; com `onSelect`, os números dos trechos viram botões */
  selected?: number | null;
  onSelect?: (i: number) => void;
}) {
  const t = useMessages(soloChartMsg);
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const n = Math.max(mine.length, ref?.length ?? 0);
  if (n < 2) return null;
  const perSec = (v: number) => v / (BUCKET_MS / 1000);
  const max = Math.max(1, ...mine.map(perSec), ...(ref ?? []).map(perSec)) * 1.08;
  const x = (i: number) => (i / (n - 1)) * 100;
  const y = (v: number) => 100 - (perSec(v) / max) * 100;
  const line = (v: number[]) => v.map((d, i) => `${x(i)},${y(d)}`).join(' ');
  const minutes = Array.from({ length: Math.floor(((n - 1) * BUCKET_MS) / 60_000) }, (_, i) => (i + 1) * 60_000);
  const at = (ms: number) => `${Math.min(100, (ms / ((n - 1) * BUCKET_MS)) * 100)}%`;

  const onMove = (e: React.PointerEvent) => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    setHover(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1)))));
  };

  return (
    <figure className="out-chart">
      <figcaption className="out-legend small">
        <span>
          <span className="out-key mine" aria-hidden /> {t.you}
        </span>
        {ref && (
          <span>
            <span className="out-key ref" aria-hidden /> {refLabel}
          </span>
        )}
        {idle && idle.length > 0 && (
          <span>
            <span className="out-key idle" aria-hidden /> {t.idle}
          </span>
        )}
        {marks && marks.length > 0 && (
          <span>
            <span className="out-mark-key" aria-hidden>◆</span> {t.bossCast}
          </span>
        )}
        <span className="muted">{t.every5s(unit)}</span>
        {onSelect && windows.length > 1 && <span className="muted out-pick">{t.pickStretch}</span>}
      </figcaption>
      <div className="out-plot">
        <div className="out-yaxis small muted" aria-hidden>
          <span>{num(max)}</span>
          <span>{num(max / 2)}</span>
          <span>0</span>
        </div>
        <div
          ref={box}
          className="out-area"
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
          role="img"
          aria-label={t.aria(unit, refLabel, windows.map((w) => t.range(mmss(w.startMs), mmss(w.endMs))).join(', '))}
        >
          {idle?.map(([a, b], i) => (
            <div key={`idle-${i}`} className="out-idle" style={{ left: at(a), width: `calc(${at(b)} - ${at(a)})` }} aria-hidden />
          ))}
          {windows.map((w, i) => (
            <div key={i} className={`out-band ${selected === i ? 'selected' : ''}`} style={{ left: at(w.startMs), width: `calc(${at(w.endMs)} - ${at(w.startMs)})` }}>
              {onSelect ? (
                <button
                  type="button"
                  className="out-band-n small"
                  aria-pressed={selected === i}
                  aria-label={t.stretch(i + 1, mmss(w.startMs), mmss(w.endMs))}
                  onClick={() => onSelect(i)}
                  onPointerMove={(e) => e.stopPropagation()}
                >
                  {i + 1}
                </button>
              ) : (
                <span className="out-band-n small">{i + 1}</span>
              )}
            </div>
          ))}
          {windows.map(
            (w, i) =>
              w.theirs &&
              (selected == null || selected === i) && (
                <div key={`theirs-${i}`} className={`out-band theirs ${w.theirs.start > w.startMs ? 'after' : ''}`} style={{ left: at(w.theirs.start), width: `calc(${at(w.theirs.end)} - ${at(w.theirs.start)})` }} title={t.theirs(refLabel, mmss(w.theirs.start), mmss(w.theirs.end))}>
                  <span className="out-band-n small">{i + 1}</span>
                </div>
              ),
          )}
          {marks?.map((m, i) => (
            <span key={`mark-${i}`} className="out-mark" style={{ left: at(m.t) }} title={m.label}>
              ◆
            </span>
          ))}
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
            <line x1="0" x2="100" y1="50" y2="50" className="out-grid" vectorEffect="non-scaling-stroke" />
            {ref && <polyline points={line(ref)} className="out-line ref" vectorEffect="non-scaling-stroke" />}
            <polyline points={line(mine)} className="out-line mine" vectorEffect="non-scaling-stroke" />
          </svg>
          {hover != null && (
            <>
              <div className="out-cross" style={{ left: `${x(hover)}%` }} aria-hidden />
              <div className={`out-tip small ${x(hover) > 70 ? 'left' : ''}`} style={{ left: `${x(hover)}%` }}>
                <strong>
                  {mmss(hover * BUCKET_MS)}–{mmss((hover + 1) * BUCKET_MS)}
                </strong>
                <span>
                  <span className="out-key mine" aria-hidden /> {t.you}: {num(perSec(mine[hover] ?? 0))}
                </span>
                {ref && (
                  <span>
                    <span className="out-key ref" aria-hidden /> {refLabel}: {num(perSec(ref[hover] ?? 0))}
                  </span>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      <div className="out-xaxis small muted" aria-hidden>
        <span style={{ left: 0 }}>0:00</span>
        {minutes.map((m) => (
          <span key={m} style={{ left: at(m) }}>
            {mmss(m)}
          </span>
        ))}
      </div>
    </figure>
  );
}

/** Linha pequena de uma série (pull a pull, noite a noite); o maior valor fica marcado. */
export function Sparkline({ values, labels, width = 120, height = 28 }: { values: number[]; labels: string[]; width?: number; height?: number }) {
  if (values.length < 2) return null;
  const max = Math.max(...values) || 1;
  const min = Math.min(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * (width - 6) + 3, height - 3 - ((v - min) / span) * (height - 6)] as const);
  const best = values.indexOf(max);
  return (
    <svg className="sparkline" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={labels.map((l, i) => `${l}: ${num(values[i])}`).join('; ')}>
      <polyline points={pts.map((p) => p.join(',')).join(' ')} />
      {pts.map(([px, py], i) => (
        <circle key={i} cx={px} cy={py} r={i === best ? 4 : 2.5} className={i === best ? 'best' : ''}>
          <title>
            {labels[i]}: {num(values[i])}
          </title>
        </circle>
      ))}
    </svg>
  );
}
