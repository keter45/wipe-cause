// Os painéis do resumo da noite e do resumo do boss, e a lista de cartões de cada tela
// (docs/designs/page-share.md): a tela (NightSummary) e o Compartilhar (lib/sharePosts) desenham
// os mesmos componentes; no compartilhar, no modo parado (ui/Still).

import { useState, type ReactNode } from 'react';
import { Award as AwardIcon, ChevronRight, EyeOff, Hand, Handshake, HeartPulse, ShieldCheck, ShieldOff, Skull, Swords, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { Pull } from '../types';
import { classColor, clockAt, clockOf, mmss, num, pct, shortName, longDuration } from '../lib/format';
import { bossKey, groupByBoss, summarizeNight, topBy, type Gap, type NightSummary as Summary, type PlayerNight } from '../lib/night';
import { raidOnly } from '../lib/content';
import { BossName } from './Names';
import { lowestBossHp } from '../lib/verdict';
import { pullColor } from '../lib/pullColors';
import { phaseCountOf, progressLabel, pullProgress, reachedPhase } from '../lib/phases';
import { SpellName } from './SpellIcon';
import { scoreTier } from '../lib/score';
import { mechanicSpellId } from '../lib/spells';
import { Stat, StatGrid } from './ui/Stat';
import { NightPhaseTimes } from './PhaseTimes';
import { NightStackOrigins } from './StackOrigins';
import { RaidBot } from './perf/RaidBot';
import { MetricCard } from './BossMetrics';
import { metricNight, savedBossMetrics, type MetricNight } from '../lib/bossMetrics';
import { messagesOf, useMessages } from '../i18n';
import { nightMsg } from './NightSummary.i18n';
import { shareMsg } from './share/share.i18n';
import { Hint } from './ui/Hint';
import { HealNotePanel } from './HealNotePanel';
import { DeathSeverityCard } from './DeathSeverityCard';
import { CollapseButton, CollapsiblePanel, useCollapsed } from './CollapsiblePanel';
import { SortTh, useSort } from './ui/SortTh';
import { metricSectionId, type PageSection } from '../lib/pageShare';

export function endClock(s: Summary): string {
  return s.pulls.length ? clockAt(s.endMs, s.pulls[0].tzOffsetHours) : '';
}

const duration = longDuration;

const clock = (p: Pull) => clockOf(p);

const noop = () => {};

/** Ícone de cada mecânica (vem das regras do boss). */
export function mechanicSpellIds(pulls: Pull[]) {
  const m = new Map<string, number>();
  for (const p of pulls) for (const x of p.mechanics) if (x.spellId != null) m.set(x.key, x.spellId);
  return m;
}

// ---------------------------------------------------------------------------
// Cartões de cada tela

/** O que a tela passa aos cartões (no compartilhar, nada: os cliques não fazem nada). */
export interface SectionHandlers {
  onSelectPull?: (id: number) => void;
  onSelectBoss?: (key: string) => void;
  live?: boolean;
}

/** Os cartões da visão geral da noite (só raid), na ordem da tela. */
export function nightSections(allPulls: Pull[], h: SectionHandlers = {}): PageSection[] {
  const pulls = raidOnly(allPulls);
  if (!pulls.length) return [];
  const s = summarizeNight(pulls);
  const t = messagesOf(nightMsg);
  const ts = messagesOf(shareMsg).sections;
  const onSelect = h.onSelectPull ?? noop;
  return [
    { id: 'night.time', title: t.nightTime, byDefault: true, render: () => <NightTimePanel s={s} /> },
    { id: 'night.bosses', title: ts.bosses, byDefault: true, render: () => <NightBossCards pulls={pulls} onSelectBoss={h.onSelectBoss ?? noop} /> },
    {
      id: 'night.timeline',
      title: t.nightTimeline,
      byDefault: false,
      render: () => (
        <CollapsiblePanel storageKey="summary.night-timeline" title={<>{t.nightTimeline} <Hint>{t.timelineHint}</Hint></>}>
          <Timeline s={s} onSelect={onSelect} />
          <GapList s={s} />
        </CollapsiblePanel>
      ),
    },
    { id: 'night.deaths', title: ts.deaths, byDefault: true, render: () => <DeathSeverityCard pulls={pulls} mode="night" /> },
  ];
}

/** As métricas do grupo que o usuário escolheu para este boss, cada uma um cartão. */
export function bossMetricNights(pulls: Pull[]): MetricNight[] {
  const enc = pulls[0]?.encounterId ?? 0;
  return savedBossMetrics(enc)
    .map((k) => metricNight(pulls, k))
    .filter((m): m is MetricNight => m != null);
}

/** Os cartões do resumo de um boss, na ordem da tela; uma seção por métrica do grupo. */
export function bossSections(pulls: Pull[], h: SectionHandlers = {}): PageSection[] {
  if (!pulls.length) return [];
  const s = summarizeNight(pulls);
  const t = messagesOf(nightMsg);
  const ts = messagesOf(shareMsg).sections;
  const spellIds = mechanicSpellIds(pulls);
  const onSelect = h.onSelectPull ?? noop;
  const topCause = s.causes.find((c) => c.triggers > 0) ?? s.causes[0];
  const enc = pulls[0].encounterId;
  return [
    { id: 'boss.stats', title: ts.stats, byDefault: true, render: () => <BossStats s={s} onSelectPull={onSelect} /> },
    ...(topCause
      ? [
          {
            id: 'boss.topCause',
            title: t.topCauseTitle,
            byDefault: true,
            render: () => (
              <CollapsiblePanel storageKey="summary.top-cause" title={t.topCauseTitle} className="hero-cause">
                <div className="hero-figure">
                  <SpellName spellId={spellIds.get(topCause.key)} name={topCause.name} size={30} />
                </div>
                <p className="muted">
                  {topCause.triggers > 0 && t.triggerIn(topCause.triggers, s.wipes, Math.round((topCause.triggers / Math.max(1, s.wipes)) * 100))}
                  {t.linked(topCause.deaths, topCause.failures)}
                </p>
              </CollapsiblePanel>
            ),
          },
        ]
      : []),
    {
      id: 'boss.progress',
      title: t.progress,
      byDefault: true,
      render: () => (
        <CollapsiblePanel storageKey="summary.progress" title={<>{t.progress} <Hint>{t.progressHint}</Hint></>}>
          <ProgressChart pulls={s.pulls} onSelect={onSelect} bestId={s.best?.pull.id} />
        </CollapsiblePanel>
      ),
    },
    ...bossMetricNights(s.pulls).map(
      (m): PageSection => ({ id: metricSectionId(enc, m.key), title: m.name, byDefault: true, group: 'metrics', render: () => <MetricCard m={m} onSelectPull={onSelect} /> }),
    ),
    { id: 'boss.phases', title: ts.phases, byDefault: false, render: () => <NightPhaseTimes pulls={s.pulls} onSelectPull={onSelect} /> },
    { id: 'boss.stacks', title: ts.stacks, byDefault: false, render: () => <NightStackOrigins pulls={s.pulls} /> },
    {
      id: 'boss.causes',
      title: t.causes,
      byDefault: true,
      render: () => (
        <CollapsiblePanel storageKey="summary.causes" title={t.causes}>
          <CausesTable s={s} spellIds={spellIds} />
        </CollapsiblePanel>
      ),
    },
    {
      id: 'boss.timeline',
      title: t.timeline,
      byDefault: false,
      render: () => (
        <CollapsiblePanel storageKey="summary.timeline" title={<>{t.timeline} <Hint>{t.timelineHint}</Hint></>}>
          <Timeline s={s} onSelect={onSelect} />
          <GapList s={s} />
        </CollapsiblePanel>
      ),
    },
    {
      id: 'boss.villains',
      title: t.villains,
      byDefault: false,
      render: () => <Awards storageKey="summary.villains" title={t.villains} tone="bad" players={s.players} awards={villainAwards()} overall={(p) => p.villainScore} overallLabel={t.villainOverall} reasons={villainReasons} />,
    },
    {
      id: 'boss.heroes',
      title: t.heroes,
      byDefault: false,
      render: () => <Awards storageKey="summary.heroes" title={t.heroes} tone="good" players={s.players} awards={heroAwards()} overall={(p) => p.heroScore} overallLabel={t.heroOverall} reasons={heroReasons} />,
    },
    { id: 'boss.bot', title: ts.bot, byDefault: false, render: () => <RaidBot pulls={s.pulls} /> },
    {
      id: 'boss.scoreboard',
      title: t.scoreboard,
      byDefault: true,
      render: () => (
        <CollapsiblePanel storageKey="summary.scoreboard" title={t.scoreboard}>
          <Scoreboard players={s.players} />
        </CollapsiblePanel>
      ),
    },
    { id: 'boss.healNote', title: ts.healNote, byDefault: false, render: () => <HealNotePanel pulls={s.pulls} live={h.live} collapsible /> },
  ];
}

// ---------------------------------------------------------------------------
// Painéis

/** Tempo da noite: raid, combate, pausas e intervalos. */
function NightTimePanel({ s }: { s: Summary }) {
  const t = useMessages(nightMsg);
  return (
    <CollapsiblePanel storageKey="summary.night-time" title={t.nightTime}>
      <StatGrid>
        <Stat label={t.raidTime} value={duration(s.totalMs)} sub={`${clock(s.pulls[0])} → ${endClock(s)}`} />
        <Stat label={t.inCombat} value={s.totalMs ? `${Math.round((s.combatMs / s.totalMs) * 100)}%` : '—'} sub={duration(s.combatMs)} />
        <Stat label={t.downtime} value={duration(s.downtimeMs)} sub={t.breaks(s.gaps.filter((g) => g.isBreak).length)} />
        <Stat label={t.avgGap} value={mmss(s.avgGapMs)} sub={t.median(mmss(s.medianGapMs))} />
        <Stat label={t.longestGap} value={s.longestGap ? mmss(s.longestGap.ms) : '—'} sub={s.longestGap ? t.after(pullName(s.longestGap.after, true), s.longestGap.isBreak) : undefined} />
      </StatGrid>
    </CollapsiblePanel>
  );
}

/** Um cartão por boss da noite, que abre o resumo dele. */
function NightBossCards({ pulls, onSelectBoss }: { pulls: Pull[]; onSelectBoss: (key: string) => void }) {
  const t = useMessages(nightMsg);
  const spellIds = mechanicSpellIds(pulls);
  const bosses = groupByBoss(pulls).map((g) => ({ ...g, s: summarizeNight(g.pulls) }));
  return (
    <section className="boss-cards" aria-label={t.bossesAria}>
      {bosses.map(({ key, s: b }) => {
        const top = b.causes.find((c) => c.triggers > 0);
        return (
          <button key={key} className="panel boss-card" onClick={() => onSelectBoss(key)}>
            <span className="boss-card-title">
              <BossName encounterId={b.pulls[0]?.encounterId} name={key} size={22} />
            </span>
            <span className="boss-card-result">{b.kills ? 'Kill' : b.best ? t.best(b.best.label) : '—'}</span>
            <span className="muted small">{t.bossCardLine(b.pulls.length, b.wipes, duration(b.combatMs), clock(b.pulls[0]), endClock(b))}</span>
            {top ? (
              <span className="small boss-card-cause">
                {t.topCause} <SpellName spellId={spellIds.get(top.key)} name={top.name} /> ({top.triggers}/{b.wipes} wipes)
              </span>
            ) : (
              <span className="muted small">{t.noTrigger}</span>
            )}
            <span className="boss-card-open small">
              {t.openBoss} <ChevronRight size={14} strokeWidth={1.5} aria-hidden />
            </span>
          </button>
        );
      })}
    </section>
  );
}

/** Os números do boss na noite: pulls, melhor pull, tempo, combate e intervalos. */
function BossStats({ s, onSelectPull }: { s: Summary; onSelectPull: (id: number) => void }) {
  const t = useMessages(nightMsg);
  return (
    <StatGrid>
      <Stat label={t.pulls} value={String(s.pulls.length)} sub={t.wipesKills(s.wipes, s.kills)} />
      <Stat
        label={t.bestPull}
        value={s.kills ? 'Kill' : s.best ? s.best.label : '—'}
        sub={s.best ? t.pullAt(s.best.pull.pullNumber, clock(s.best.pull)) : undefined}
        onClick={s.best ? () => onSelectPull(s.best!.pull.id) : undefined}
      />
      <Stat label={t.bossTime} value={duration(s.totalMs)} sub={`${clock(s.pulls[0])} → ${endClock(s)}`} />
      <Stat label={t.inCombat} value={s.totalMs ? `${Math.round((s.combatMs / s.totalMs) * 100)}%` : '—'} sub={duration(s.combatMs)} />
      <Stat label={t.avgGap} value={mmss(s.avgGapMs)} sub={t.median(mmss(s.medianGapMs))} />
      <Stat label={t.longestGap} value={s.longestGap ? mmss(s.longestGap.ms) : '—'} sub={s.longestGap ? t.afterPull(s.longestGap.after.pullNumber, s.longestGap.isBreak) : undefined} />
    </StatGrid>
  );
}

// ---------------------------------------------------------------------------
// Gráficos (SVG simples, uma série; tooltip por marca)

interface Tip {
  x: number;
  y: number;
  content: ReactNode;
}

export function ProgressChart({ pulls, onSelect, bestId }: { pulls: Pull[]; onSelect: (id: number) => void; bestId?: number }) {
  const [tip, setTip] = useState<Tip | null>(null);
  const W = 760;
  const H = 180;
  const pad = { l: 34, r: 8, t: 14, b: 22 };
  const band = (W - pad.l - pad.r) / Math.max(1, pulls.length);
  const phases = phaseCountOf(pulls);
  const barW = Math.min(24, band - 2);
  const y = (v: number) => pad.t + (1 - v / 100) * (H - pad.t - pad.b);
  const base = y(0);

  return (
    <div className="chart" onMouseLeave={() => setTip(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={messagesOf(nightMsg).progressAria}>
        {[0, 25, 50, 75, 100].map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} className="grid" />
            <text x={pad.l - 6} y={y(v) + 3} className="axis" textAnchor="end">
              {v}%
            </text>
          </g>
        ))}
        {pulls.map((p, i) => {
          // até onde foi na luta toda (fases passadas + vida da fase): mais alto = mais perto do kill
          const progress = pullProgress(p, phases) * 100;
          const cx = pad.l + band * i + band / 2;
          const top = y(progress);
          const h = Math.max(p.success ? 0 : 1, base - top);
          const label = p.success ? 'Kill' : p.id === bestId ? progressLabel(p) : null;
          return (
            <g
              key={p.id}
              className="bar-hit"
              tabIndex={0}
              onClick={() => onSelect(p.id)}
              onKeyDown={(e) => e.key === 'Enter' && onSelect(p.id)}
              onMouseMove={(e) => setTip({ x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY, content: pullTip(p) })}
              onFocus={() => setTip({ x: (cx / W) * 100, y: 10, content: pullTip(p) })}
            >
              <rect x={cx - band / 2} y={pad.t} width={band} height={base - pad.t} fill="transparent" />
              {p.success ? (
                <circle cx={cx} cy={base - 6} r={5} className="mark-good" style={{ fill: pullColor(p) }} />
              ) : (
                <path d={roundedTop(cx - barW / 2, top, barW, h)} className={p.id === bestId ? 'mark mark-best' : 'mark'} style={{ fill: pullColor(p) }} />
              )}
              {label && (
                <text x={cx} y={p.success ? base - 16 : top - 4} className="value-label" textAnchor="middle">
                  {label}
                </text>
              )}
              {(pulls.length <= 30 || i % 2 === 0) && (
                <text x={cx} y={H - 6} className="axis" textAnchor="middle">
                  {p.pullNumber}
                </text>
              )}
            </g>
          );
        })}
        <line x1={pad.l} x2={W - pad.r} y1={base} y2={base} className="baseline" />
      </svg>
      {tip && <Tooltip tip={tip} />}
    </div>
  );
}

