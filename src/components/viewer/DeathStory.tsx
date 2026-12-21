// Mortes do pull no Início: uma linha do tempo com as fases, quem morreu (ícone do que matou, anel na
// cor da classe) e onde o grupo desistiu; embaixo, a mesma história em linhas (hora · quem · para quê).
// Clicar numa marca ou numa linha leva o replay até lá.

import { useMemo, useState } from 'react';
import { Flag, ShieldOff, Skull } from 'lucide-react';
import type { Death, Pull } from '../../types';
import { axisTimes, deathGroups, deathStory, phaseBands, shortStory, STACK_MAX, storyStops, type StoryStop } from '../../lib/deathStory';
import { classColor, mmss, shortName } from '../../lib/format';
import { deathKey } from '../../lib/massDeaths';
import { PlayerName } from '../Names';
import { SpellIcon, SpellName } from '../SpellIcon';
import { useMessages } from '../../i18n';
import { viewerHomeMsg } from './ViewerHome.i18n';
import { PlayAt } from './ViewerPanels';

/** Mortes à vista antes de "Mostrar mais". */
const SHOWN = 6;
/** Distância (parte da linha) para duas marcas ficarem lado a lado. */
const PIN_GAP = 0.05;
/** Altura de cada andar de marcas (px). */
const LANE_H = 28;

const stopKey = (s: StoryStop) => `${s.kind}:${s.t}`;

