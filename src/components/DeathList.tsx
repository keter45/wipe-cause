import { useState, useMemo } from 'react';
import { Check, ChevronRight, ExternalLink, Minus, Skull, X, HeartPulse } from 'lucide-react';
import type { Death, DeathAura, RecapEntry, WipeCall } from '../types';
import { classColor, mmss, num, relSeconds, shortName, damageSource } from '../lib/format';
import { useSpellDescription, useTooltip, wowheadUrl } from '../lib/wowhead';
import { Colored, type SpellRef } from './Names';
import { SpellIcon, SpellName } from './SpellIcon';
import { openExternal } from '../lib/api';
import { useSeek } from '../lib/wcr';
import { PlayAt } from './VideoPanel';
import { PositionMap, dist, mainEnemy } from './PositionMap';
import { ReplayView } from './ReplayView';
import { deathReplayExtras, type ReplayData } from '../lib/replay';
import { deathKey, massDeathKeys, MASS_DEATH_MIN } from '../lib/massDeaths';
import { messagesOf, tr, useMessages } from '../i18n';
import { deathMsg } from './DeathList.i18n';
import { HEALTH_POTION_SPELL_ID, HEALTHSTONE_SPELL_ID } from '../lib/deathSeverity';
import { Hint } from './ui/Hint';
import { EmptyState } from './ui/EmptyState';

interface Props {
  deaths: Death[];
  /** chaves `${guid}:${t}` das mortes decisivas */
  decisive: Set<string>;
  /** momento da N-ésima morte: mortes depois disso são ignoradas */
  cutoffT: number | null;
  /** call de wipe: as mortes ignoradas vieram depois dela */
  wipeCall?: WipeCall;
  /** guid -> classe, para as cores do mini mapa */
  classes: Map<string, string | null>;
  /** mecânica (key) -> spell, para os ícones */
  mechanicSpells: Map<string, number>;
  /** "marcar como erro": vira uma marca manual do pull */
  onMark?: (d: Death) => void;
  /** posições do pull para o replay de cada morte */
  replayData?: ReplayData;
}

/** Tipo da morte (rótulo e explicação) no idioma atual. */
export const deathKind = (k: Death['deathKind']) => messagesOf(deathMsg).kind[k];

