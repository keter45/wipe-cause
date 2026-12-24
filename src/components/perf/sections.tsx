// Seções da comparação de desempenho: a tela e o cartão de compartilhar usam as mesmas.

import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { mmss } from '../../lib/format';
import { BURST_LEAD_MS, BURST_WINDOW_MS, compareRotation, detectCooldowns, isHealer, type BurstSide, type BurstWindow, type Sample } from '../../lib/performance';
import { CastTimeline } from './CastTimeline';
import { SpellName } from '../SpellIcon';
import { signedSec } from './CooldownCompare';
import { messagesOf, useMessages } from '../../i18n';
import { perfViewMsg } from './perf.i18n';
import { Stat as StatCard, type Tone } from '../ui/Stat';

/** Número seu × da referência, no cartão comum de números. */
/** `sub` troca o "referência: X" (o robô diz "robô: X"). */
export function Stat({ label, mine, ref, tone = '', extra, sub }: { label: string; mine: string; ref: string; tone?: string; extra?: string; sub?: (ref: string) => string }) {
  const t: Tone = tone === 'bad' ? 'bad' : tone === 'warn' ? 'warn' : tone === 'good' ? 'good' : 'neutral';
  return <StatCard label={label} value={mine} delta={extra} sub={(sub ?? messagesOf(perfViewMsg).refValue)(ref)} tone={t} />;
}

// ---- janelas de burst

/** Posição (%) na janela de −3s a +20s. */
const signedS = (ms: number) => `${ms < 0 ? '−' : '+'}${(Math.abs(ms) / 1000).toFixed(1)}s`;

/**
 * Casts da janela no tempo, na mesma linha do tempo dos trechos: você em cima, a referência
 * embaixo, a régua em segundos desde o uso. `idle`: o tempo parado de cada um no pull (ms do pull).
 */
export function BurstCompare({ w, idle }: { w: BurstWindow; idle?: { mine?: [number, number][]; ref?: [number, number][] } }) {
  const t = useMessages(perfViewMsg);
  const side = (s: BurstSide | null, xs?: [number, number][]) => ({
    casts: s ? s.casts.map((c) => ({ spellId: c.spellId, name: c.name, t: c.dt })) : null,
    idle: s && xs ? xs.map(([a, b]) => [a - s.start, b - s.start] as [number, number]) : undefined,
    empty: t.notUsedCd,
  });
  return (
    <div className="burst-compare">
      <CastTimeline
        from={-BURST_LEAD_MS}
        to={BURST_WINDOW_MS}
        zero={0}
        lanes={[
          { label: t.you, ...side(w.mine, idle?.mine) },
          { label: t.reference, ...side(w.ref, idle?.ref) },
        ]}
        fmt={signedS}
        tick={(x) => (x === 0 ? t.use : `${x < 0 ? '−' : '+'}${Math.abs(x) / 1000}s`)}
      />
      {w.mine && w.ref && (
        <p className="muted small">{t.burstLine(w.mine.casts.length, w.ref.casts.length, signedSec(w.mine.start - w.ref.start), mmss(w.mine.start), mmss(w.ref.start))}</p>
      )}
    </div>
  );
}

// ---- rotação

export function Rotation({ me, ref_, cds, expanded = false }: { me: Sample; ref_: Sample; cds: ReturnType<typeof detectCooldowns>; expanded?: boolean }) {
  const rows = compareRotation(me, ref_, cds);
  const [open, setShowAll] = useState(false);
  const showAll = open || expanded;
  if (rows.length === 0) return null;
  const core = rows.filter((r) => r.core);
  const shown = showAll ? rows : core;
  const t = messagesOf(perfViewMsg);
  const healer = isHealer(me.player);
  return (
    <section className="perf-section">
      <h4>{t.rotation}</h4>
      <div className="table-scroll">
        <table className="perf-table">
          <thead>
            <tr>
              <th>{t.ability}</th>
              <th className="num">{t.youPerMin}</th>
              <th className="num">{t.refPerMin}</th>
              <th className="num">{t.shareYou(healer)}</th>
              <th className="num">{t.shareRef}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.spellId}>
                <td>
                  <SpellName spellId={r.spellId} name={r.name} size={16} />
                </td>
                <td className="num">{r.mineCpm.toFixed(1)}</td>
                <td className="num muted">{r.refCpm.toFixed(1)}</td>
                <td className="num">{r.mineShare != null ? `${r.mineShare.toFixed(1)}%` : '—'}</td>
                <td className="num muted">{r.refShare != null ? `${r.refShare.toFixed(1)}%` : '—'}</td>
                <td className={`small ${r.flag === 'missing' || r.flag === 'low' ? 'warn' : 'muted'}`}>{r.flag ? t.flags[r.flag] : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!expanded && core.length < rows.length && (
        <button className="link small more-toggle" onClick={() => setShowAll(!showAll)} aria-expanded={showAll}>
          <ChevronDown size={14} strokeWidth={1.5} className={`chev-down ${showAll ? 'open' : ''}`} aria-hidden />
          {showAll ? t.onlyRotation : t.showUtility(rows.length - core.length)}
        </button>
      )}
    </section>
  );
}
