import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, CircleUserRound, Flag, Flame, Skull, TriangleAlert, X, ZoomOut, FileQuestion } from 'lucide-react';
import type { BossCast, Pull, ReplayRef } from '../types';
import { classColor, mmss, num, shortName } from '../lib/format';
import { decodeReplay } from '../lib/replay';
import { auraUptimes, aurasAt, bossHpAt, crucialAt, crucialSpells, deadAt, EV, eventsBetween, fightView, hpAt, mechanicLanes, meterAt, METERS, seriesAt, type FightEventView, type FightMarker, type FightView, type MeterKind } from '../lib/fight';
import { canLoadFull, fightOverlays, headBadge, loadFullPull } from '../lib/fullReplay';
import { nextCast, UPCOMING_MS } from '../lib/replayTimers';
import { useTimeWindow, ZOOM_MIN_MS } from '../lib/useTimeWindow';
import { clusterDeaths, fightMoments, isCollapsed, isPrimary, weighLanes, weightOf, type MechanicWeight, type Moment, type WeightedLane } from '../lib/timelineMoments';
import { baseMechanic, defaultSeverity, displayName, levelPatch, setMechanicView, useMechanicViewVersion, useViewedPull, viewTuning } from '../lib/mechanicView';
import { LevelsMenu } from './MechanicLevel';
import { reportError } from '../lib/errors';
import { useMessages } from '../i18n';
import * as prefs from '../lib/replayPrefs';
import { fightMsg } from './FightReplay.i18n';
import { ReplayView, usePlayback } from './ReplayView';
import { ClipPullContext } from './ClipButton';
import { Colored } from './Names';
import { SpellIcon, SpellName } from './SpellIcon';
import { EmptyState } from './ui/EmptyState';

/** Janela do painel do player focado: o que aconteceu com ele até o instante (ms). */
const FEED_WINDOW_MS = 15_000;
/** Clicar num marcador vai para um pouco antes dele (ms), para ver o que levou até ali. */
const MARKER_LEAD_MS = 3_000;
/** Marcas do eixo da linha do tempo (ms). */
/** Marcas do eixo: o menor passo que deixa até ~10 rótulos na janela. */
const AXIS_STEPS_MS = [5_000, 10_000, 15_000, 30_000, 60_000, 120_000];
const AXIS_MAX_TICKS = 10;
type Filter = 'all' | 'damage' | 'heal' | 'cast' | 'other';

const ROLE_RANK: Record<string, number> = { tank: 0, healer: 1, dps: 2 };

/**
 * Replay completo do pull: o mapa da luta inteira, o quadro do raid, a linha do tempo com os
 * pontos de interesse e o que aconteceu com o player selecionado. Relê o pull no log do PC.
 */
/** Pedido de ir a um instante (o ▶ de fora do replay): cada `n` novo vai a `t`, seleciona `guid` e toca. */
export interface ReplaySeek {
  t: number;
  n: number;
  guid?: string;
}

/**
 * `startAt`: ms do pull em que o replay começa (o ▶ da note de CDs de cura). `seekTo`: comandos de
 * fora (o início do link de visualização) para ir a um instante sem remontar o replay.
 */
export function FightReplay({ pull, startAt = 0, seekTo }: { pull: Pull; startAt?: number; seekTo?: ReplaySeek | null }) {
  const t = useMessages(fightMsg);
  const canLoad = canLoadFull(pull);
  const [full, setFull] = useState<Pull | null>(pull.fight ? pull : null);
  // nível, apelido e escondidas de cada mecânica (lib/mechanicView)
  const shown = useViewedPull(full);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!canLoad) return;
    let stale = false;
    setError(null);
    loadFullPull(pull)
      .then((p) => !stale && setFull(p))
      .catch((e) => !stale && setError(String(e)));
    return () => {
      stale = true;
    };
  }, [pull, tries]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!canLoad) return <EmptyState icon={FileQuestion}>{t.noLog}</EmptyState>;
  if (error)
    return (
      <p className="pad">
        <span className="bad">{t.error(error)}</span>{' '}
        <button className="btn sm" onClick={() => setTries(tries + 1)}>
          {t.retry}
        </button>
      </p>
    );
  if (!full?.fight || !shown) return <p className="muted pad">{t.loading}</p>;
  return <FightReplayInner pull={shown} raw={full} startAt={startAt} seekTo={seekTo ?? null} />;
}

