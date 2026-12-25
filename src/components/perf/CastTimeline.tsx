import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Skull } from 'lucide-react';
import { SpellIcon } from '../SpellIcon';
import { useMessages } from '../../i18n';
import { castTimelineMsg } from './timeline.i18n';

export interface TimelineCast {
  spellId: number;
  name: string;
  /** ms no eixo da linha do tempo (o mesmo de `from`/`to`) */
  t: number;
}

export interface TimelineLane {
  label: ReactNode;
  /** null = não usou (a linha mostra `empty`) */
  casts: TimelineCast[] | null;
  /** trechos parados, no mesmo eixo (cortados no domínio aqui) */
  idle?: [number, number][];
  /** morreu nesse instante do eixo */
  deadAt?: number | null;
  empty?: string;
}

const ICON = 20;
const ROW = ICON + 4;
/** largura usada antes de medir (cartão de compartilhar, primeira pintura) */
const FALLBACK_PX = 640;

/**
 * Casts de duas (ou mais) pessoas no mesmo eixo de tempo: régua com os segundos, uma linha por
 * pessoa, o tempo parado hachurado, a morte e quantos casts cada um fez. Passar o mouse mostra o
 * instante nas duas linhas; clicar numa habilidade (ou em `focus` de fora) apaga as outras. No teclado,
 * cada linha é uma parada de Tab só, com as setas andando de cast em cast. `still`: sem botões (imagem).
 * `zero`: a marca do uso do cooldown (janela de burst). `fmt`: como escrever um instante do eixo.
 */