export function DeathList({ deaths, decisive, cutoffT, wipeCall, classes, mechanicSpells, onMark, replayData }: Props) {
  const t = useMessages(deathMsg);
  const [open, setOpen] = useState<string | null>(null);
  const seek = useSeek();
  const mass = massDeathKeys(deaths);
  if (deaths.length === 0) return <EmptyState icon={HeartPulse} good>{t.nobodyDied}</EmptyState>;

  return (
    <div className="deaths">
      {deaths.map((d) => {
        const key = `${d.guid}:${d.t}`;
        const isOpen = open === key;
        return (
          <div key={key} className={`death ${decisive.has(key) ? 'decisive' : 'cascade'} ${d.ignored ? 'ignored' : ''} ${isOpen ? 'open' : ''}`}>
            <div className="death-head">
              <button className="death-row" onClick={() => setOpen(isOpen ? null : key)} aria-expanded={isOpen}>
                <span className="death-order">{d.order}</span>
                <span className="death-time">{mmss(d.t)}</span>
                <span className="death-who">
                  <span className="death-name" style={{ color: classColor(d.class) }}>
                    {shortName(d.name)}
                  </span>
                  {d.role === 'tank' && <span className="role-tag">tank</span>}
                  {d.ignored && <span className="role-tag">{t.ignored}</span>}
                  {mass.has(deathKey(d)) && (
                    <span className="role-tag mass" title={t.massTitle(MASS_DEATH_MIN)}>
                      {t.mass}
                    </span>
                  )}
                </span>
                <span className="death-kb">
                  {d.killingBlow ? (
                    <>
                      <span className="kb-line">
                        <span className="kb-spell">
                          <SpellName spellId={d.killingBlow.spellId} name={d.killingBlow.spellName} size={20} />
                        </span>
                        <span className="dmg">{num(d.killingBlow.amount)}</span>
                      </span>
                      <span className="kb-sub">
                        {damageSource(d.killingBlow.source)}
                        {d.causedBy && (
                          <span className="chip mech with-icon" title={t.causeTitle(Math.round(d.causedBy.pct))}>
                            {t.cause} <SpellName spellId={mechanicSpells.get(d.causedBy.key)} name={d.causedBy.name} size={14} />
                          </span>
                        )}
                      </span>
                    </>
                  ) : (
                    <span className="muted">{t.unknownKillingBlow}</span>
                  )}
                </span>
                <span className="death-flags">
                  {(d.deathKind === 'spike' || d.deathKind === 'slow') && (
                    <span className={`flag kind-${d.deathKind}`} title={t.kind[d.deathKind].title}>
                      {t.kind[d.deathKind].label}
                    </span>
                  )}
                  {d.stats.underhealed && (
                    <span className="flag bad" title={t.lowHealTitle}>
                      {t.lowHeal}
                    </span>
                  )}
                </span>
                <span className="death-res" aria-label={t.resourcesAria}>
                  <Res
                    state={d.defensivesRecent.length ? 'ok' : d.defensivesAvailable.length ? 'bad' : 'na'}
                    label={defTitle(d)}
                    spellId={(d.defensivesRecent[0] ?? d.defensivesAvailable[0])?.spellId}
                  />
                  <Res
                    state={d.usedHealthstone ? 'ok' : d.healthstoneKnown ? 'bad' : 'na'}
                    label={d.usedHealthstone ? t.usedHealthstone : d.healthstoneKnown ? t.unusedHealthstone : t.noHealthstone}
                    spellId={HEALTHSTONE_SPELL_ID}
                  />
                  <Res state={d.usedHealthPotion ? 'ok' : 'bad'} label={d.usedHealthPotion ? t.usedPotion : t.noPotion} spellId={HEALTH_POTION_SPELL_ID} />
                </span>
                <ChevronRight size={16} strokeWidth={1.5} className="chev" aria-hidden />
              </button>
              <PlayAt t={d.t} seek={seek} />
            </div>
            {isOpen && <DeathDetail death={d} classes={classes} mechanicSpells={mechanicSpells} onMark={onMark} replayData={replayData} />}
          </div>
        );
      })}
      <p className="muted small">
        {wipeCall ? t.callNote(mmss(wipeCall.t)) : cutoffT != null ? t.cutoffNote(mmss(cutoffT)) : t.cascadeNote} {t.iconsNote}
      </p>
    </div>
  );
}

function defTitle(d: Death): string {
  const t = messagesOf(deathMsg);
  if (d.defensivesRecent.length) return t.defUsed(d.defensivesRecent.map((x) => x.name).join(', '));
  if (d.defensivesAvailable.length) return t.defUnused(d.defensivesAvailable.map((x) => x.name).join(', '));
  return t.defNone;
}

/** Recurso usado/não usado antes da morte: ícone da spell (como na Gravidade das mortes) + contorno de cor + rótulo acessível (nunca só cor). */
function Res({ state, label, spellId }: { state: 'ok' | 'bad' | 'na'; label: string; spellId?: number }) {
  return (
    <span className={`res ${state}`} title={label} aria-label={label} role="img">
      {spellId == null ? <span className="res-empty" aria-hidden /> : <SpellIcon spellId={spellId} size={22} title={label} />}
    </span>
  );
}

type RecapFilter = 'all' | 'damage' | 'heal' | 'aura';
const FILTERS: RecapFilter[] = ['all', 'damage', 'heal', 'aura'];