/** `pull`: como o usuário quer ver (nível, apelido, sem as escondidas); `raw`: o relido do log (para reexibir as escondidas no menu). */
function FightReplayInner({ pull, raw, startAt, seekTo }: { pull: Pull; raw: Pull; startAt: number; seekTo: ReplaySeek | null }) {
  const data = useMemo(() => decodeReplay(pull), [pull]);
  const view = useMemo(() => fightView(pull)!, [pull]);
  const classes = useMemo(() => new Map(pull.players.map((p) => [p.guid, p.class] as const)), [pull]);
  const duration = pull.durationMs;
  const pb = usePlayback(0, duration, Math.min(Math.max(0, startAt), duration), false);
  const [selected, setSelected] = useState<string | null>(null);
  const replay = useMemo<ReplayRef>(() => ({ t: 0, from: 0, to: duration, focus: selected ? [selected] : [] }), [duration, selected]);
  // mortes, áreas, machados e defensivos em área (os mesmos do clipe)
  const { isDead, holders, unitHp, auraStacks, vacated, vanished, zones, cc, gateways } = useMemo(() => fightOverlays(pull, view, data), [pull, view, data]);
  // debuffs na cabeça: o usuário escolhe quais (os cruciais do pull, todos ligados no começo)
  const heads = useMemo(() => crucialSpells(view), [view]);
  const [hidden, setHidden] = useState<Set<number>>(() => prefs.hiddenHead(pull.encounterId));
  const setHeads = (next: Set<number>) => {
    prefs.setHiddenHead(pull.encounterId, next);
    setHidden(next);
  };
  const badge = useMemo(() => headBadge(view, hidden), [view, hidden]);
  const hp = selected != null && view.index.has(selected) ? view.data.hp[view.index.get(selected)!] : undefined;
  // janela da linha do tempo (e do slider): o pull inteiro, ou o trecho com zoom
  const [win, setWin] = useState<[number, number]>([0, duration]);
  useEffect(() => setWin([0, duration]), [duration]);
  // tocando, a janela acompanha o instante (vira a página quando ele sai dela)
  useEffect(() => {
    const [a, b] = win;
    if (!pb.playing || (pb.now >= a && pb.now <= b)) return;
    const w = b - a;
    const from = Math.min(Math.max(0, pb.now - w * 0.1), duration - w);
    setWin([from, from + w]);
  }, [pb.now, pb.playing, win, duration]);
  // nível de cada mecânica na linha do tempo: o mesmo do app inteiro (lib/mechanicView); só a faixa
  // dos orbs no chão, que não é uma mecânica, fica nas preferências do replay
  const enc = pull.encounterId;
  const mv = useMechanicViewVersion();
  const [orbs, setOrbs] = useState<MechanicWeight | undefined>(() => prefs.mechanicWeights(enc).orbs);
  const weights = useMemo(() => {
    const o: Record<string, MechanicWeight> = {};
    if (orbs) o.orbs = orbs;
    for (const m of raw.mechanics) if (viewTuning(enc, m.key)?.hidden) o[m.key] = 'hidden';
    return o;
  }, [raw, enc, orbs, mv]); // eslint-disable-line react-hooks/exhaustive-deps
  const weightCtxRef = useRef({ enc, encounterName: pull.encounterName });
  weightCtxRef.current = { enc, encounterName: pull.encounterName };
  const setWeight = useCallback((key: string, w: MechanicWeight | null) => {
    const { enc: curEnc, encounterName } = weightCtxRef.current;
    if (key === 'orbs') {
      const next = { ...prefs.mechanicWeights(curEnc) };
      if (w == null || w === 'major') delete next.orbs;
      else next.orbs = w;
      prefs.setMechanicWeights(curEnc, next);
      setOrbs(next.orbs);
      return;
    }
    // null: volta ao padrão do boss
    setMechanicView(curEnc, key, w == null ? { severity: undefined, hidden: undefined } : levelPatch(w), encounterName).catch((e) => reportError(e));
  }, []);
  const lanes = useMemo(() => {
    const shownLanes = mechanicLanes(pull);
    const keys = new Set(shownLanes.map((l) => l.key));
    // as escondidas continuam no menu, para dá-las de volta
    const hidden = mechanicLanes(raw)
      .filter((l) => !keys.has(l.key))
      .map((l) => ({ ...l, name: displayName(enc, l.key, l.name).name }));
    return weighLanes([...shownLanes, ...hidden], weights);
  }, [pull, raw, enc, weights]);
  const moments = useMemo(() => fightMoments(pull, lanes), [pull, lanes]);
  const seekRef = useRef({ pb, win, duration });
  seekRef.current = { pb, win, duration };
  const seek = useCallback((tt: number, guid?: string) => {
    const { pb: p, win: w, duration: dur } = seekRef.current;
    p.setPlaying(false);
    p.setNow(tt);
    // fora do trecho com zoom: a janela vai até lá
    if (tt < w[0] || tt > w[1]) {
      const span = w[1] - w[0];
      const from = Math.min(Math.max(0, tt - span / 2), dur - span);
      setWin([from, from + span]);
    }
    if (guid) setSelected(guid);
  }, []);
  const toggle = useCallback((g: string) => setSelected((s) => (s === g ? null : g)), []);
  const onClearFocus = useCallback(() => setSelected(null), []);
  // ▶ de fora: vai ao instante, seleciona quem importa e toca
  useEffect(() => {
    if (!seekTo) return;
    seek(seekTo.t, seekTo.guid);
    pb.setPlaying(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seekTo?.n]);

  // medidor aberto (como no Warcraft Logs: categorias no canto; clicar na vida de um boss abre o dano nele)
  const [meter, setMeter] = useState<MeterChoice | null>(null);
  const onPickBoss = useCallback((name: string) => setMeter({ kind: 'done', target: name }), []);
  const t = useMessages(fightMsg);
  // clipe da luta inteira: com o pull relido (as posições do pull todo)
  const clipCtx = useMemo(() => ({ pull, title: `Pull ${pull.pullNumber} · ${pull.encounterName}` }), [pull]);
  // Moment indices change only ~10 times per pull; computing primitives here lets memo(MomentChips) bail out on 99.9% of 30fps ticks
  let currentMoment = -1;
  let prevMomentIdx = -1;
  let nextMomentIdx = -1;
  for (let i = 0; i < moments.length; i++) {
    const at = Math.max(0, moments[i].t - MARKER_LEAD_MS);
    if (at <= pb.now + 50) currentMoment = i;
    if (at < pb.now - 500) prevMomentIdx = i;
    if (nextMomentIdx === -1 && at > pb.now + 50) nextMomentIdx = i;
  }

  return (
    <div className="fight">
      <p className="small muted fight-beta">{t.beta}</p>
      <ClipPullContext.Provider value={clipCtx}>
      <ReplayView
        data={data}
        replay={replay}
        classes={classes}
        moment="failure"
        full
        autoplay={false}
        playback={pb}
        onSelect={setSelected}
        isDead={isDead}
        badge={badge}
        hp={hp}
        overlay={
          <>
            <BossBars pull={pull} view={view} now={pb.now} onPick={onPickBoss} />
            <Meters view={view} pull={pull} now={meter ? pb.now : 0} meter={meter} setMeter={setMeter} classes={classes} onSelect={setSelected} />
            <RaidFrames pull={pull} view={view} now={pb.now} selected={selected} onSelect={toggle} classes={classes} />
          </>
        }
        holders={holders}
        unitHp={unitHp}
        auraStacks={auraStacks}
        vacated={vacated}
        vanished={vanished}
        zones={zones}
        cc={cc}
        gateways={gateways}
        extraFilters={
          heads.length > 0
            ? [
                {
                  key: 'heads',
                  label: t.onHead,
                  icon: <CircleUserRound size={14} strokeWidth={1.75} aria-hidden />,
                  items: heads.map((h) => ({ key: String(h.spellId), spellId: h.spellId, name: h.name })),
                  hidden: new Set([...hidden].map(String)),
                  onChange: (next: Set<string>) => setHeads(new Set([...next].map(Number))),
                },
              ]
            : []
        }
        range={win}
        aboveDock={<MomentChips moments={moments} current={currentMoment} prevIdx={prevMomentIdx} nextIdx={nextMomentIdx} onSeek={seek} classes={classes} win={win} duration={duration} onWin={setWin} />}
        belowMap={
          <FightTimeline pull={pull} view={view} now={pb.now} duration={duration} win={win} onWin={setWin} selected={selected} classes={classes} onSeek={seek} lanes={lanes} weights={weights} onWeight={setWeight} />
        }
      />
      </ClipPullContext.Provider>
      <FocusPanel pull={pull} view={view} now={selected ? pb.now : 0} selected={selected} classes={classes} onClear={onClearFocus} onSeek={seek} />
    </div>
  );
}

interface MeterChoice {
  kind: MeterKind;
  /** dano feito só neste inimigo (clique na vida dele) */
  target?: string;
}

/** Quadro do raid (canto do mapa): vida, morto e debuff crucial de cada player; clicar seleciona. */
const RaidFrames = memo(function RaidFrames({ pull, view, now, selected, onSelect, classes }: { pull: Pull; view: FightView; now: number; selected: string | null; onSelect: (g: string) => void; classes: Map<string, string | null> }) {
  const t = useMessages(fightMsg);
  const order = useMemo(() => [...pull.players].sort((a, b) => (ROLE_RANK[a.role ?? 'dps'] ?? 2) - (ROLE_RANK[b.role ?? 'dps'] ?? 2) || a.name.localeCompare(b.name)), [pull]);
  // recolhido: só um botão no canto (o mapa fica livre); o player selecionado continua no painel de baixo
  const [collapsed, setCollapsed] = useState(prefs.framesCollapsed);
  const toggle = () => {
    prefs.setFramesCollapsed(!collapsed);
    setCollapsed(!collapsed);
  };
  const dead = order.filter((p) => deadAt(view, p.guid, now)).length;
  if (collapsed) {
    return (
      <button className="raid-frames-open fight-overlay btn sm ghost" onClick={toggle} aria-expanded={false} title={t.framesShow}>
        <ChevronUp size={14} strokeWidth={1.75} aria-hidden />
        {t.framesTitle}
        <span className="num muted">{t.framesAlive(order.length - dead, order.length)}</span>
      </button>
    );
  }
  return (
    <div className="raid-frames fight-overlay" role="group" aria-label={t.framesAria}>
      <button className="raid-frames-close btn sm ghost" onClick={toggle} aria-expanded title={t.framesHide} aria-label={t.framesHide}>
        <ChevronDown size={12} strokeWidth={1.75} aria-hidden />
      </button>
      {order.map((p) => {
        const dead = deadAt(view, p.guid, now);
        const hp = dead ? 0 : (hpAt(view, p.guid, now) ?? 100);
        const crucial = dead ? null : crucialAt(view, p.guid, now);
        const color = classColor(classes.get(p.guid));
        return (
          <button key={p.guid} className={`raid-frame ${selected === p.guid ? 'selected' : ''} ${dead ? 'dead' : ''}`} onClick={() => onSelect(p.guid)} aria-pressed={selected === p.guid} title={`${shortName(p.name)} · ${dead ? t.dead : t.hp(hp)}`}>
            <span className="raid-frame-fill" style={{ width: `${hp}%`, background: color }} aria-hidden />
            <span className="raid-frame-name" style={{ color }}>
              {shortName(p.name)}
            </span>
            {crucial && (
              <span className="raid-frame-side">
                <span className="stacked-icon">
                  <SpellIcon spellId={crucial.spellId} size={14} title={crucial.mechanic?.name ?? crucial.name} />
                  {crucial.stacks > 1 && <span className="icon-stacks">{crucial.stacks}</span>}
                </span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
});

/** Vida dos bosses (canto do mapa), com o cast em andamento; clicar abre o dano que cada player deu nele. */
const BossBars = memo(function BossBars({ pull, view, now, onPick }: { pull: Pull; view: FightView; now: number; onPick: (name: string) => void }) {
  const t = useMessages(fightMsg);
  // só os bosses do pull (a captura pega todo inimigo com vida de boss, inclusive os imunes)
  const bosses = useMemo(() => {
    const known = new Set(pull.bosses.map((b) => b.guid));
    return (view.data.bosses ?? []).filter((b) => known.size === 0 || known.has(b.guid));
  }, [pull.bosses, view.data.bosses]);
  const castsByGuid = useMemo(() => {
    const m = new Map<string, BossCast[]>();
    for (const c of pull.casts ?? []) {
      let list = m.get(c.guid);
      if (!list) {
        list = [];
        m.set(c.guid, list);
      }
      list.push(c);
    }
    return m;
  }, [pull.casts]);
  if (bosses.length === 0) return null;
  return (
    <div className="fight-bosses fight-overlay">
      {bosses.map((b) => {
        const hp = bossHpAt(b, now);
        if (hp == null) return null;
        const bossCasts = castsByGuid.get(b.guid);
        const cast = bossCasts?.find((c) => c.end != null && now >= c.t && now <= c.end && !c.interrupted);
        // o que vem depois (é replay: o próximo cast já está no log)
        const next = cast || !bossCasts ? null : nextCast(bossCasts, b.guid, now, UPCOMING_MS);
        return (
          <div key={b.guid} className="fight-boss">
            <button className="fight-boss-bar" onClick={() => onPick(b.name)} title={t.bossTitle(b.name)}>
              <span className="fight-boss-fill" style={{ width: `${hp}%` }} aria-hidden />
              <span className="fight-boss-name">{b.name}</span>
              <span className="fight-boss-hp num">
                {num((b.maxHp * hp) / 100)} · {hp.toFixed(1)}%
              </span>
            </button>
            {cast && cast.end != null && (
              <div className="fight-boss-cast">
                <span className="fight-boss-cast-fill" style={{ width: `${((now - cast.t) / Math.max(1, cast.end - cast.t)) * 100}%` }} aria-hidden />
                <SpellName spellId={cast.spellId} name={cast.name} size={14} />
                <span className="num">{((cast.end - now) / 1000).toFixed(1)}s</span>
              </div>
            )}
            {next && (
              <div className="fight-boss-cast next" title={t.nextCastTitle(next.name)}>
                <SpellName spellId={next.spellId} name={next.name} size={14} />
                <span className="num">{t.nextIn(next.t - now)}</span>
              </div>
            )}
          </div>
        );
      })}
      {/* unidades contadas (regra `units` com `count`): quantas estão vivas agora */}
      {(pull.unitCounts ?? []).map((c) => {
        const n = seriesAt(c.series, now) ?? 0;
        if (n === 0) return null;
        return (
          <div key={c.npc} className="fight-boss-count" title={t.aliveTitle(c.name)}>
            <span>{c.name}</span>
            <span className="num">{t.alive(n)}</span>
          </div>
        );
      })}
    </div>
  );
});

/** Medidores (canto do mapa): categorias; clique entra, botão direito (ou a seta) volta. */
const Meters = memo(function Meters({
  view,
  pull,
  now,
  meter,
  setMeter,
  classes,
  onSelect,
}: {
  view: FightView;
  pull: Pull;
  now: number;
  meter: MeterChoice | null;
  setMeter: (m: MeterChoice | null) => void;
  classes: Map<string, string | null>;
  onSelect: (guid: string) => void;
}) {
  const t = useMessages(fightMsg);
  const names = useMemo(() => new Map(pull.players.map((p) => [p.guid, shortName(p.name)] as const)), [pull]);
  const [collapsed, setCollapsed] = useState(prefs.metersCollapsed);
  const collapse = () => {
    prefs.setMetersCollapsed(!collapsed);
    setCollapsed(!collapsed);
  };
  const back = (ev: React.MouseEvent) => {
    ev.preventDefault();
    setMeter(null);
  };
  // cabeçalho sempre visível: voltar (dentro de uma categoria), título e recolher/expandir
  const head = (
    <div className="fight-meters-head small">
      {meter && (
        <button className="link small" onClick={back} aria-label={t.back}>
          ‹
        </button>
      )}
      <span>{!meter ? t.categories : meter.target ? t.doneTo(meter.target) : t.meters[meter.kind]}</span>
      <button className="btn sm ghost fight-meters-collapse" onClick={collapse} aria-expanded={!collapsed} aria-label={collapsed ? t.expand : t.collapse} title={collapsed ? t.expand : t.collapse}>
        {collapsed ? <ChevronUp size={14} strokeWidth={1.75} aria-hidden /> : <ChevronDown size={14} strokeWidth={1.75} aria-hidden />}
      </button>
    </div>
  );
  if (!meter || collapsed) {
    return (
      <div className={collapsed ? 'fight-meters fight-overlay collapsed' : 'fight-meters fight-overlay'} onContextMenu={meter ? back : (ev) => ev.preventDefault()}>
        {head}
        {!collapsed && (
          <ul className="plain">
            {METERS.map((k) => (
              <li key={k}>
                <button className="fight-meter-cat small" onClick={() => setMeter({ kind: k })}>
                  {t.meters[k]}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  const rows = meterAt(view, meter.kind, now, meter.target);
  const top = rows[0]?.amount ?? 1;
  const total = rows.reduce((s, r) => s + r.amount, 0) || 1;
  const secs = Math.max(1, now / 1000);
  return (
    <div className="fight-meters fight-overlay" onContextMenu={back} title={t.metersBack}>
      {head}
      {rows.length === 0 ? (
        <p className="muted small">{t.noRows}</p>
      ) : (
        <ul className="plain fight-meter-rows">
          {rows.map((r) => {
            const player = meter.kind !== 'takenBy';
            return (
              <li key={r.key}>
                <button className="fight-meter-row small" onClick={() => player && onSelect(r.key)} disabled={!player} title={`${player ? (names.get(r.key) ?? r.name) : r.name} · ${num(r.amount)}`}>
                  <span className="fight-meter-fill" style={{ width: `${(r.amount / top) * 100}%`, ...(player ? { background: classColor(classes.get(r.key)) } : {}) }} aria-hidden />
                  {player ? (
                    <span className="fight-meter-name" style={{ color: classColor(classes.get(r.key)) }}>
                      {names.get(r.key) ?? r.name}
                    </span>
                  ) : (
                    <span className="fight-meter-name">
                      <SpellName spellId={r.spellId} name={r.name} size={14} />
                    </span>
                  )}
                  <span className="fight-meter-num num">
                    {num(r.amount)} <span className="muted">({num(r.amount / secs)}, {Math.round((r.amount / total) * 100)}%)</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
});

/** Static tracks of FightTimeline, isolated from 33ms `now` ticks and `hover` updates. */
const FightTimelineTracks = memo(function FightTimelineTracks({
  pull,
  view,
  duration,
  win,
  onWin,
  selected,
  classes,
  onSeek,
  lanes,
  weights,
  onWeight,
  geoWidth,
  startPan,
}: {
  pull: Pull;
  view: FightView;
  duration: number;
  win: [number, number];
  onWin: (w: [number, number]) => void;
  selected: string | null;
  classes: Map<string, string | null>;
  onSeek: (t: number, guid?: string) => void;
  lanes: WeightedLane[];
  weights: Record<string, MechanicWeight>;
  onWeight: (key: string, w: MechanicWeight | null) => void;
  geoWidth: number;
  startPan: (e: React.PointerEvent<HTMLDivElement>) => void;
}) {
  const t = useMessages(fightMsg);
  const [w0, w1] = win;
  const span = Math.max(1, w1 - w0);
  const pct = (tt: number) => `${Math.min(100, Math.max(0, ((tt - w0) / span) * 100))}%`;
  const inWin = (tt: number) => tt >= w0 && tt <= w1;
  const names = useMemo(() => new Map(pull.players.map((p) => [p.guid, shortName(p.name)] as const)), [pull]);
  // casts do boss com duração, por spell: o segmento por baixo das marcas da faixa (como as barras do Warcraft Logs)
  const castsBySpell = useMemo(() => {
    const m = new Map<number, { t: number; end: number }[]>();
    for (const c of pull.casts ?? []) {
      if (c.end == null || c.end <= c.t) continue;
      const list = m.get(c.spellId) ?? [];
      list.push({ t: c.t, end: c.end });
      m.set(c.spellId, list);
    }
    return m;
  }, [pull]);
  // player em foco: os debuffs da regra e os defensivos dele no pull inteiro, com o tempo de cada um
  const focusAuras = useMemo(() => (selected ? auraUptimes(view, selected, duration) : []), [view, selected, duration]);
  const weightByKey = useMemo(() => new Map(lanes.map((l) => [l.key, l.weight] as const)), [lanes]);
  const markerWeight = (m: FightMarker): MechanicWeight => (m.mechanicKey ? (weightByKey.get(m.mechanicKey) ?? weightOf(m.mechanicKey, m.severity ?? 'none', weights)) : 'major');
  // falhas: as graves e gravíssimas de todo mundo; as leves só do player focado; as escondidas nunca
  const shown = (m: FightMarker) => {
    if (m.kind !== 'failure') return true;
    const w = markerWeight(m);
    return w !== 'hidden' && (isPrimary(w) || (selected != null && m.guid === selected));
  };
  const markers = view.markers.filter(shown);
  const [byMechanic, setByMechanic] = useState(prefs.mechanicLanes);
  const [showMinor, setShowMinor] = useState(prefs.minorLanes);
  const primary = lanes.filter((l) => isPrimary(l.weight));
  const minor = lanes.filter((l) => isCollapsed(l.weight));
  const failed = primary.reduce((n, l) => n + l.failures, 0);
  const lane = (kind: FightMarker['kind']) => markers.filter((m) => m.kind === kind && inWin(m.t));
  const phases = pull.phaseMarks ?? [];
  // a faixa fica mesmo sem nada no trecho com zoom (senão as faixas pulam)
  const has = new Set<string>([...markers.map((m) => m.kind), ...(phases.length ? ['phase'] : [])]);
  // clicar no trilho (fora de um marcador) vai para aquele instante
  const seekFromTrack = (ev: React.MouseEvent<HTMLDivElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    onSeek(w0 + ((ev.clientX - r.left) / Math.max(1, r.width)) * span);
  };
  const axis: number[] = [];
  const step = AXIS_STEPS_MS.find((s) => span / s <= AXIS_MAX_TICKS) ?? AXIS_STEPS_MS[AXIS_STEPS_MS.length - 1];
  for (let x = Math.ceil(w0 / step) * step || step; x < w1; x += step) if (x > w0) axis.push(x);
  // depois da call de wipe (ou do corte da análise): o resto do pull fica hachurado
  const endT = pull.wipeCall?.t ?? pull.cutoffT ?? null;
  const afterEnd =
    endT != null && endT < w1 ? <span className="fight-after-call" style={{ left: pct(Math.max(endT, w0)) }} title={pull.wipeCall ? t.afterCall : t.moment.cutoff} aria-hidden /> : null;
  // com um player em foco, só as mortes e os erros dele ficam acesos; o resto (dos outros, frontais) apaga
  const dim = (m: FightMarker) => selected != null && (m.kind === 'cast' || m.guid !== selected);
  const markerButton = (m: FightMarker, i: number) => {
    const who = m.guid ? (names.get(m.guid) ?? null) : null;
    const label = m.kind === 'death' ? t.diedTo(m.label) : m.label;
    return (
      <button
        key={`${m.kind}-${m.t}-${i}`}
        className={`fight-marker ${m.kind} ${m.kind === 'failure' ? markerWeight(m) : ''} ${dim(m) ? 'dim' : ''} ${m.guid && m.guid === selected ? 'mine' : ''}`}
        style={{ left: pct(m.t), ...(m.kind === 'death' && m.guid ? { color: classColor(classes.get(m.guid)) } : {}) }}
        title={t.markerTitle(mmss(m.t), label, who)}
        aria-label={t.markerTitle(mmss(m.t), label, who)}
        onClick={(ev) => {
          ev.stopPropagation();
          onSeek(Math.max(0, m.t - MARKER_LEAD_MS), m.guid);
        }}
      >
        {m.kind === 'death' ? '✕' : m.kind === 'failure' && m.spellId ? <SpellIcon spellId={m.spellId} size={14} hover={false} /> : null}
      </button>
    );
  };
  // mortes coladas viram uma bolha com quantas são; clicar aproxima até elas se separarem
  const zoomTo = (from: number, to: number) => {
    const pad = MARKER_LEAD_MS + 1_000;
    let a = from - pad;
    let b = to + pad;
    if (b - a < ZOOM_MIN_MS) {
      const mid = (a + b) / 2;
      a = mid - ZOOM_MIN_MS / 2;
      b = mid + ZOOM_MIN_MS / 2;
    }
    a = Math.max(0, a);
    b = Math.min(duration, Math.max(b, a + ZOOM_MIN_MS));
    onSeek(Math.max(0, from - MARKER_LEAD_MS));
    if (b - a < span * 0.95) onWin([a, b]);
  };
  const clusters = clusterDeaths(lane('death'), span / Math.max(1, geoWidth));
  const deathNodes = clusters.map((c, i) => {
    if (c.deaths.length === 1) return markerButton(c.deaths[0], i);
    const mine = selected != null && c.deaths.some((d) => d.guid === selected);
    const lines = c.deaths.map((d) => t.markerTitle(mmss(d.t), t.diedTo(d.label), d.guid ? (names.get(d.guid) ?? null) : null)).join('\n');
    return (
      <button
        key={`cluster-${c.t}`}
        className={`fight-cluster num ${selected != null && !mine ? 'dim' : ''} ${mine ? 'mine' : ''}`}
        style={{ left: pct((c.t + c.end) / 2) }}
        title={t.clusterTitle(c.deaths.length, lines)}
        aria-label={t.clusterTitle(c.deaths.length, lines)}
        onClick={(ev) => {
          ev.stopPropagation();
          zoomTo(c.t, c.end);
        }}
      >
        {c.deaths.length}
      </button>
    );
  });
  const segment = (a: number, b: number, key: string, className: string, title?: string, onClick?: () => void) =>
    b < w0 || a > w1 ? null : (
      <span
        key={key}
        className={className}
        style={{ left: pct(Math.max(a, w0)), width: `max(2px, calc(${pct(Math.min(b, w1))} - ${pct(Math.max(a, w0))}))` }}
        title={title}
        onClick={
          onClick &&
          ((ev) => {
            ev.stopPropagation();
            onClick();
          })
        }
        aria-hidden
      />
    );
  const deathCount = pull.deaths.filter((d) => !d.ignored).length;
  const rows: [string, React.ReactNode, string, React.ReactNode?][] = [
    [
      t.lanes.phases,
      phases.filter((p, i) => p.t <= w1 && (phases[i + 1]?.t ?? duration) >= w0).map((p) => [p, phases.indexOf(p)] as const).map(([p, i]) => (
        <span key={p.key} className={`fight-phase ${i % 2 ? 'alt' : ''}`} style={{ left: pct(p.t), width: `calc(${pct(phases[i + 1]?.t ?? duration)} - ${pct(p.t)})` }} title={`${mmss(p.t)} · ${p.name}`}>
          {p.name}
        </span>
      )),
      'phase',
    ],
    [t.lanes.deaths, deathNodes, 'death', deathCount > 0 ? <span className="num fight-lane-fails wipe">{deathCount}</span> : null],
    // com as faixas por mecânica, as falhas e os frontais aparecem nelas
    ...(byMechanic ? [] : ([[t.lanes.failures, lane('failure').map(markerButton), 'failure'], [t.lanes.casts, lane('cast').map(markerButton), 'cast']] as [string, React.ReactNode, string][])),
  ];
  const toggleLanes = () => {
    prefs.setMechanicLanes(!byMechanic);
    setByMechanic(!byMechanic);
  };
  const toggleMinor = () => {
    prefs.setMinorLanes(!showMinor);
    setShowMinor(!showMinor);
  };
  // gráfico dos orbs no chão: degraus no trecho mostrado (0 a 1000 na largura, 0 a 100 na altura)
  const seriesPath = (pts: [number, number][]) => {
    const max = Math.max(1, ...pts.map((p) => p[1]));
    const x = (tt: number) => Math.min(1000, Math.max(0, ((tt - w0) / span) * 1000));
    const y = (n: number) => 100 - (n / max) * 88;
    let d = 'M0,100';
    let last = 0;
    for (const [tt, n] of pts) {
      if (tt > w1) break;
      d += `L${x(tt).toFixed(1)},${y(last).toFixed(1)}L${x(tt).toFixed(1)},${y(n).toFixed(1)}`;
      last = n;
    }
    return `${d}L1000,${y(last).toFixed(1)}L1000,100Z`;
  };
  const laneRow = (l: WeightedLane) => {
    const name = l.key === 'orbs' ? t.lanes.orbs : l.name;
    return (
      <div key={l.key} className={`fight-lane mech ${l.weight}`}>
        <span className="small fight-lane-label" title={name}>
          {l.spellId ? <SpellIcon spellId={l.spellId} size={14} hover={false} /> : null}
          <span className="fight-lane-name">{name}</span>
          <span className={`num fight-lane-fails ${l.weight}`}>{l.failures > 0 ? l.failures : ''}</span>
        </span>
        <div className="fight-track" onClick={seekFromTrack} onPointerDown={startPan}>
          {afterEnd}
          {l.spellId != null && (castsBySpell.get(l.spellId) ?? []).map((c, i) => segment(c.t, c.end, `cast-${i}`, 'fight-cast-seg', t.castSeg(name, mmss(c.t))))}
          {l.series && (
            <svg className={`fight-series ${selected != null ? 'dim' : ''}`} viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden>
              <path d={seriesPath(l.series)} />
            </svg>
          )}
          {l.marks
            .filter((m) => inWin(m.t))
            .map((m, i) => {
              const who = m.guid ? (names.get(m.guid) ?? null) : (m.label ?? null);
              const label = t.markerTitle(mmss(m.t), m.ok ? name : `${name} · ${t.laneFailed}`, who);
              return (
                <button
                  key={`${m.t}-${i}`}
                  className={`fight-mark ${m.ok ? 'ok' : 'bad'} ${l.weight} ${selected != null && (m.ok || m.guid !== selected) ? 'dim' : ''} ${!m.ok && m.guid && m.guid === selected ? 'mine' : ''}`}
                  style={{ left: pct(m.t) }}
                  title={label}
                  aria-label={label}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onSeek(Math.max(0, m.t - MARKER_LEAD_MS), m.guid);
                  }}
                />
              );
            })}
        </div>
      </div>
    );
  };
  return (
    <>
      {/* a régua fica colada embaixo do slider: os dois são o mesmo trilho */}
      <div className="fight-axis">
        <span className="fight-col-head">
          <span>{t.colName}</span>
          <span>{t.colCount}</span>
        </span>
        <div className="fight-track" aria-hidden onPointerDown={startPan}>
          {axis.map((x) => (
            <span key={x} className="fight-tick" style={{ left: pct(x) }}>
              {mmss(x)}
            </span>
          ))}
        </div>
      </div>
      {rows
        .filter(([, , kind]) => has.has(kind))
        .map(([label, items, kind, extra]) => (
          <div key={label} className={`fight-lane ${kind}`}>
            <span className="small fight-lane-label">
              <span className="fight-lane-name">{label}</span>
              {extra}
            </span>
            <div className="fight-track" onClick={seekFromTrack} onPointerDown={startPan}>
              {afterEnd}
              {items}
            </div>
          </div>
        ))}
      {lanes.length > 0 && (
        <div className="fight-lane fight-lanes-head">
          <button className="btn sm ghost fight-lanes-toggle" aria-expanded={byMechanic} onClick={toggleLanes} title={`${byMechanic ? t.lanesHide : t.lanesShow} · ${t.lanesKey}`}>
            {byMechanic ? <ChevronDown size={12} strokeWidth={1.75} aria-hidden /> : <ChevronRight size={12} strokeWidth={1.75} aria-hidden />}
            {t.lanes.mechanics}
            {!byMechanic && failed > 0 && <span className="num fight-lane-fails">{failed}</span>}
          </button>
          <WeightMenu pull={pull} lanes={lanes} onSet={onWeight} />
        </div>
      )}
      {/* as faixas rolam sozinhas: a linha do tempo não empurra o mapa para fora da tela */}
      {byMechanic && (primary.length > 0 || minor.length > 0) && (
        <div className="fight-lanes">
          {primary.map(laneRow)}
          {minor.length > 0 && (
            <div className="fight-lane fight-minor-head">
              <button className="btn sm ghost fight-lanes-toggle" aria-expanded={showMinor} onClick={toggleMinor} title={showMinor ? t.minorHide : t.minorShow}>
                {showMinor ? <ChevronDown size={12} strokeWidth={1.75} aria-hidden /> : <ChevronRight size={12} strokeWidth={1.75} aria-hidden />}
                {t.minorLanes}
                <span className="num muted">{minor.length}</span>
              </button>
              <span />
            </div>
          )}
          {showMinor && minor.map(laneRow)}
        </div>
      )}
      {selected && focusAuras.length > 0 && (
        <div className="fight-lanes fight-focus-lanes" role="group" aria-label={t.focusLanes(names.get(selected) ?? '')}>
          <div className="fight-lane fight-focus-lanes-head">
            <span className="fight-col-head">
              <span className="fight-lane-name">
                {t.focusLanesOn} <span style={{ color: classColor(classes.get(selected)) }}>{names.get(selected)}</span>
              </span>
              <span>{t.colUptime}</span>
            </span>
            <span />
          </div>
          {focusAuras.map((a) => (
            <div key={a.spellId} className={`fight-lane aura ${a.debuff ? 'debuff' : 'defensive'}`}>
              <span className="small fight-lane-label" title={a.name}>
                <SpellIcon spellId={a.spellId} size={14} hover={false} />
                <span className="fight-lane-name">{a.name}</span>
                <span className="num fight-lane-fails">{Math.round(a.uptime * 100)}%</span>
              </span>
              <div className="fight-track" onClick={seekFromTrack} onPointerDown={startPan}>
                {afterEnd}
                {a.spans.map(([from, to], i) => segment(from, to, `a-${i}`, 'fight-aura-seg', t.auraSeg(a.name, mmss(from), mmss(to)), () => onSeek(Math.max(0, from - MARKER_LEAD_MS), selected)))}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
});

/** Linha do tempo do pull: fases, mortes, falhas graves (as menores só do selecionado) e frontais. */
function FightTimeline({
  pull,
  view,
  now,
  duration,
  win,
  onWin,
  selected,
  classes,
  onSeek,
  lanes,
  weights,
  onWeight,
}: {
  pull: Pull;
  view: FightView;
  now: number;
  duration: number;
  /** trecho mostrado (zoom) e como mudar */
  win: [number, number];
  onWin: (w: [number, number]) => void;
  selected: string | null;
  classes: Map<string, string | null>;
  onSeek: (t: number, guid?: string) => void;
  /** faixas por mecânica com o peso valendo (o do usuário por cima do da regra) */
  lanes: WeightedLane[];
  weights: Record<string, MechanicWeight>;
  /** muda o nível de uma faixa (null = padrão do boss) */
  onWeight: (key: string, w: MechanicWeight | null) => void;
}) {
  const t = useMessages(fightMsg);
  const [w0, w1] = win;
  const span = Math.max(1, w1 - w0);
  const pct = (tt: number) => `${Math.min(100, Math.max(0, ((tt - w0) / span) * 100))}%`;
  const inWin = (tt: number) => tt >= w0 && tt <= w1;
  const { rootRef, startPan, panning, zoomed, swallowClick } = useTimeWindow({
    duration,
    win,
    onWin,
    measure: () => rootRef.current?.querySelector('.fight-lane .fight-track') ?? null,
  });
  const startPanRef = useRef(startPan);
  startPanRef.current = startPan;
  const stableStartPan = useCallback((e: React.PointerEvent<HTMLDivElement>) => startPanRef.current(e), []);
  // onde ficam os trilhos dentro da linha do tempo (px): a agulha e a linha do mouse atravessam todas as faixas
  const [geo, setGeo] = useState<{ left: number; width: number } | null>(null);
  const measureGeo = () => {
    const root = rootRef.current;
    const track = root?.querySelector<HTMLElement>('.fight-lane .fight-track');
    if (!root || !track) return;
    const r = root.getBoundingClientRect();
    const k = track.getBoundingClientRect();
    const left = Math.round(k.left - r.left);
    const width = Math.round(k.width);
    // 1px de folga: arredondamento não vira um laço de medidas
    setGeo((g) => (g && Math.abs(g.left - left) <= 1 && Math.abs(g.width - width) <= 1 ? g : { left, width }));
  };
  // mede quando as faixas mudam e quando a linha do tempo ou o trilho mudam de tamanho (a coluna dos
  // nomes alarga ou encolhe com as faixas abertas); nunca a cada quadro
  useLayoutEffect(() => {
    measureGeo();
    const root = rootRef.current;
    const track = root?.querySelector<HTMLElement>('.fight-lane .fight-track');
    if (!root) return;
    const ro = new ResizeObserver(() => measureGeo());
    ro.observe(root);
    if (track) ro.observe(track);
    return () => ro.disconnect();
  }, [lanes]); // eslint-disable-line react-hooks/exhaustive-deps
  const [hover, setHover] = useState<number | null>(null);
  const onMove = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (!geo || panning) return setHover(null);
    const x = ev.clientX - ev.currentTarget.getBoundingClientRect().left - geo.left;
    setHover(x >= 0 && x <= geo.width ? w0 + (x / geo.width) * span : null);
  };
  return (
    <div
      className={`fight-timeline ${zoomed ? 'pannable' : ''} ${panning ? 'panning' : ''}`}
      aria-label={t.timelineAria}
      role="group"
      ref={rootRef}
      onClickCapture={swallowClick}
      onPointerMove={onMove}
      onPointerLeave={() => setHover(null)}
    >
      <FightTimelineTracks
        pull={pull}
        view={view}
        duration={duration}
        win={win}
        onWin={onWin}
        selected={selected}
        classes={classes}
        onSeek={onSeek}
        lanes={lanes}
        weights={weights}
        onWeight={onWeight}
        geoWidth={geo?.width ?? 600}
        startPan={stableStartPan}
      />
      {geo && (
        <div className="fight-tl-overlay" style={{ left: geo.left, width: geo.width }} aria-hidden>
          {inWin(now) && <span className="fight-now" style={{ left: pct(now) }} />}
          {hover != null && (
            <span className="fight-hover" style={{ left: pct(hover) }}>
              <span className="fight-hover-time num">{mmss(hover)}</span>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** Nível de cada mecânica, direto da linha do tempo: vale no app inteiro; o padrão vem da regra do boss. */
function WeightMenu({ pull, lanes, onSet }: { pull: Pull; lanes: WeightedLane[]; onSet: (key: string, w: MechanicWeight | null) => void }) {
  const t = useMessages(fightMsg);
  const items = lanes.map((l) => ({
    key: l.key,
    name: l.key === 'orbs' ? t.lanes.orbs : l.name,
    spellId: l.spellId,
    level: l.weight,
    defaultLevel: (l.key === 'orbs' ? 'major' : defaultSeverity(baseMechanic(pull.encounterId, l.key), pull.difficultyId, l.severity)) as MechanicWeight,
  }));
  return <LevelsMenu items={items} onSet={onSet} />;
}

/** Momentos principais do pull em chips, com setas para pular de um ao outro; o zoom fica no fim da linha. */
const MomentChips = memo(function MomentChips({
  moments,
  current,
  prevIdx,
  nextIdx,
  onSeek,
  classes,
  win,
  duration,
  onWin,
}: {
  moments: Moment[];
  current: number;
  prevIdx: number;
  nextIdx: number;
  onSeek: (t: number, guid?: string) => void;
  classes: Map<string, string | null>;
  win: [number, number];
  duration: number;
  onWin: (w: [number, number]) => void;
}) {
  const t = useMessages(fightMsg);
  const at = (m: Moment) => Math.max(0, m.t - MARKER_LEAD_MS);
  const go = (m: Moment) => onSeek(at(m), m.kind === 'firstDeath' || m.kind === 'firstFail' ? m.guid : undefined);
  const prev = prevIdx >= 0 ? moments[prevIdx] : undefined;
  const next = nextIdx >= 0 ? moments[nextIdx] : undefined;
  const zoomed = win[0] > 0 || win[1] < duration;
  const label = (m: Moment) => {
    switch (m.kind) {
      case 'firstFail':
        return (
          <>
            <TriangleAlert size={13} strokeWidth={1.75} className="fight-moment-icon minor" aria-hidden />
            {t.moment.firstFail}
            {m.label && <SpellName spellId={m.spellId} name={m.label} size={14} />}
          </>
        );
      case 'firstDeath':
        return (
          <>
            <Skull size={13} strokeWidth={1.75} className="fight-moment-icon wipe" aria-hidden />
            {t.moment.firstDeath}
            {m.label && (
              <span className="fight-moment-who" style={{ color: classColor(m.guid ? classes.get(m.guid) : null) }}>
                {shortName(m.label)}
              </span>
            )}
          </>
        );
      case 'peak':
        return (
          <>
            <Flame size={13} strokeWidth={1.75} className="fight-moment-icon major" aria-hidden />
            {t.peak(m.count ?? 0)}
          </>
        );
      default:
        return (
          <>
            <Flag size={13} strokeWidth={1.75} className="fight-moment-icon" aria-hidden />
            {t.moment[m.kind]}
          </>
        );
    }
  };
  return (
    <div className="fight-moments" role="toolbar" aria-label={t.momentsAria}>
      {moments.length > 0 && (
        <>
          <button className="btn sm ghost fight-moment-step" disabled={!prev} onClick={() => prev && go(prev)} aria-label={t.prevMoment} title={t.prevMoment}>
            <ChevronLeft size={14} strokeWidth={1.75} aria-hidden />
          </button>
          {moments.map((m, i) => (
            <button
              key={`${m.kind}-${m.t}`}
              className={`btn sm ghost fight-moment ${m.kind === 'firstDeath' || m.kind === 'wipeCall' ? 'key' : ''} ${i === current ? 'pressed' : ''}`}
              aria-pressed={i === current}
              onClick={() => go(m)}
              title={m.kind === 'peak' ? t.peakTitle(m.count ?? 0, mmss(m.t), mmss(m.end ?? m.t)) : undefined}
            >
              <span className="num muted fight-moment-time">{m.kind === 'peak' && mmss(m.end ?? m.t) !== mmss(m.t) ? `${mmss(m.t)}–${mmss(m.end ?? m.t)}` : mmss(m.t)}</span>
              {label(m)}
            </button>
          ))}
          <button className="btn sm ghost fight-moment-step" disabled={!next} onClick={() => next && go(next)} aria-label={t.nextMoment} title={t.nextMoment}>
            <ChevronRight size={14} strokeWidth={1.75} aria-hidden />
          </button>
        </>
      )}
      <span className="fight-moments-zoom">
        {zoomed ? (
          <button className="btn sm ghost fight-zoom-reset" onClick={() => onWin([0, duration])} title={t.zoomReset} aria-label={t.zoomReset}>
            <ZoomOut size={13} strokeWidth={1.75} aria-hidden />
            <span className="num">{`${mmss(win[0])}–${mmss(win[1])}`}</span>
          </button>
        ) : (
          <span className="small muted fight-zoom-hint" title={t.zoomHint}>
            {t.zoomShort}
          </span>
        )}
      </span>
    </div>
  );
});

/** O player selecionado: vida, debuffs ativos, o que aconteceu com ele até o instante e os erros dele. */
const FocusPanel = memo(function FocusPanel({
  pull,
  view,
  now,
  selected,
  classes,
  onClear,
  onSeek,
}: {
  pull: Pull;
  view: FightView;
  now: number;
  selected: string | null;
  classes: Map<string, string | null>;
  onClear: () => void;
  onSeek: (t: number, guid?: string) => void;
}) {
  const t = useMessages(fightMsg);
  const [filter, setFilter] = useState<Filter>('all');
  // defensivos: spells que aparecem como buff defensivo em alguém (o cast deles ganha destaque)
  const defensives = useMemo(() => new Set(view.data.auras.filter((a) => a[5] === 0).map((a) => a[1])), [view]);
  if (!selected) return <p className="muted small fight-focus-empty">{t.focusEmpty}</p>;
  const player = pull.players.find((p) => p.guid === selected);
  if (!player) return null;
  const color = classColor(classes.get(selected));
  const dead = deadAt(view, selected, now);
  const hp = dead ? 0 : (hpAt(view, selected, now) ?? 100);
  const auras = aurasAt(view, selected, now);
  const kindOf = (e: FightEventView): Filter => (e.kind === EV.damage ? 'damage' : e.kind === EV.heal ? 'heal' : e.kind === EV.cast ? 'cast' : 'other');
  const events = eventsBetween(view, selected, now - FEED_WINDOW_MS, now).filter((e) => filter === 'all' || kindOf(e) === filter);
  const marks = view.markers.filter((m) => m.guid === selected);
  return (
    <div className="fight-focus">
      <div className="fight-focus-side">
        <div className="fight-focus-head">
          <strong style={{ color }}>{shortName(player.name)}</strong>
          <span className="muted small">{dead ? t.dead : t.hp(hp)}</span>
          <button className="btn sm ghost" onClick={onClear} aria-label={t.clear} title={t.clear}>
            <X size={14} strokeWidth={1.75} aria-hidden />
          </button>
        </div>
        <div className="fight-hpbar" aria-hidden>
          <span style={{ width: `${hp}%`, background: color }} />
        </div>
        <span className="muted small">{t.aurasTitle}</span>
        {auras.length === 0 ? (
          <p className="muted small">{t.noAuras}</p>
        ) : (
          <ul className="plain small fight-auras">
            {auras.map((a) => (
              <li key={`${a.spellId}-${a.from}`} className={a.mechanic ? 'crucial' : a.debuff ? '' : 'buff'}>
                <SpellName spellId={a.spellId} name={a.name} size={16} />
                {a.stacks > 1 && <span className="chip">{t.stacks(a.stacks)}</span>}
                {a.mechanic && (
                  <span className="chip bad with-icon">
                    <SpellName spellId={a.spellId} name={a.mechanic.name} size={14} />
                  </span>
                )}
                <span className="muted num">{t.remaining(a.to - now)}</span>
              </li>
            ))}
          </ul>
        )}
        <span className="muted small">{t.marksTitle}</span>
        {marks.length === 0 ? (
          <p className="muted small">{t.noMarks}</p>
        ) : (
          <ul className="plain small fight-marks">
            {marks.map((m, i) => (
              <li key={`${m.kind}-${m.t}-${i}`}>
                <button className="link small num" onClick={() => onSeek(Math.max(0, m.t - MARKER_LEAD_MS))}>
                  {mmss(m.t)}
                </button>
                {m.kind === 'death' ? <span className="bad">{t.diedTo(m.label)}</span> : <SpellName spellId={m.spellId} name={m.label} size={16} />}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="fight-feed">
        <div className="fight-feed-head">
          <span className="muted small">{t.eventsTitle(FEED_WINDOW_MS / 1000)}</span>
          <span className="fight-filters" role="group">
            {(Object.keys(t.filters) as Filter[]).map((f) => (
              <button key={f} className={`btn sm ghost ${filter === f ? 'pressed' : ''}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                {t.filters[f]}
              </button>
            ))}
          </span>
        </div>
        {events.length === 0 ? (
          <p className="muted small">{t.noEvents}</p>
        ) : (
          <ul className="plain small fight-events">
            {events.map((e, i) => (
              <EventRow key={`${e.t}-${i}`} e={e} now={now} defensive={e.kind === EV.cast && defensives.has(e.spellId)} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
});

function EventRow({ e, now, defensive }: { e: FightEventView; now: number; defensive: boolean }) {
  const t = useMessages(fightMsg);
  const rel = Math.round((e.t - now) / 100) * 100;
  return (
    <li className={`fight-event k${e.kind} ${e.mechanic ? 'mech' : ''}`}>
      <span className="muted num">{mmss(e.t)} · {t.relTime(rel)}</span>
      <SpellName spellId={e.spellId} name={e.name} size={16} />
      {e.kind === EV.damage && <span className="num bad">-{num(e.amount)}</span>}
      {e.kind === EV.heal && <span className="num good">+{num(e.amount)}</span>}
      {e.kind === EV.interrupt && e.extra && <span><Colored text={t.interrupted(e.extra.name)} spells={[e.extra]} /></span>}
      {e.kind === EV.dispel && e.extra && <span><Colored text={t.dispelled(e.extra.name, e.other)} spells={[e.extra]} /></span>}
      {e.kind === EV.resurrect && <span>{t.resurrected(e.other)}</span>}
      {(e.kind === EV.damage || e.kind === EV.heal) && e.other && <span className="muted">{t.from(e.other)}</span>}
      {e.kind === EV.cast && e.other && <span className="muted">{t.on(e.other)}</span>}
      {e.mechanic && (
        <span className="chip bad with-icon">
          <SpellName spellId={e.spellId} name={e.mechanic.name} size={14} />
        </span>
      )}
      {defensive && <span className="chip">{t.defensive}</span>}
    </li>
  );
}
