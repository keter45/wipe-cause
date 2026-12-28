// Painéis do Resumo do tier (docs/designs/tier-review.md). Gráficos simples em HTML/SVG: barras,
// pontos, calendário e linha do tempo; todo boss com ícone, toda habilidade com ícone e nome, todo
// player na cor da classe (regra 5).

import type { ReactNode } from 'react';
import { useId, useState } from 'react';
import { Coffee, History, Repeat, Star } from 'lucide-react';
import { BossIcon, BossName, PlayerName } from './Names';
import { SpellIcon, SpellName } from './SpellIcon';
import { useMessages } from '../i18n';
import { tierMsg, type MemeArgs } from './TierView.i18n';
import { classColor, decimals, mmss, num } from '../lib/format';
import { bossName, tierReleaseMs, type Tier } from '../lib/raids';
import { tierLabel, tierScopeMsg } from '../lib/tierScope';
import { TierStatusBadge } from './TierPicker';

/** Porcentagem no formato do idioma (0,16% / 0.16%). */
const fmtPct = (v: number | null, digits = 1) => (v == null ? '—' : `${decimals(v, digits)}%`);
import { COMPARE_GROUPS, type BossFacts, type BossProg, type CompareGroup, type Meme, type MissingNight, type RioRanks, type TierAward, type TierFacts, type TierTitle, type TierTimes, type TypicalRange, type Versus } from '../lib/tierReview';
import type { ProgAwardWinner } from '../lib/trends';
import { Bar } from './ui/Bar';

const DAY_MS = 86_400_000;
const nightMs = (night: string) => Date.parse(`${night}T12:00:00Z`);

// ---------------------------------------------------------------- cabeçalho

export function TierHero(props: {
  raidName: string;
  /** "Midnight · Temporada 2" (docs/designs/raid-tiers.md) */
  tierName?: string;
  /** tier com várias raides: de qual raide é a colocação */
  ranksOf?: string | null;
  guild: { name: string; realm: string; region: string } | null;
  progress: string;
  lastKill: string | null;
  ranks: RioRanks | null;
  ranksState: 'loading' | 'ready' | 'none';
}) {
  const t = useMessages(tierMsg);
  const { ranks, guild } = props;
  const kicker = [props.tierName ?? t.title, guild && `${guild.name} · ${guild.realm} (${guild.region.toUpperCase()})`].filter(Boolean).join(' · ');
  return (
    <header className="tier-hero">
      <div className="tier-hero-top">
        <div className="tier-hero-title">
          {(guild || props.tierName) && <span className="tier-kicker">{kicker}</span>}
          <h2>{props.raidName}</h2>
        </div>
        <div className="tier-hero-progress">
          <span className="tier-progress num">{props.progress}</span>
          {props.lastKill && <span className="muted small">{props.lastKill}</span>}
        </div>
      </div>
      {guild && props.ranksState === 'loading' && <p className="muted small">{t.rankLoading}</p>}
      {guild && props.ranksState === 'none' && <p className="muted small">{t.noRanks}</p>}
      {ranks && guild && props.ranksOf && <p className="muted small">{t.ranksOf(props.ranksOf)}</p>}
      {ranks && guild && (
        <div className="tier-ranks">
          <Rank value={ranks.realm} label={t.rankRealm} sub={guild.realm} />
          <Rank value={ranks.region} label={t.rankRegion(guild.region)} sub={t.rankSub} />
          <Rank value={ranks.world} label={t.rankWorld} sub={t.rankSub} />
        </div>
      )}
    </header>
  );
}