function DeathDetail({
  death,
  classes,
  mechanicSpells,
  onMark,
  replayData,
}: {
  death: Death;
  classes: Map<string, string | null>;
  mechanicSpells: Map<string, number>;
  onMark?: (d: Death) => void;
  replayData?: ReplayData;
}) {
  const t = useMessages(deathMsg);
  const [marked, setMarked] = useState(false);
  const [filter, setFilter] = useState<RecapFilter>('all');
  // mais recente primeiro: o que matou fica no topo
  const recap = death.recap
    .filter((e) => (filter === 'all' ? true : filter === 'aura' ? e.kind === 'buff' || e.kind === 'debuff' : e.kind === filter))
    .reverse();
  const kb = death.killingBlow;
  const isKillingBlow = (e: RecapEntry) => kb != null && e.kind === 'damage' && e.t === kb.t && e.spellId === kb.spellId && e.amount === kb.amount;
  return (
    <div className="recap">
      {/* o essencial junto: como caiu, dano × cura e o que tinha na mão; o resto vem depois */}
      <DeathSummary death={death} mechanicSpells={mechanicSpells} />
      {(death.debuffs.length > 0 || onMark) && (
        <div className="death-sum-foot">
          {death.debuffs.length > 0 && (
            <div className="death-debuffs">
              <span className="muted small">{t.debuffs}</span>
              <ul className="debuffs">
                {death.debuffs.map((a) => (
                  <DebuffRow key={a.spellId} a={a} deathT={death.t} />
                ))}
              </ul>
            </div>
          )}
          {onMark && (
            <button
              className="link small death-mark"
              disabled={marked}
              onClick={() => {
                onMark(death);
                setMarked(true);
              }}
              title={t.markTitle}
            >
              {marked ? t.marked : t.mark}
            </button>
          )}
        </div>
      )}

      {death.positions && <DeathPosition death={death} classes={classes} replayData={replayData} />}

      {/* a lista completa fica recolhida: quem quer ver tudo abre (um nível só) */}
      <details className="death-more">
        <summary>{t.allEvents(death.recap.length)}</summary>
        <div className="recap-toolbar">
          <span className="muted small">{t.newestFirst}</span>
          <div className="segmented" role="tablist" aria-label={t.filterAria}>
            {FILTERS.map((f) => (
              <button key={f} role="tab" aria-selected={filter === f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
                {t.filters[f]}
              </button>
            ))}
          </div>
        </div>
        <div className="recap-scroll">
          <table className="recap-table">
            <thead>
              <tr>
                <th>{t.time}</th>
                <th>{t.event}</th>
                <th>{t.source}</th>
                <th className="num">{t.value}</th>
                <th>HP</th>
              </tr>
            </thead>
            <tbody>
              {recap.map((e, i) => (
                <RecapRow key={i} e={e} deathT={death.t} killingBlow={isKillingBlow(e)} />
              ))}
              {recap.length === 0 && (
                <tr>
                  <td colSpan={5} className="muted">
                    {t.noEvents}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

/** O essencial da morte, lado a lado: como caiu, dano × cura e o que tinha na mão. */
export function DeathSummary({ death, mechanicSpells }: { death: Death; mechanicSpells: Map<string, number> }) {
  return (
    <div className="death-sum">
      <DeathHp death={death} />
      <DeathFlow death={death} />
      <DeathCheck death={death} mechanicSpells={mechanicSpells} />
    </div>
  );
}

const HP_WINDOW_MS = 10_000;
const MIN_HIT_SHARE = 0.05;
const secs1 = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/**
 * Como caiu: a vida nos últimos 10s em linha, cada golpe como uma barra (altura = parte do HP máximo;
 * vermelho o que causou a morte, amarelo os golpes grandes) e os 3 maiores golpes embaixo.
 */
function DeathHp({ death }: { death: Death }) {
  const t = useMessages(deathMsg);
  const { hits, hp } = useMemo(() => deathReplayExtras(death), [death]);
  const s = death.stats;
  const from = death.t - HP_WINDOW_MS;
  const x = (ms: number) => Math.min(100, Math.max(0, ((ms - from) / HP_WINDOW_MS) * 100));
  const before = [...hp].reverse().find(([ms]) => ms < from);
  const pts = [...(before ? [[from, before[1]] as [number, number]] : []), ...hp.filter(([ms]) => ms >= from && ms <= death.t), [death.t, 0] as [number, number]];
  const line = pts.map(([ms, v]) => `${x(ms).toFixed(2)},${(100 - v).toFixed(2)}`).join(' ');
  const inWindow = hits.filter((h) => h.t >= from && h.t <= death.t);
  const max = s.maxHp ?? Math.max(1, ...inWindow.map((h) => h.amount));
  // na faixa só os golpes que pesam (5%+ do HP) e os da causa: os pequenos viram ruído
  const shown = inWindow.filter((h) => h.cause || h.amount >= max * MIN_HIT_SHARE);
  const top = [...inWindow].sort((a, b) => b.amount - a.amount).slice(0, 3);
  const kind = t.kind[death.deathKind];
  const facts = [s.maxHpPctLast3s != null ? t.peak3s(Math.round(s.maxHpPctLast3s)) : null, s.belowHalfMs != null ? t.below50(secs1(s.belowHalfMs)) : null].filter(Boolean);
  return (
    <section className="death-sum-block death-hp">
      <h4 className="death-sum-title">
        {t.howFell}
        <span className={`flag kind-${death.deathKind}`} title={kind.title}>
          {kind.label}
        </span>
      </h4>
      {facts.length > 0 && <p className="small muted death-facts">{facts.join(' · ')}</p>}
      {pts.length > 1 ? (
        <div className="death-hp-chart" role="img" aria-label={t.hpChartAria(Math.round(pts[0][1]), secs1(death.t - from))}>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="death-hp-svg" aria-hidden>
            <line x1="0" x2="100" y1="50" y2="50" className="death-hp-half" />
            <polygon points={`${x(pts[0][0]).toFixed(2)},100 ${line} 100,100`} className="death-hp-area" />
            <polyline points={line} className="death-hp-line" />
          </svg>
          <Skull size={14} strokeWidth={2} className="death-hp-skull" aria-hidden />
        </div>
      ) : null}
      {shown.length > 0 && (
        <div className="death-hits" aria-hidden>
          {shown.map((h, i) => (
            <span
              key={i}
              className={`death-hit ${h.cause ? 'cause' : h.big ? 'big' : ''}`}
              style={{ left: `${x(h.t)}%`, height: `${Math.min(100, Math.max(20, (h.amount / max) * 100))}%` }}
              title={t.hitTitle(h.name, num(h.amount), relSeconds(h.t - death.t))}
            />
          ))}
        </div>
      )}
      {pts.length > 1 && (
        <div className="death-hp-axis small muted" aria-hidden>
          <span>{t.hpAxis.from}</span>
          <span>{t.hpAxis.mid}</span>
          <span>{t.hpAxis.death}</span>
        </div>
      )}
      {top.length > 0 && (
        <>
          <span className="muted small">{t.biggestHits}</span>
          <ul className="plain death-top-hits small">
            {top.map((h, i) => (
              <li key={i} className={h.cause ? 'cause' : ''}>
                <SpellName spellId={h.spellId} name={h.name} size={16} />
                <span className="dmg tabular">−{num(h.amount)}</span>
                <span className="muted tabular">{relSeconds(h.t - death.t)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** Dano recebido × cura recebida nos 10s finais, em barras na mesma escala. */
function DeathFlow({ death }: { death: Death }) {
  const t = useMessages(deathMsg);
  const s = death.stats;
  const top = Math.max(1, s.damageTaken10s, s.healingReceived10s);
  return (
    <section className="death-sum-block death-flow">
      <h4 className="death-sum-title">
        {t.flowTitle}
        {s.underhealed && (
          <span className="flag bad" title={t.lowHealTitle}>
            {t.lowHeal}
          </span>
        )}
      </h4>
      <div className="death-flow-row">
        <span className="small muted">{t.dmgShort}</span>
        <span className="death-flow-bar dmg" style={{ width: `${(s.damageTaken10s / top) * 100}%` }} />
        <strong className="tabular">{num(s.damageTaken10s)}</strong>
      </div>
      <div className="death-flow-row">
        <span className="small muted">{t.healShort}</span>
        <span className={`death-flow-bar heal ${s.underhealed ? 'low' : ''}`} style={{ width: `${(s.healingReceived10s / top) * 100}%` }} />
        <strong className="tabular">{num(s.healingReceived10s)}</strong>
      </div>
      {s.healingPctOfMax10s != null && <p className="small muted">{t.healOfHp(Math.round(s.healingPctOfMax10s))}</p>}
    </section>
  );
}

/** Na hora: a mecânica que pesou e o que tinha na mão (defensivo, healthstone, poção), com ✓/✗ e texto. */
function DeathCheck({ death, mechanicSpells }: { death: Death; mechanicSpells: Map<string, number> }) {
  const t = useMessages(deathMsg);
  const items: { state: 'ok' | 'bad' | 'na'; spellId?: number; text: string; spells?: SpellRef[] }[] = [
    death.defensivesRecent.length
      ? { state: 'ok', spells: death.defensivesRecent, text: t.defUsedShort(death.defensivesRecent.map((x) => x.name).join(', ')) }
      : death.defensivesAvailable.length
        ? { state: 'bad', spells: death.defensivesAvailable, text: t.defReady(death.defensivesAvailable.map((x) => x.name).join(', ')) }
        : { state: 'na', text: t.defNoneShort },
    { state: death.usedHealthstone ? 'ok' : death.healthstoneKnown ? 'bad' : 'na', spellId: HEALTHSTONE_SPELL_ID, text: death.usedHealthstone ? t.stoneUsed : death.healthstoneKnown ? t.stoneUnused : t.stoneNone },
    { state: death.usedHealthPotion ? 'ok' : 'bad', spellId: HEALTH_POTION_SPELL_ID, text: death.usedHealthPotion ? t.potUsed : t.potUnused },
  ];
  return (
    <section className="death-sum-block death-check">
      <h4 className="death-sum-title">{t.atTheTime}</h4>
      {death.mechanicDamage.length > 0 && (
        <ul className="plain death-mechs small">
          {death.mechanicDamage.map((m) => (
            <li key={m.key}>
              <SpellName spellId={mechanicSpells.get(m.key)} name={m.name} size={16} />
              <span className="death-mech-pct tabular">{t.ofDamage(Math.round(m.pct))}</span>
              {m.failT != null && <span className="muted">{t.failedAt(mmss(m.failT))}</span>}
            </li>
          ))}
        </ul>
      )}
      <ul className="plain death-checks small">
        {items.map((it, i) => (
          <li key={i} className={it.state}>
            {it.state === 'ok' ? <Check size={14} strokeWidth={2.25} aria-hidden /> : it.state === 'bad' ? <X size={14} strokeWidth={2.25} aria-hidden /> : <Minus size={14} strokeWidth={2.25} aria-hidden />}
            {it.spellId != null && <SpellIcon spellId={it.spellId} size={16} />}
            <span>{it.spells ? <Colored text={it.text} spells={it.spells} /> : it.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Players a até isso de quem morreu contam como "junto" (a maioria das explosões/poças). */
const NEAR_YD = 8;

/** Mini mapa da hora da morte + distâncias (boss, quem estava perto). */
function DeathPosition({ death, classes, replayData }: { death: Death; classes: Map<string, string | null>; replayData?: ReplayData }) {
  const t = useMessages(deathMsg);
  const { hits, hp } = useMemo(() => deathReplayExtras(death), [death]);
  const snap = death.positions!;
  const me = snap.units.find((u) => u.guid === death.guid);
  const boss = mainEnemy(snap);
  const near = me
    ? snap.units
        .filter((u) => u.kind === 'player' && u.guid !== me.guid)
        .map((u) => ({ u, d: dist(me, u) }))
        .filter((x) => x.d <= NEAR_YD)
        .sort((a, b) => a.d - b.d)
    : [];
  const replay = !!replayData?.units.size && !!death.replay;
  // com replay: as distâncias numa linha em cima e o replay na largura toda
  return (
    <div className={replay ? 'death-pos stacked' : 'death-pos'}>
      {!replay && <PositionMap snap={snap} classes={classes} marks={new Map([[death.guid, 'dead']])} size={220} />}
      <div className="death-pos-facts">
        <h4 className="recap-title">{t.where} <Hint>{t.mapHint}</Hint></h4>
        {!me ? (
          <p className="muted small">{t.noPosition}</p>
        ) : (
          <>
            {boss && (
              <p>{t.yardsFrom(dist(me, boss).toFixed(0), boss.name)}</p>
            )}
            <p>
              {near.length === 0 ? (
                <>{t.nobodyNear(NEAR_YD)}</>
              ) : (
                <>
                  {t.near(near.length, NEAR_YD)}
                  {near.slice(0, 6).map((x, i) => (
                    <span key={x.u.guid}>
                      {i > 0 && ', '}
                      <span style={{ color: classColor(classes.get(x.u.guid)) }}>{shortName(x.u.name)}</span> ({x.d.toFixed(0)})
                    </span>
                  ))}
                </>
              )}
            </p>
          </>
        )}
      </div>
      {replay && <ReplayView data={replayData!} replay={death.replay!} classes={classes} moment="death" autoplay={false} hp={hp} dies={death.guid} hits={hits} panelsLabel={t.replayMore} />}
    </div>
  );
}

function DebuffRow({ a, deathT }: { a: DeathAura; deathT: number }) {
  const t = useMessages(deathMsg);
  const [show, setShow] = useState(false);
  const tip = useTooltip(a.spellId, show);
  const desc = useSpellDescription(a.spellId, show);
  return (
    <li className="debuff">
      <button className="debuff-head" onClick={() => setShow(!show)} aria-expanded={show}>
        <SpellIcon spellId={a.spellId} size={20} />
        <strong>{a.name}</strong>
        {a.stacks > 1 && <span className="stacks">×{a.stacks}</span>}
        {a.mechanic && <span className="chip mech">{a.mechanic}</span>}
        <span className="muted small">
          {damageSource(a.source)} · {t.ago(relSeconds(deathT - a.appliedT))}
        </span>
        <ChevronRight size={14} strokeWidth={1.5} className="chev" aria-hidden />
      </button>
      {show && (
        <div className="debuff-desc small">
          {a.tip && <p>{t.howToAvoid(tr(a.tip))}</p>}
          {tip === undefined && <p className="muted">{t.fetching}</p>}
          {tip === null && <p className="muted">{t.noDesc}</p>}
          {tip && desc && <p className="tooltip-text">{desc}</p>}
          <button className="link" onClick={() => openExternal(wowheadUrl(a.spellId))}>
            Wowhead #{a.spellId} <ExternalLink size={12} strokeWidth={1.5} className="inline-icon" aria-hidden />
          </button>
        </div>
      )}
    </li>
  );
}

function RecapRow({ e, deathT, killingBlow }: { e: RecapEntry; deathT: number; killingBlow: boolean }) {
  const sign = e.kind === 'damage' ? '−' : e.kind === 'heal' ? '+' : '';
  return (
    <tr className={`recap-${e.kind} ${killingBlow ? 'kb-row' : ''}`} title={killingBlow ? messagesOf(deathMsg).killingBlow : undefined}>
      <td className="muted num-cell">{mmss(e.t)} · {relSeconds(e.t - deathT)}</td>
      <td>
        <SpellName spellId={e.spellId} name={e.spellName} size={16} />
        {e.overkill > 0 && <span className="muted"> (overkill {num(e.overkill)})</span>}
      </td>
      <td className="muted">{damageSource(e.source)}</td>
      <td className="num">
        {e.kind === 'buff' || e.kind === 'debuff' ? '—' : `${sign}${num(e.amount)}`}
        {e.absorbed > 0 && <span className="muted"> ({num(e.absorbed)} abs)</span>}
      </td>
      <td className="hp-cell">
        {e.hpPct != null && (
          <span className="hp">
            <span className="hp-value">{Math.round(e.hpPct)}%</span>
            <span className="hp-track">
              <span className={`hp-fill ${e.hpPct < 25 ? 'low' : e.hpPct < 50 ? 'mid' : ''}`} style={{ transform: `scaleX(${e.hpPct / 100})` }} />
            </span>
          </span>
        )}
      </td>
    </tr>
  );
}