function pullTip(p: Pull) {
  const t = messagesOf(nightMsg);
  const phase = p.success ? null : reachedPhase(p);
  return (
    <>
      <strong>{p.success ? 'Kill' : phase ? `${phase.name} · ${t.hp(pct(lowestBossHp(p)))}` : t.hp(pct(lowestBossHp(p)))}</strong>
      <span>
        {pullName(p, true)} · {clock(p)} · {mmss(p.durationMs)}
      </span>
      {p.trigger && (
        <span>
          {t.trigger} <SpellName spellId={mechanicSpellId(p, p.trigger.key)} name={p.trigger.name} size={14} />
        </span>
      )}
      <span>{t.deaths(p.deaths.filter((d) => !d.ignored).length)}</span>
    </>
  );
}

/** Coluna com o topo arredondado (4px) e base reta. */
function roundedTop(x: number, y: number, w: number, h: number) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

function Tooltip({ tip }: { tip: Tip }) {
  return (
    <div className="chart-tip" style={{ left: tip.x + 12, top: tip.y + 12 }} role="status">
      {tip.content}
    </div>
  );
}

/** As cores de --viz-series e --kill (styles.css). */
const TIMELINE_PULL = '#3987e5';
const TIMELINE_KILL = '#4cc38a';

export function Timeline({ s, onSelect }: { s: Summary; onSelect: (id: number) => void }) {
  const [tip, setTip] = useState<Tip | null>(null);
  if (!s.pulls.length) return null;
  const W = 760;
  const H = 40;
  const x = (t: number) => ((t - s.startMs) / Math.max(1, s.totalMs)) * W;

  return (
    <div className="chart" onMouseLeave={() => setTip(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={messagesOf(nightMsg).timelineAria}>
        <line x1={0} x2={W} y1={H / 2} y2={H / 2} className="grid" />
        {s.gaps
          .filter((g) => g.isBreak)
          .map((g) => {
            const x1 = x(g.after.startMs + g.after.durationMs);
            const x2 = x(g.before.startMs);
            return (
              <text key={g.after.id} x={(x1 + x2) / 2} y={H / 2 - 8} className="axis" textAnchor="middle">
                {messagesOf(nightMsg).pauseMin(Math.round(g.ms / 60_000))}
              </text>
            );
          })}
        {s.pulls.map((p) => {
          const x1 = x(p.startMs);
          const w = Math.max(2, x(p.startMs + p.durationMs) - x1 - 1);
          return (
            <rect
              key={p.id}
              x={x1}
              y={H / 2 - 6}
              width={w}
              height={12}
              rx={2}
              className={p.success ? 'mark-good bar-hit' : 'mark bar-hit'}
              // cor em linha: o gerador de imagem (compartilhar) não aplica fill de SVG vindo de classe
              fill={p.success ? TIMELINE_KILL : TIMELINE_PULL}
              tabIndex={0}
              onClick={() => onSelect(p.id)}
              onMouseMove={(e) =>
                setTip({
                  x: e.nativeEvent.offsetX,
                  y: e.nativeEvent.offsetY,
                  content: pullTip(p),
                })
              }
            />
          );
        })}
      </svg>
      {tip && <Tooltip tip={tip} />}
    </div>
  );
}

/** "pull 12" dentro de um boss; "The Twin Fangs 12" quando a tela mistura bosses. */
function pullName(p: Pull, withBoss: boolean): string {
  return withBoss ? `${p.encounterName} ${p.pullNumber}` : messagesOf(nightMsg).pull(p.pullNumber);
}

function gapLabel(g: Gap): string {
  const t = messagesOf(nightMsg);
  if (bossKey(g.after) !== bossKey(g.before)) return t.bossSwap(pullName(g.after, true), pullName(g.before, true));
  return t.between(g.after.pullNumber, g.before.pullNumber);
}

export function GapList({ s }: { s: Summary }) {
  const longest = [...s.gaps].sort((a, b) => b.ms - a.ms).slice(0, 3);
  if (!longest.length) return null;
  return (
    <ul className="plain small gap-list">
      {longest.map((g) => (
        <li key={g.after.id}>
          <span className="muted">
            {clock(g.after)} → {clock(g.before)}
          </span>{' '}
          <strong>{mmss(g.ms)}</strong> {gapLabel(g)}
          {g.isBreak && <span className="chip">{messagesOf(nightMsg).pause}</span>}
        </li>
      ))}
    </ul>
  );
}

export function CausesTable({ s, spellIds }: { s: Summary; spellIds: Map<string, number> }) {
  const rows = s.causes.filter((c) => c.triggers || c.deaths).slice(0, 8);
  const t = messagesOf(nightMsg);
  if (!rows.length) return <p className="muted small">{t.noRules}</p>;
  const max = Math.max(...rows.map((c) => c.triggers), 1);
  return (
    <table className="causes">
      <thead>
        <tr>
          <th>{t.mechanic}</th>
          <th>{t.wipeTrigger}</th>
          <th className="num">{t.deathsCol}</th>
          <th className="num">{t.failuresCol}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((c) => (
          <tr key={c.key}>
            <td>
              <SpellName spellId={spellIds.get(c.key)} name={c.name} />
            </td>
            <td>
              <span className="inline-bar">
                <span style={{ width: `${(c.triggers / max) * 100}%` }} />
              </span>
              <span className="num-inline">{c.triggers}</span>
            </td>
            <td className="num">{c.deaths}</td>
            <td className="num">{c.failures}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------------------
// Vilões e mocinhos

interface Award {
  icon: LucideIcon;
  label: string;
  score: (p: PlayerNight) => number;
  format: (p: PlayerNight) => string;
}

export function villainAwards(): Award[] {
  const a = messagesOf(nightMsg).awards;
  return [
    { icon: Skull, label: a.decisive, score: (p) => p.decisiveDeaths, format: (p) => a.decisiveFmt(p.decisiveDeaths, p.pulls) },
    { icon: TriangleAlert, label: a.mechanics, score: (p) => p.mechanicErrorsWeighted, format: (p) => a.mechanicsFmt(p.mechanicErrors) },
    { icon: ShieldOff, label: a.noDefensive, score: (p) => p.deathsNoDefensive, format: (p) => `${p.deathsNoDefensive}×` },
    { icon: EyeOff, label: a.idle, score: (p) => p.idleInterruptPulls, format: (p) => a.idleFmt(p.idleInterruptPulls) },
  ];
}

export function heroAwards(): Award[] {
  const a = messagesOf(nightMsg).awards;
  return [
    { icon: Hand, label: a.interrupts, score: (p) => p.interrupts, format: (p) => a.interruptsFmt(p.interrupts) },
    { icon: Handshake, label: a.assists, score: (p) => p.assists, format: (p) => a.assistsFmt(p.assists) },
    { icon: AwardIcon, label: a.score, score: (p) => (p.pulls >= 3 ? p.avgScore : 0), format: (p) => a.scoreFmt(Math.round(p.avgScore), p.pulls) },
    { icon: ShieldCheck, label: a.clean, score: (p) => p.cleanPulls, format: (p) => a.cleanFmt(p.cleanPulls, p.pulls) },
    { icon: Swords, label: a.dps, score: (p) => (p.role === 'dps' ? p.avgDps : 0), format: (p) => num(p.avgDps) },
    { icon: HeartPulse, label: a.hps, score: (p) => (p.role === 'healer' ? p.avgHps : 0), format: (p) => num(p.avgHps) },
  ];
}

export function villainReasons(p: PlayerNight): string {
  const r = messagesOf(nightMsg).villainReasons;
  return [
    p.decisiveDeaths && r.decisive(p.decisiveDeaths),
    p.mechanicErrors && r.mechanics(p.mechanicErrors),
    p.deathsNoDefensive && r.noDefensive(p.deathsNoDefensive),
    p.idleInterruptPulls && r.idle(p.idleInterruptPulls),
  ]
    .filter(Boolean)
    .join(' · ');
}

export function heroReasons(p: PlayerNight): string {
  const r = messagesOf(nightMsg).heroReasons;
  return [r.clean(p.cleanPulls, p.pulls), p.interrupts && r.interrupts(p.interrupts), p.assists && r.assists(p.assists)].filter(Boolean).join(' · ');
}

export function Awards(props: {
  storageKey: string;
  title: string;
  tone: 'good' | 'bad';
  players: PlayerNight[];
  awards: Award[];
  overall: (p: PlayerNight) => number;
  overallLabel: string;
  reasons: (p: PlayerNight) => string;
}) {
  const [open, toggle] = useCollapsed(props.storageKey);
  const winner = topBy(props.players, props.overall, 1)[0];
  return (
    <section className={`panel awards ${props.tone}`}>
      <header className="assign-head">
        <h3>{props.title}</h3>
        <CollapseButton open={open} onToggle={toggle} />
      </header>
      {open && (
        <>
          {winner && (
            <div className="award-winner">
              <span className="muted small">{props.overallLabel}</span>
              <strong style={{ color: classColor(winner.class) }}>{shortName(winner.name)}</strong>
              <span className="muted small">{props.reasons(winner)}</span>
            </div>
          )}
          <ul className="plain award-list">
            {props.awards.map((a) => {
              const top = topBy(props.players, a.score, 3);
              return (
                <li key={a.label}>
                  <span className="award-label">
                    <a.icon size={14} strokeWidth={1.5} className="inline-icon" aria-hidden /> {a.label}
                  </span>
                  <span className="award-people">
                    {top.length === 0 ? (
                      <span className="muted">{messagesOf(nightMsg).nobody}</span>
                    ) : (
                      top.map((p, i) => (
                        <span key={p.guid} className={i === 0 ? 'first' : 'muted'}>
                          <span style={{ color: classColor(p.class) }}>{shortName(p.name)}</span> {a.format(p)}
                        </span>
                      ))
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

type SortKey = 'name' | 'avgScore' | 'deaths' | 'decisiveDeaths' | 'mechanicErrors' | 'deathsNoDefensive' | 'interrupts' | 'assists' | 'cleanPulls' | 'avgDps' | 'avgHps';
const SORT_KEYS: SortKey[] = ['name', 'avgScore', 'deaths', 'decisiveDeaths', 'mechanicErrors', 'deathsNoDefensive', 'interrupts', 'assists', 'cleanPulls', 'avgDps', 'avgHps'];

function columns(): { key: SortKey; label: string; title?: string }[] {
  const c = messagesOf(nightMsg).cols as Record<string, string>;
  return SORT_KEYS.map((key) => ({ key, label: c[key], title: c[`${key}Title`] }));
}

export function Scoreboard({ players }: { players: PlayerNight[] }) {
  // nome de A a Z; nota, pior primeiro; os outros números, do maior
  const sort = useSort<SortKey>('decisiveDeaths', (k) => (k === 'name' || k === 'avgScore' ? 1 : -1));
  const rows = [...players].sort((a, b) => sort.compare(a[sort.key], b[sort.key]));
  return (
    <table className="players scoreboard">
      <thead>
        <tr>
          {columns().map((c) => (
            <SortTh key={c.key} k={c.key} sort={sort} className={c.key === 'name' ? '' : 'num'} title={c.title}>
              {c.label}
            </SortTh>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((p) => (
          <tr key={p.guid}>
            <td style={{ color: classColor(p.class) }}>{shortName(p.name)}</td>
            <td className="num">
              <span className={`score-pill ${scoreTier(p.avgScore)}`}>{Math.round(p.avgScore)}</span>
            </td>
            <td className="num">{p.deaths}</td>
            <td className="num">{p.decisiveDeaths || ''}</td>
            <td className="num">{p.mechanicErrors || ''}</td>
            <td className="num">{p.deathsNoDefensive || ''}</td>
            <td className="num">{p.interrupts || ''}</td>
            <td className="num">{p.assists || ''}</td>
            <td className="num">
              {p.cleanPulls}/{p.pulls}
            </td>
            <td className="num">{p.avgDps >= 1000 ? num(p.avgDps) : ''}</td>
            <td className="num">{p.avgHps >= 1000 ? num(p.avgHps) : ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