/** Tier que ainda não saiu (PTR): a data, as raides e os bosses. */
export function TierUpcoming({ tier }: { tier: Tier }) {
  const t = useMessages(tierMsg);
  const s = useMessages(tierScopeMsg);
  const rel = tierReleaseMs(tier);
  const date = Number.isFinite(rel) ? new Date(rel).toLocaleDateString(undefined, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }) : null;
  return (
    <section className="tier-upcoming">
      <header className="tier-hero">
        <div className="tier-hero-top">
          <div className="tier-hero-title">
            <span className="tier-kicker">{t.title}</span>
            <h2>{tierLabel(tier)}</h2>
          </div>
          <div className="tier-hero-progress">
            <TierStatusBadge status="ptr" />
            <span className="tier-progress num upcoming">{date ? s.releases(date) : s.noDate}</span>
          </div>
        </div>
        <p className="muted small">{t.upcomingBody}</p>
      </header>
      <div className="tier-upcoming-raids">
        {tier.raids.map((r) => (
          <div key={r.id} className="tier-card tier-upcoming-raid">
            <div className="tier-upcoming-head">
              <h3>{r.name}</h3>
              <span className="muted small">{t.bosses(r.encounters.length)}</span>
            </div>
            <ol className="tier-upcoming-bosses">
              {r.encounters.map((id) => (
                <li key={id}>
                  <BossName encounterId={id} name={bossName(id) ?? String(id)} size={22} />
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
    </section>
  );
}

function Rank({ value, label, sub }: { value: number; label: string; sub: string }) {
  return (
    <div className="tier-card tier-rank">
      <span className={`tier-rank-badge num ${value >= 1000 ? 'long' : ''}`}>#{value}</span>
      <div className="tier-rank-text">
        <span className="tier-rank-label">{label}</span>
        <span className="muted small">{sub}</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- tempo

export function TierTime({ times, raidStartMs, names, missing, calendar = true }: { times: TierTimes; raidStartMs: number; names: Map<number, string>; missing: Set<string>; /** false: sem o calendário e os dias da semana (cartão do resumo) */ calendar?: boolean }) {
  const t = useMessages(tierMsg);
  const first = times.nights[0]?.night ?? '';
  const last = times.nights[times.nights.length - 1]?.night ?? first;
  const lower = times.nights.filter((n) => !n.top).length;
  const combatPct = times.raidMs ? Math.round((times.combatMs / times.raidMs) * 100) : 0;
  const n = times.nights.length || 1;
  return (
    <section className="tier-section" aria-labelledby="tier-time">
      <h3 id="tier-time" className="tier-h">{t.timeTitle}</h3>
      <div className="tier-tiles">
        <Tile label={t.elapsed} value={t.elapsedValue(times.elapsedDays)} sub={t.elapsedSub(Math.max(1, Math.round(times.elapsedDays / 7)), first, last, times.complete)} />
        <Tile label={t.nights} value={String(times.nights.length)} sub={t.nightsSub(lower)} />
        <Tile label={t.raidTime} value={t.hours(times.raidMs)} sub={t.raidTimeSub} tone="info" />
        <Tile label={t.combat} value={t.hours(times.combatMs)} sub={t.combatSub(times.pulls)} tone="accent" />
      </div>
      <div className="tier-card tier-split">
        <span className="tier-card-title">{t.splitTitle(times.raidMs)}</span>
        <div className="tier-split-bar" role="img" aria-label={t.splitAria(times.combatMs, times.betweenMs, combatPct)}>
          <div className="combat num" style={{ width: `${combatPct}%` }}>{t.splitCombat(times.combatMs, combatPct)}</div>
          <div className="between num" style={{ width: `${100 - combatPct}%` }}>{t.splitBetween(times.betweenMs, 100 - combatPct)}</div>
        </div>
        <span className="muted small">{t.perNight(times.raidMs / n, times.combatMs / n, decimals(times.pulls / n, 1))}</span>
      </div>
      {calendar && (
      <div className="tier-two">
        <TierCalendar times={times} raidStartMs={raidStartMs} from={first} to={last} names={names} missing={missing} />
        <TierWeekdays weekdays={times.weekdays} />
      </div>
      )}
    </section>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub: string; tone?: 'accent' | 'info' }) {
  return (
    <div className="tier-card tier-tile">
      <span className="muted small">{label}</span>
      <span className={`tier-big num ${tone ?? ''}`}>{value}</span>
      <span className="muted small">{sub}</span>
    </div>
  );
}

/** Quantos pulls numa noite pintam a cor cheia no calendário. */
const CAL_FULL_PULLS = 30;

function TierCalendar({ times, raidStartMs, from, to, names, missing }: { times: TierTimes; raidStartMs: number; from: string; to: string; names: Map<number, string>; missing: Set<string> }) {
  const t = useMessages(tierMsg);
  const byNight = new Map(times.nights.map((n) => [n.night, n]));
  // semanas de segunda a domingo, da semana da abertura (ou do 1º pull) à da última noite
  const startMs = Math.min(raidStartMs, nightMs(from));
  const start = new Date(startMs);
  const monday = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()) - ((start.getUTCDay() + 6) % 7) * DAY_MS;
  const weeks = Math.max(1, Math.ceil((nightMs(to) - monday) / (7 * DAY_MS)));
  const day = (w: number, d: number) => new Date(monday + (w * 7 + d) * DAY_MS).toISOString().slice(0, 10);
  const order = [1, 2, 3, 4, 5, 6, 0];
  return (
    <div className="tier-card tier-calendar">
      <span className="tier-card-title">{t.calendar}</span>
      <div className="table-scroll">
        <div className="tier-cal-grid" style={{ gridTemplateColumns: `32px repeat(${weeks}, 18px)` }}>
          <span />
          {Array.from({ length: weeks }, (_, w) => {
            const d = day(w, 0);
            return (
              <span key={w} className="tier-cal-week muted">
                {w % 2 === 0 ? t.date(d) : ''}
              </span>
            );
          })}
          {order.map((wd, row) => (
            <Row key={wd}>
              <span className="tier-cal-day muted">{t.weekdayNames[wd]}</span>
              {Array.from({ length: weeks }, (_, w) => {
                const night = day(w, row);
                const n = byNight.get(night);
                const kills = n?.firstKills ?? [];
                const bg = !n ? undefined : kills.length ? 'var(--kill)' : n.top ? `color-mix(in srgb, var(--accent) ${Math.round(20 + 80 * Math.min(n.pulls, CAL_FULL_PULLS) / CAL_FULL_PULLS)}%, var(--panel-2))` : 'color-mix(in srgb, var(--info) 45%, var(--panel-2))';
                const base = !n ? t.date(night) : kills.length ? t.calCellKill(night, kills.map((id) => names.get(id) ?? String(id)).join(', '), n.pulls) : t.calCell(night, n.pulls);
                const off = missing.has(night);
                return <span key={w} className={`tier-cal-cell ${n ? 'on' : ''} ${off ? 'missing' : ''}`} style={bg ? { background: bg } : undefined} title={off ? t.calCellMissing(base) : base} />;
              })}
            </Row>
          ))}
        </div>
      </div>
      <div className="tier-legend small muted">
        <span><i className="tier-swatch" style={{ background: 'color-mix(in srgb, var(--accent) 25%, var(--panel-2))' }} />{t.calLow}</span>
        <span><i className="tier-swatch" style={{ background: 'var(--accent)' }} />{t.calHigh(CAL_FULL_PULLS)}</span>
        <span><i className="tier-swatch" style={{ background: 'var(--kill)' }} />{t.calKill}</span>
        <span><i className="tier-swatch" style={{ background: 'color-mix(in srgb, var(--info) 45%, var(--panel-2))' }} />{t.calLower}</span>
        {missing.size > 0 && <span><i className="tier-swatch missing" />{t.calMissing}</span>}
      </div>
    </div>
  );
}

/** Noites da prog só no Warcraft Logs: o aviso e o botão que analisa todas (com confirmação). */
export function TierMissing({ nights, busy, onAnalyze }: { nights: MissingNight[]; busy: boolean; onAnalyze: ((paths: string[]) => void) | null }) {
  const t = useMessages(tierMsg);
  const [confirming, setConfirming] = useState(false);
  if (!nights.length) return null;
  const pulls = nights.reduce((n, x) => n + x.pulls, 0);
  return (
    <div className="tier-card tier-missing">
      <span className="tier-missing-icon" aria-hidden><History size={20} strokeWidth={1.5} /></span>
      <div className="tier-missing-text">
        <span className="tier-card-title">{t.missingTitle(nights.length)}</span>
        <span className="small tier-soft">{t.missingText(pulls, nights[0].night, nights[nights.length - 1].night)}</span>
        <div className="tier-missing-nights">
          {nights.map((n) => (
            <span key={n.path} className="tier-missing-night small">
              {n.bosses.map((id) => <BossIcon key={id} encounterId={id} size={16} />)}
              <span className="num">{t.date(n.night)}</span>
            </span>
          ))}
        </div>
        {confirming && <p className="small">{t.missingConfirm(nights.length)}</p>}
        {busy && <p className="small muted">{t.missingBusy}</p>}
      </div>
      {onAnalyze && (
        <div className="tier-missing-actions">
          {confirming ? (
            <>
              <button
                className="btn primary sm"
                disabled={busy}
                onClick={() => {
                  setConfirming(false);
                  onAnalyze(nights.map((n) => n.path));
                }}
              >
                {t.missingGo}
              </button>
              <button className="btn ghost sm" onClick={() => setConfirming(false)}>
                {t.missingCancel}
              </button>
            </>
          ) : (
            <button className="btn sm" disabled={busy} onClick={() => setConfirming(true)}>
              {t.missingAnalyze(nights.length)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const Row = ({ children }: { children: ReactNode }) => <>{children}</>;

function TierWeekdays({ weekdays }: { weekdays: number[] }) {
  const t = useMessages(tierMsg);
  const max = Math.max(1, ...weekdays);
  return (
    <div className="tier-card tier-weekdays">
      <span className="tier-card-title">{t.weekdaysTitle}</span>
      {[1, 2, 3, 4, 5, 6, 0].filter((d) => weekdays[d] > 0).map((d) => (
        <div key={d} className="tier-hbar">
          <span className="muted small">{t.weekdayNames[d]}</span>
          <Bar value={weekdays[d]} max={max} tone="info" />
          <span className="small num">{weekdays[d]}</span>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- linha do tempo

export function TierTimeline({ progs, versus, times, raidStartMs, groupLabel }: { progs: BossProg[]; versus: Versus[]; times: TierTimes; raidStartMs: number; groupLabel: string }) {
  const t = useMessages(tierMsg);
  const lo = Math.min(raidStartMs, times.firstPullMs);
  const hi = Math.max(times.endMs, ...versus.map((v) => v.medianKillMs ?? 0)) + 2 * DAY_MS;
  const x = (ms: number) => `${(((ms - lo) / (hi - lo)) * 100).toFixed(2)}%`;
  // marcas dos meses
  const months: { ms: number; label: string }[] = [];
  const d = new Date(lo);
  for (let m = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); m < hi; m = Date.UTC(new Date(m).getUTCFullYear(), new Date(m).getUTCMonth() + 1, 1)) months.push({ ms: m, label: t.monthNames[new Date(m).getUTCMonth()] });
  const fromDay = times.nights[0]?.night ?? '';
  const toDay = times.nights[times.nights.length - 1]?.night ?? fromDay;
  return (
    <section className="tier-section" aria-labelledby="tier-timeline">
      <div className="tier-h-row">
        <h3 id="tier-timeline" className="tier-h">{t.timelineTitle}</h3>
        <span className="muted small">{t.timelineSub(times.elapsedDays, fromDay, toDay)}</span>
      </div>
      <div className="tier-card table-scroll">
        <div className="tier-gantt">
          <span />
          <div className="tier-gantt-axis">
            <span className="muted small" style={{ left: x(raidStartMs) }}>{t.date(new Date(raidStartMs).toISOString().slice(0, 10))}</span>
            {months.map((m) => (
              <span key={m.ms} className="muted small" style={{ left: x(m.ms) }}>{m.label}</span>
            ))}
          </div>
          {progs.map((b) => {
            const v = versus.find((y) => y.encounterId === b.encounterId);
            const end = b.killMs ?? times.endMs;
            const delta = v?.killDelta;
            return (
              <Row key={b.encounterId}>
                <BossName encounterId={b.encounterId} name={b.name} size={20} />
                <div className="tier-gantt-track" role="img" aria-label={t.timelineAria(b.name, b.nights[0]?.night ?? fromDay, b.killNight)}>
                  <div className="tier-gantt-bar" style={{ left: x(b.firstPullMs), width: `max(4px, calc(${x(end)} - ${x(b.firstPullMs)}))` }} />
                  {b.nights.map((n) => (
                    <span key={n.night} className="tier-gantt-night" style={{ left: x(nightMs(n.night)) }} />
                  ))}
                  {v?.medianKillMs != null && <span className="tier-gantt-median" style={{ left: x(v.medianKillMs) }} title={groupLabel} />}
                  {b.killMs != null && (
                    <>
                      <span className="tier-gantt-kill" style={{ left: x(b.killMs) }} />
                      {delta != null && (
                        <span
                          className={`tier-gantt-delta small num ${delta <= 0 ? 'good' : 'bad'} ${(b.killMs - lo) / (hi - lo) > 0.8 ? 'before' : ''}`}
                          style={{ left: (b.killMs - lo) / (hi - lo) > 0.8 ? `calc(${x(b.killMs)} - 14px)` : `calc(${x(b.killMs)} + 14px)` }}
                        >
                          {delta < 0 ? t.daysBefore(-delta) : delta > 0 ? t.daysAfter(delta) : t.sameDay}
                        </span>
                      )}
                    </>
                  )}
                </div>
              </Row>
            );
          })}
        </div>
        <div className="tier-legend small muted">
          <span><i className="tier-swatch wide" style={{ background: 'color-mix(in srgb, var(--accent) 35%, transparent)' }} />{t.legendProg}</span>
          <span><i className="tier-swatch dot" style={{ background: 'var(--accent)' }} />{t.legendNight}</span>
          <span><i className="tier-swatch line" />{groupLabel}</span>
          <span><i className="tier-swatch dot big" style={{ background: 'var(--kill)' }} />{t.legendKill}</span>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- contra o realm

export function TierVersus(props: {
  realm: string;
  region: string;
  guild: string;
  group: CompareGroup;
  /** sem: o grupo vira texto (cartão de compartilhar) */
  onGroup?: (g: CompareGroup) => void;
  /** guildas no grupo (as que entram na comparação) */
  peers: number;
  versus: Versus[];
  best: Versus | null;
  typical: Map<number, TypicalRange>;
  names: Map<number, string>;
  state: 'loading' | 'ready' | 'error' | 'empty';
  error: string | null;
}) {
  const t = useMessages(tierMsg);
  const { versus, best, group } = props;
  const of = t.groupOf[group];
  const labelOf = (g: CompareGroup) => t.groupLabel[g](g === 'realm' ? props.realm : props.region);
  return (
    <section className="tier-section" aria-labelledby="tier-versus">
      <div className="tier-h-row">
        <h3 id="tier-versus" className="tier-h">{t.versusTitle}</h3>
        {props.onGroup ? (
          <div className="tier-group-pick">
            <span className="muted small">{t.groupPick}</span>
            <div className="chips" role="radiogroup" aria-label={t.groupPick} title={t.groupHint}>
              {COMPARE_GROUPS.map((g) => (
                <button key={g} role="radio" aria-checked={g === group} className={g === group ? 'active' : ''} onClick={() => props.onGroup?.(g)}>
                  {labelOf(g)}
                  {g === group && props.state === 'ready' && <span className="muted"> · {t.groupPeers(props.peers)}</span>}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <span className="muted small">
            {t.groupPick} {labelOf(group)}
            {props.state === 'ready' && ` · ${t.groupPeers(props.peers)}`}
          </span>
        )}
      </div>
      {props.state === 'loading' && <p className="muted small">{t.versusLoading}</p>}
      {props.state === 'error' && <p className="muted small">{t.versusError(props.error ?? '')}</p>}
      {props.state === 'empty' && <p className="muted small">{t.versusEmpty}</p>}
      {best && best.ours != null && best.median != null && (
        <div className="tier-card tier-best">
          <BossIcon encounterId={best.encounterId} size={56} />
          <div className="tier-best-text">
            <span className="tier-kicker accent">{t.bestBoss}</span>
            <span className="tier-best-name">{props.names.get(best.encounterId)}</span>
            <span>
              {t.bestBossText(best.ours, decimals(best.median, 0), best.others.length - (best.more ?? 0), best.killers, best.killDelta == null || best.killDelta === 0 ? '' : best.killDelta < 0 ? t.daysBefore(-best.killDelta) : t.daysAfter(best.killDelta), of)}
            </span>
          </div>
          <div className="tier-best-nums">
            <div><span className="tier-big num good">{Math.round(((best.more ?? 0) / best.others.length) * 100)}%</span><span className="muted small">{t.bestShare}</span></div>
            <div><span className="tier-big num">{t.ordinal(best.others.length - (best.more ?? 0) + 1)}</span><span className="muted small">{t.bestRank(t.groupIn[group])}</span></div>
          </div>
        </div>
      )}
      {versus.length > 0 && (
        <div className="tier-card table-scroll">
          <div className="tier-vs">
            <div className="tier-vs-row head small muted">
              <span>{t.colBoss}</span>
              <span>{t.colPulls(of)}</span>
              <span className="right">{t.colOrder}</span>
              <span className="right">{t.colMore}</span>
            </div>
            {versus.map((v) => (
              <VersusRow key={v.encounterId} v={v} name={props.names.get(v.encounterId) ?? v.slug} typical={props.typical.get(v.encounterId) ?? null} />
            ))}
          </div>
          <div className="tier-legend small muted">
            <span><i className="tier-swatch dot big" style={{ background: 'var(--accent)' }} />{props.guild}</span>
            <span><i className="tier-swatch dot" style={{ background: 'color-mix(in srgb, var(--muted) 60%, transparent)' }} />{t.legendOther(of)}</span>
            <span><i className="tier-swatch line light" />{t.legendRealmMedian(of)}</span>
            <span><i className="tier-swatch wide" style={{ background: 'color-mix(in srgb, var(--info) 40%, transparent)' }} />{t.legendTypical}</span>
          </div>
          {versus.filter((v) => v.ours == null).map((v) => (
            <p key={v.encounterId} className="muted small">{t.noOurs(props.names.get(v.encounterId) ?? v.slug)}</p>
          ))}
          <p className="muted small">{t.rioCount}</p>
        </div>
      )}
    </section>
  );
}

const DOT_DOM_LIMIT = 200;
const DENSITY_BINS = 200;
/** Opacidade composta de 1, 2, 3 e 4+ pontos com 60% de opacidade sobrepostos (`1 - 0.4^k`). */
const DENSITY_ALPHAS = [0.6, 0.84, 0.94, 1] as const;

function VersusDensityDots({ others, max }: { others: number[]; max: number }) {
  const bins = new Uint32Array(DENSITY_BINS);
  const scale = DENSITY_BINS / max;
  for (let i = 0; i < others.length; i++) {
    const b = Math.min(DENSITY_BINS - 1, Math.max(0, Math.floor(others[i] * scale)));
    bins[b]++;
  }
  const paths = ['', '', '', ''];
  for (let b = 0; b < DENSITY_BINS; b++) {
    const count = bins[b];
    if (!count) continue;
    const layer = count >= 4 ? 3 : count - 1;
    paths[layer] += `M${b} 14h1v8h-1z`;
  }
  return (
    <svg className="tier-dots-density" viewBox={`0 0 ${DENSITY_BINS} 32`} preserveAspectRatio="none" aria-hidden>
      {paths.map((d, i) => (d ? <path key={i} d={d} fill="var(--muted)" fillOpacity={DENSITY_ALPHAS[i]} /> : null))}
    </svg>
  );
}

function VersusRow({ v, name, typical }: { v: Versus; name: string; typical: TypicalRange | null }) {
  const t = useMessages(tierMsg);
  let maxVal = Math.max(1, v.ours ?? 0, typical?.pulls[1] ?? 0);
  for (let i = 0; i < v.others.length; i++) {
    if (v.others[i] > maxVal) maxVal = v.others[i];
  }
  const max = maxVal * 1.05;
  const x = (n: number) => `${((n / max) * 100).toFixed(2)}%`;
  const share = v.more == null || !v.others.length ? null : Math.round((v.more / v.others.length) * 100);
  const tone = share == null || share >= 65 ? 'good' : share >= 45 ? 'warn' : 'wipe';
  return (
    <div className="tier-vs-row">
      <BossName encounterId={v.encounterId} name={name} size={20} />
      <div className="tier-dots" role="img" aria-label={t.versusAria(name, v.ours == null ? '?' : String(v.ours), v.median == null ? '?' : decimals(v.median, 0), v.more == null ? '?' : String(v.more), v.others.length)}>
        <span className="tier-dots-axis" />
        {typical && <span className="tier-dots-band" style={{ left: x(typical.pulls[0]), width: `calc(${x(typical.pulls[1])} - ${x(typical.pulls[0])})` }} />}
        {v.others.length > DOT_DOM_LIMIT
          ? <VersusDensityDots others={v.others} max={max} />
          : v.others.map((n, i) => (
              <span key={i} className="tier-dot" style={{ left: x(n) }} />
            ))}
        {v.median != null && <span className="tier-dots-median" style={{ left: x(v.median) }} />}
        {v.ours != null && (
          <>
            <span className="tier-dot us" style={{ left: x(v.ours) }} />
            <span className="tier-dot-label num" style={{ left: x(v.ours) }}>{v.ours}</span>
          </>
        )}
        <span className="tier-dots-max small muted num">{Math.round(max / 1.05)}</span>
      </div>
      <span className="right num">
        <b>{v.order != null ? t.ordinal(v.order) : '—'}</b>
        <span className="muted"> / {v.killers}</span>
      </span>
      <span className="right tier-more">
        <Bar value={share ?? 0} max={100} tone={tone} className="tier-share-bar" />
        <span className="num">{share == null ? '—' : `${share}%`}</span>
      </span>
    </div>
  );
}

// ---------------------------------------------------------------- por boss

export interface BossCardData {
  facts: BossFacts;
  meme: Meme;
  memeArgs: MemeArgs;
  star: ProgAwardWinner | null;
  /** há noite analisada da prog */
  analyzed: boolean;
}

export function TierBosses({ cards }: { cards: BossCardData[] }) {
  const t = useMessages(tierMsg);
  return (
    <section className="tier-section" aria-labelledby="tier-bosses">
      <h3 id="tier-bosses" className="tier-h">{t.bossesTitle}</h3>
      <div className="tier-boss-grid">
        {cards.map((c) => (
          <BossCard key={c.facts.prog.encounterId} c={c} />
        ))}
      </div>
    </section>
  );
}

function BossCard({ c }: { c: BossCardData }) {
  const t = useMessages(tierMsg);
  const { prog: b, versus: v, week, nemesis } = c.facts;
  const best = b.nights.reduce<number | null>((a, n) => (n.best == null ? a : a == null ? n.best : Math.min(a, n.best)), null);
  const meme = t.memes[c.meme.key];
  return (
    <article className="tier-card tier-boss">
      <div className="tier-boss-head">
        <BossIcon encounterId={b.encounterId} size={40} />
        <div className="tier-boss-title">
          <span className="tier-boss-name">{b.name}</span>
          <span className="muted small">{b.killNight ? t.cardKill(b.killNight, week, v?.order ?? null) : t.cardNoKill(fmtPct(best))}</span>
        </div>
      </div>
      <div className="tier-mini-stats">
        <MiniStat v={String(b.pulls)} l={t.statPulls} />
        <MiniStat v={String(b.nights.length)} l={t.statNights(b.nights.length)} />
        <MiniStat v={t.hours(b.combatMs)} l={t.statCombat} />
      </div>
      {b.nights.length >= 2 && <Spark nights={b.nights} />}
      {c.analyzed ? (
        <div className="tier-boss-people">
          {c.star ? (
            <span className="small">
              <Star size={14} strokeWidth={0} fill="var(--accent)" className="inline-icon" aria-hidden /> {t.star}: <b><PlayerName name={c.star.name} cls={c.star.class} /></b> <span className="muted num">{t.score(decimals(c.star.value, 1))}</span>
            </span>
          ) : (
            <span className="muted small">{t.noStar}</span>
          )}
          {nemesis && (
            <span className="small">
              {t.nemesis}: <SpellName spellId={nemesis.spellId} name={nemesis.name} size={16} /> <span className="muted num">· {t.wipes(nemesis.wipes)}</span>
            </span>
          )}
        </div>
      ) : (
        <span className="tier-note small muted">{t.noBoard}</span>
      )}
      <div className="tier-meme">
        <p>“{meme.text(c.memeArgs)}”</p>
        <span className="small muted">{t.rule(meme.rule)}</span>
      </div>
    </article>
  );
}

function MiniStat({ v, l }: { v: string; l: string }) {
  return (
    <div className="tier-mini">
      <span className="num">{v}</span>
      <span className="muted">{l}</span>
    </div>
  );
}

function Spark({ nights }: { nights: BossProg['nights'] }) {
  const t = useMessages(tierMsg);
  const vals = nights.map((n) => n.best ?? 100);
  const w = 240;
  const pts = vals.map((v, i) => `${(4 + (i / (vals.length - 1)) * (w - 8)).toFixed(1)},${(2 + (1 - v / 100) * 38).toFixed(1)}`).join(' ');
  const killed = vals[vals.length - 1] === 0;
  return (
    <div className="tier-spark">
      <span className="muted small">{t.sparkLabel}</span>
      <svg viewBox={`0 0 ${w} 44`} width="100%" height="44" preserveAspectRatio="none" role="img" aria-label={t.sparkAria(vals.map((v) => fmtPct(v)).join(', '))}>
        <line x1="0" y1="40" x2={w} y2="40" stroke="var(--border)" strokeWidth="1" />
        <polyline points={pts} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        {killed && <circle cx={w - 4} cy="40" r="4" fill="var(--kill)" />}
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------- prêmios e números

export function TierAwards({ awards, side, top }: { awards: TierAward[]; /** só os bons (true) ou só os ruins (false) */ side?: boolean; /** quantos de cada prêmio (padrão: todos) */ top?: number }) {
  const t = useMessages(tierMsg);
  if (!awards.length) return null;
  const group = (good: boolean) => (side == null || side === good ? awards.filter((a) => a.good === good) : []).map((a) => (top ? { ...a, winners: a.winners.slice(0, top) } : a));
  return (
    <section className="tier-section" aria-labelledby="tier-awards">
      <div className="tier-h-row">
        <h3 id="tier-awards" className="tier-h">{t.awardsTitle}</h3>
        <span className="muted small">{t.awardsHint}</span>
      </div>
      {[true, false].map((good) =>
        group(good).length ? (
          <div key={String(good)} className="tier-award-group">
            <span className={`tier-kicker ${good ? 'good' : 'bad'}`}>{good ? t.awardsGood : t.awardsBad}</span>
            <div className="tier-award-grid">
              {group(good).map((a) => (
                <AwardCard key={a.key} a={a} />
              ))}
            </div>
          </div>
        ) : null,
      )}
    </section>
  );
}

function AwardCard({ a }: { a: TierAward }) {
  const t = useMessages(tierMsg);
  const m = t.awards[a.key];
  const label = (v: number, from?: number, to?: number): string => {
    const f = t.measures;
    switch (a.measure) {
      case 'score': return f.score(decimals(v, 1));
      case 'deathsPerPull': return f.deathsPerPull(decimals(v, 2));
      case 'wipesPerPull': return f.wipesPerPull(decimals(v, 2));
      case 'damagePerPull': return f.damagePerPull(num(v));
      case 'errorsPerPull': return f.errorsPerPull(decimals(v, 1));
      case 'alive': return f.alive(`${Math.round(v * 100)}%`);
      case 'move': return f.move(`${from}→${to}`);
      case 'pulls': return f.pulls(String(v));
      case 'parse': return f.parse(decimals(v, 0));
      case 'freePerPull': return f.freePerPull(decimals(v, 2));
      case 'firstPerPull': return f.firstPerPull(decimals(v, 2));
    }
  };
  return (
    <div className={`tier-card tier-award ${a.good ? 'good' : 'bad'}`}>
      <span className="tier-award-title">{m.title}</span>
      <span className="small tier-soft">{m.why}</span>
      <ol className="tier-award-list">
        {a.winners.map((w, i) => {
          const moved = a.measure === 'move' && w.from != null && w.to != null;
          const left = moved ? Math.min(w.from!, w.to!) : 0;
          const width = moved ? Math.max(1, Math.abs(w.to! - w.from!)) : a.scale > 0 ? Math.max(2, (w.value / a.scale) * 100) : 0;
          return (
            <li key={w.name} className={i === 0 ? 'first' : ''}>
              <span className="tier-award-rank num">{t.ordinal(i + 1)}</span>
              <span className="tier-award-who"><PlayerName name={w.name} cls={w.class} /></span>
              <span className="tier-track"><span style={{ left: `${left}%`, width: `${Math.min(100, width)}%`, background: classColor(w.class) }} /></span>
              <span className="small num tier-award-value">{label(w.value, w.from, w.to)}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// ---------------------------------------------------------------- títulos (docs/designs/tier-titles.md)

/** Um título para cada jogador da prog. `showReason`: o motivo escrito embaixo (na imagem não há tooltip). */
export function TierTitles({ titles, showReason = false }: { titles: TierTitle[]; showReason?: boolean }) {
  const t = useMessages(tierMsg);
  if (!titles.length) return null;
  return (
    <section className="tier-section" aria-labelledby="tier-titles">
      <div className="tier-h-row">
        <h3 id="tier-titles" className="tier-h">{t.titlesTitle}</h3>
        {!showReason && <span className="muted small">{t.titlesHint}</span>}
      </div>
      <div className="tier-title-grid">
        {titles.map((x) => (
          <TitleCard key={x.guid} x={x} showReason={showReason} />
        ))}
      </div>
    </section>
  );
}

function TitleCard({ x, showReason }: { x: TierTitle; showReason: boolean }) {
  const t = useMessages(tierMsg);
  const id = useId();
  const reason = useTitleReason()(x);
  const names = t.titleNames[x.family] ?? [];
  const name = names[Math.min(x.index, names.length - 1)] ?? '';
  const tone = x.good === true ? 'good' : x.good === false ? 'bad' : '';
  return (
    <article className={`tier-card tier-title ${tone}`} title={showReason ? undefined : reason} tabIndex={showReason ? undefined : 0} aria-describedby={id}>
      <span className="tier-title-who"><PlayerName name={x.name} cls={x.class} /></span>
      <span className="tier-title-name">{name}</span>
      <span className="small tier-soft">{t.titleSubs[x.family]}</span>
      <span id={id} className={showReason ? 'small muted tier-title-reason' : 'sr-only'}>{reason}</span>
    </article>
  );
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** O motivo: o número do jogador, a média da raide e quanto da prog jogou. */
function useTitleReason() {
  const t = useMessages(tierMsg);
  return (x: TierTitle): string => {
    const share = pct(x.share);
    if (x.metric === 'pulls') return t.titleCameo(x.pulls, share);
    if (x.metric === 'move' && x.from != null && x.to != null) return t.titleMove(Math.round(x.from), Math.round(x.to), share);
    const fmt = (v: number) => {
      switch (x.metric) {
        case 'score':
        case 'mechErrors':
          return decimals(v, 1);
        case 'damage':
          return num(v);
        case 'free':
        case 'share':
          return pct(v);
        default:
          return decimals(v, 2);
      }
    };
    return t.titleReason(fmt(x.value), t.titleMetric[x.metric] ?? '', x.avg == null ? null : fmt(x.avg), x.metric === 'share' ? null : share);
  };
}

export function TierNumbers({ facts, times, names }: { facts: TierFacts; times: TierTimes; names: Map<number, string> }) {
  const t = useMessages(tierMsg);
  const name = (id: number) => names.get(id) ?? '';
  const items: { icon: ReactNode; value: string; label: string; tone?: string }[] = [];
  if (facts.closest) items.push({ icon: <BossIcon encounterId={facts.closest.encounterId} size={32} />, value: fmtPct(facts.closest.pct, 2), label: t.factClosest(name(facts.closest.encounterId), facts.closest.night), tone: 'bad' });
  if (facts.longest) items.push({ icon: <BossIcon encounterId={facts.longest.encounterId} size={32} />, value: mmss(facts.longest.ms), label: t.factLongest(name(facts.longest.encounterId), facts.longest.kill) });
  if (facts.nemesis) items.push({ icon: <SpellIcon spellId={facts.nemesis.spellId} size={32} />, value: String(facts.nemesis.wipes), label: t.factNemesis(facts.nemesis.name, name(facts.nemesis.encounterId)), tone: 'accent' });
  items.push({ icon: <Coffee size={24} strokeWidth={1.5} aria-hidden />, value: t.hours(times.betweenMs), label: t.factBetween });
  items.push({ icon: <Repeat size={24} strokeWidth={1.5} aria-hidden />, value: decimals(facts.pullsPerNight, 1), label: t.factPerNight });
  return (
    <section className="tier-section" aria-labelledby="tier-numbers">
      <h3 id="tier-numbers" className="tier-h">{t.factsTitle}</h3>
      <div className="tier-fact-grid">
        {items.map((f, i) => (
          <div key={i} className="tier-card tier-fact">
            <span className="tier-fact-icon">{f.icon}</span>
            <div>
              <span className={`tier-big num ${f.tone ?? ''}`}>{f.value}</span>
              <span className="small tier-soft">{f.label}</span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}