export function DeathStory({ pull, decisive, onOpen, onPlay }: { pull: Pull; decisive: Death[]; onOpen: () => void; onPlay?: (t: number, guid?: string) => void }) {
  const t = useMessages(viewerHomeMsg);
  const [all, setAll] = useState(false);
  // marca e linha da mesma morte acendem juntas
  const [hot, setHot] = useState<string[]>([]);
  const span = Math.max(1, pull.durationMs);
  const at = (ms: number) => `${Math.min(100, Math.max(0, (ms / span) * 100))}%`;
  const { deaths, after, bands, stops, items, groups, axis } = useMemo(() => {
    const deaths = pull.deaths.filter((d) => !d.ignored).sort((a, b) => a.t - b.t);
    const bands = phaseBands(pull);
    return {
      deaths,
      after: pull.deaths.filter((d) => d.ignored),
      bands,
      stops: storyStops(pull),
      items: deathStory(pull),
      groups: deathGroups(deaths, PIN_GAP * span),
      axis: axisTimes(pull, bands),
    };
  }, [pull, span]);
  const big = useMemo(() => new Set(decisive.map(deathKey)), [decisive]);
  if (!items.length) return null;

  const stopName = (s: StoryStop) => (s.kind === 'call' ? t.legendCall : s.kind === 'possibleCall' ? t.possibleCall : t.legendCut);
  // o escuro no fim da linha: o trecho que não conta
  const cut = pull.success ? null : pull.cutoffT;
  // só uma etiqueta em cima da linha: a que cortou a análise (a outra está na lista)
  const flag = stops.find((s) => s.t === cut) ?? stops[0];
  const shown = all ? items : shortStory(items, SHOWN);
  const rows = Math.max(1, ...groups.map((g) => (g.length > STACK_MAX ? 1 : g.length)));
  const top = (lane: number) => lane * LANE_H + LANE_H / 2 + 4;
  const lit = (g: Death[]) => ({ onMouseEnter: () => setHot(g.map(deathKey)), onMouseLeave: () => setHot([]), onFocus: () => setHot(g.map(deathKey)), onBlur: () => setHot([]) });

  return (
    <div className="vh-deaths">
      <div className="vh-section-head">
        <span className="muted small">{t.deaths(deaths.length)}</span>
        <button className="vh-link small" onClick={onOpen}>
          {t.seeDeaths} →
        </button>
      </div>

      <div className="ds-line">
        {flag && (
          <div className="ds-flags" aria-hidden>
            <span className={`ds-flag ${flag.t / span > 0.5 ? 'left' : ''}`} style={{ left: at(flag.t) }}>
              <Flag size={12} strokeWidth={2} /> {stopName(flag)} <span className="tabular">{mmss(flag.t)}</span>
            </span>
          </div>
        )}
        <div className="ds-track" role="group" aria-label={t.deathsAria}>
          {bands.length > 0 && (
            <div className="ds-phases" aria-hidden>
              {bands.map((b) => (
                <span key={`${b.key}:${b.from}`} className="ds-phase" style={{ left: at(b.from), width: `${((b.to - b.from) / span) * 100}%` }} title={`${b.name} · ${mmss(b.from)}–${mmss(b.to)}`}>
                  {b.short}
                </span>
              ))}
            </div>
          )}
          <div className="ds-pins" style={{ height: rows * LANE_H + 8 }}>
            {bands.slice(1).map((b) => (
              <span key={b.from} className="ds-tick" style={{ left: at(b.from) }} aria-hidden />
            ))}
            {after.map((d) => (
              <span key={deathKey(d)} className="ds-after" style={{ left: at(d.t), background: classColor(d.class) }} aria-hidden />
            ))}
            {groups.map((g) => {
              if (g.length > STACK_MAX) {
                const [first, last] = [g[0], g[g.length - 1]];
                const label = `${t.deaths(g.length)} · ${mmss(first.t)}–${mmss(last.t)}`;
                return (
                  <button
                    key={deathKey(first)}
                    className={`ds-group tabular ${g.some((d) => hot.includes(deathKey(d))) ? 'hot' : ''}`}
                    // do começo ao fim do grupo, com largura mínima para o número
                    style={{ left: `clamp(24px, ${at((first.t + last.t) / 2)}, calc(100% - 24px))`, width: `max(44px, ${((last.t - first.t) / span) * 100}%)`, top: ((rows - 1) * LANE_H) / 2 + top(0) }}
                    title={label}
                    aria-label={label}
                    disabled={!onPlay}
                    onClick={() => onPlay?.(first.t, first.guid)}
                    {...lit(g)}
                  >
                    <Skull size={13} strokeWidth={2} aria-hidden /> {g.length}
                  </button>
                );
              }
              return g.map((d, lane) => {
                const key = deathKey(d);
                const label = [shortName(d.name), mmss(d.t), big.has(key) ? t.legendDecisive : null].filter(Boolean).join(' · ');
                return (
                  <button
                    key={key}
                    className={`ds-pin ${big.has(key) ? 'big' : ''} ${hot.includes(key) ? 'hot' : ''}`}
                    style={{ left: at(d.t), top: top(lane), color: classColor(d.class) }}
                    aria-label={[label, d.killingBlow?.spellName].filter(Boolean).join(' · ')}
                    disabled={!onPlay}
                    onClick={() => onPlay?.(d.t, d.guid)}
                    {...lit([d])}
                  >
                    {d.killingBlow ? <SpellIcon spellId={d.killingBlow.spellId} size={20} title={label} /> : <Skull size={13} strokeWidth={2} aria-hidden />}
                  </button>
                );
              });
            })}
          </div>
          {cut != null && <span className="ds-dim" style={{ left: at(cut) }} aria-hidden />}
          {stops.map((s) => (
            <span key={stopKey(s)} className={`ds-stop ${s.t === flag?.t ? '' : 'soft'}`} style={{ left: at(s.t) }} aria-hidden />
          ))}
        </div>
        <div className="ds-axis muted small tabular" aria-hidden>
          {axis.map((ms, i) => (
            <span key={ms} className={i === 0 ? 'first' : i === axis.length - 1 ? 'last' : ''} style={{ left: at(ms) }}>
              {mmss(ms)}
            </span>
          ))}
        </div>
      </div>

      <ul className="ds-list">
        {shown.map((it) => {
          if (it.kind === 'more')
            return (
              <li key="more" className="ds-row">
                <span />
                <button className="vh-link small ds-more" onClick={() => setAll(true)}>
                  {t.showMore(it.count)}
                </button>
              </li>
            );
          const go = onPlay && (() => onPlay(it.t, it.kind === 'death' ? it.death.guid : undefined));
          if (it.kind === 'stop')
            return (
              <li key={stopKey(it.stop)} className={`ds-row stop ${go ? 'clickable' : ''}`} onClick={go}>
                <span className="ds-time tabular">{mmss(it.t)}</span>
                <span className="ds-stop-name">
                  <Flag size={14} strokeWidth={2} aria-hidden /> {stopName(it.stop)}
                </span>
                <span className="ds-what muted small">
                  {[it.stop.stopped ? t.stoppedPlaying(it.stop.stopped) : null, it.stop.after ? t.deathsAfter(it.stop.after) : null].filter(Boolean).join(' · ')}
                </span>
                {go && <PlayAt onPlay={go} stop />}
              </li>
            );
          const d = it.death;
          const key = deathKey(d);
          const free = d.defensivesAvailable.filter((x) => x.kind === 'personal');
          return (
            <li key={key} className={`ds-row ${go ? 'clickable' : ''} ${hot.includes(key) ? 'hot' : ''}`} onClick={go} onMouseEnter={() => setHot([key])} onMouseLeave={() => setHot([])}>
              <span className="ds-time tabular">{mmss(d.t)}</span>
              <PlayerName name={d.name} guid={d.guid} cls={d.class} />
              <span className="ds-what">
                {d.killingBlow ? <SpellName spellId={d.killingBlow.spellId} name={d.killingBlow.spellName} size={20} /> : <span className="muted small">{t.unknownBlow}</span>}
                {free.length > 0 && (
                  <span className="ds-free small" title={free.map((x) => x.name).join(', ')}>
                    <ShieldOff size={13} strokeWidth={1.75} aria-hidden /> {t.unusedDef(free.length)}
                  </span>
                )}
              </span>
              {go && <PlayAt onPlay={go} stop />}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