export function CastTimeline({
  from,
  to,
  lanes,
  fmt,
  tick,
  zero,
  focus: focusOut = null,
  onFocus,
  still = false,
}: {
  from: number;
  to: number;
  lanes: TimelineLane[];
  /** um instante do eixo por extenso (tooltip, régua com o mouse) */
  fmt: (t: number) => string;
  /** o rótulo de cada marca de 5 s da régua */
  tick: (t: number) => string;
  zero?: number;
  focus?: string | null;
  onFocus?: (name: string | null) => void;
  still?: boolean;
}) {
  const t = useMessages(castTimelineMsg);
  const trackRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(FALLBACK_PX);
  /** instante marcado; com nome quando veio do teclado */
  const [hover, setHover] = useState<{ t: number; name?: string } | null>(null);
  /** o cast que recebe o Tab em cada linha */
  const [stops, setStops] = useState<number[]>([]);
  const [focusIn, setFocusIn] = useState<string | null>(null);
  const focus = onFocus ? focusOut : focusIn;
  const setFocus = (name: string | null) => (onFocus ? onFocus(name) : setFocusIn(name));

  useEffect(() => {
    const el = trackRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => el.clientWidth > 0 && setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const span = Math.max(1, to - from);
  const pct = (v: number) => ((Math.min(to, Math.max(from, v)) - from) / span) * 100;
  const majors: number[] = [];
  for (let v = Math.ceil(from / 5000) * 5000; v <= to; v += 5000) majors.push(v);
  const minors: number[] = [];
  for (let v = Math.ceil(from / 1000) * 1000; v <= to; v += 1000) if (v % 5000 !== 0) minors.push(v);
  const counts = lanes.map((l) => l.casts?.length ?? 0);
  const anyIdle = lanes.some((l) => (l.idle ?? []).some(([a, b]) => b > from && a < to));
  const anyDeath = lanes.some((l) => l.deadAt != null && l.deadAt >= from && l.deadAt <= to);

  const onMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width <= 0) return;
    setHover({ t: from + ((e.clientX - r.left) / r.width) * span });
  };
  const onKey = (e: React.KeyboardEvent<HTMLOListElement>) => {
    const all = [...e.currentTarget.querySelectorAll('button')];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (at < 0 || next == null) return;
    e.preventDefault();
    all[Math.max(0, Math.min(all.length - 1, next))].focus();
  };

  return (
    <div className="ctl" onMouseLeave={() => setHover(null)}>
      {/* régua: segundos a cada 1 s, rótulo a cada 5 s; com o mouse, o instante exato */}
      <span />
      <div className="ctl-ruler" aria-hidden>
        {minors.map((v) => (
          <span key={`m${v}`} className="ctl-minor" style={{ left: `${pct(v)}%` }} />
        ))}
        {majors.map((v) => (
          <span key={`M${v}`} className="ctl-major" style={{ left: `${pct(v)}%` }}>
            <span className="ctl-major-label tabular">{tick(v)}</span>
          </span>
        ))}
        {hover != null && (
          <span className="ctl-hover-label tabular" style={{ left: `${pct(hover.t)}%`, translate: `-${pct(hover.t)}% 0` }}>
            {hover.name && `${hover.name} · `}
            {fmt(hover.t)}
          </span>
        )}
      </div>
      <span />

      {lanes.map((l, i) => {
        const rows: number[] = [];
        const placed = (l.casts ?? [])
          .filter((c) => c.t >= from && c.t <= to)
          .map((c) => {
            const x = (pct(c.t) / 100) * width;
            let row = rows.findIndex((last) => x - last >= ICON + 2);
            if (row < 0) row = rows.push(x) - 1;
            else rows[row] = x;
            return { c, row };
          });
        const stop = Math.min(stops[i] ?? 0, placed.length - 1);
        const fewer = lanes.length === 2 && i === 0 && counts[1] > 0 && counts[0] < counts[1] * 0.85;
        return (
          <div key={i} className="ctl-lane-row">
            <span className="ctl-who small muted">{l.label}</span>
            {l.casts ? (
              <div
                ref={i === 0 ? trackRef : undefined}
                className="ctl-track"
                style={{ height: Math.max(1, rows.length) * ROW + 6 }}
                onMouseMove={onMove}
              >
                {majors.map((v) => (
                  <span key={v} className="ctl-grid" style={{ left: `${pct(v)}%` }} aria-hidden />
                ))}
                {(l.idle ?? [])
                  .filter(([a, b]) => b > from && a < to)
                  .map(([a, b], k) => (
                    <span key={k} className="ctl-idle" style={{ left: `${pct(a)}%`, width: `${pct(b) - pct(a)}%` }} title={`${t.idleFor(Math.min(b, to) - Math.max(a, from))} · ${fmt(a)}`} />
                  ))}
                {zero != null && <span className="ctl-zero" style={{ left: `${pct(zero)}%` }} aria-hidden />}
                {l.deadAt != null && l.deadAt >= from && l.deadAt <= to && (
                  <span className="ctl-death" style={{ left: `${pct(l.deadAt)}%` }} title={t.died(fmt(l.deadAt))}>
                    <Skull size={12} strokeWidth={2} aria-hidden />
                  </span>
                )}
                {hover != null && <span className="ctl-hover" style={{ left: `${pct(hover.t)}%` }} aria-hidden />}
                <ol className="ctl-casts" onKeyDown={still ? undefined : onKey} aria-label={`${typeof l.label === 'string' ? l.label : ''}: ${(l.casts ?? []).map((c) => t.cast(c.name, fmt(c.t))).join(', ')}`}>
                  {placed.map(({ c, row }, k) => (
                    <li
                      key={k}
                      className={`${zero != null && c.t < zero ? 'pre' : ''} ${focus && focus !== c.name ? 'dim' : ''} ${focus === c.name ? 'on' : ''}`}
                      style={{ left: `${pct(c.t)}%`, top: row * ROW + 3 }}
                    >
                      {still ? (
                        <SpellIcon spellId={c.spellId} size={ICON} title={t.cast(c.name, fmt(c.t))} />
                      ) : (
                        <button
                          type="button"
                          tabIndex={k === stop ? 0 : -1}
                          title={t.cast(c.name, fmt(c.t))}
                          aria-label={t.cast(c.name, fmt(c.t))}
                          aria-pressed={focus === c.name}
                          onClick={() => setFocus(focus === c.name ? null : c.name)}
                          onFocus={(e) => {
                            setStops((s) => lanes.map((_, j) => (j === i ? k : (s[j] ?? 0))));
                            if (e.currentTarget.matches(':focus-visible')) setHover({ t: c.t, name: c.name });
                          }}
                          onBlur={() => setHover(null)}
                        >
                          <SpellIcon spellId={c.spellId} size={ICON} />
                        </button>
                      )}
                    </li>
                  ))}
                </ol>
              </div>
            ) : (
              <span className="small warn ctl-empty">{l.empty}</span>
            )}
            <span className={`ctl-count small tabular ${fewer ? 'warn' : 'muted'}`}>{l.casts ? t.casts(counts[i]) : ''}</span>
          </div>
        );
      })}

      {lanes.some((l) => l.casts?.length) && (
        <>
          <span />
          <p className="ctl-legend small muted">
            {anyIdle && (
              <span>
                <span className="ctl-key-idle" aria-hidden /> {t.idle}
              </span>
            )}
            {anyDeath && (
              <span>
                <Skull size={12} strokeWidth={2} className="bad" aria-hidden /> {t.death}
              </span>
            )}
            {still ? null : focus ? (
              <button type="button" className="link small" onClick={() => setFocus(null)}>
                {t.clear}
              </button>
            ) : (
              <span className="ctl-hint">{t.hint}</span>
            )}
          </p>
          <span />
        </>
      )}
    </div>
  );
}
