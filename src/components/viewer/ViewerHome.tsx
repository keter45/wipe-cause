// Página inicial do link de visualização: o try da vez (resultado, gatilho, mortes, erros) e o
// resumo do boss na noite, passando de try em try. Pouco texto: ícones de boss e de habilidade,
// barras e marcas.
//
// Quem manda no try mostrado é este componente (`viewedId`). "Acompanhando" = mostra sempre o último
// try e anda sozinho quando chega um novo; ir para um try anterior para de acompanhar e aparece o
// botão do try novo; voltar ao último volta a acompanhar.

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ExternalLink, Radio, SlidersHorizontal, Star, User, Users } from 'lucide-react';
import type { Pull } from '../../types';
import type { PullTab } from '../PullView';
import type { LiveStatus } from '../../lib/api';
import { analyzePull, lowestBossHp } from '../../lib/verdict';
import { bossKey, summarizeNight } from '../../lib/night';
import { phaseCountOf, progressLabel, pullProgress, reachedPhase } from '../../lib/phases';
import { mechanicSpellId } from '../../lib/spells';
import { wipeCallText } from '../../lib/wipeCall';
import { raidOnly } from '../../lib/content';
import { classColor, longDuration, mmss, ROLE_LABEL, shortName } from '../../lib/format';
import { setMode, setSoloCharacter } from '../../lib/mode';
import { BossIcon, BossName, PlayerName } from '../Names';
import { Popover } from '../Popover';
import { SpellIcon, SpellName } from '../SpellIcon';
import { FightReplay, type ReplaySeek } from '../FightReplay';
import { findingMoment } from '../PullView';
import { canLoadFull } from '../../lib/fullReplay';
import { useMessages } from '../../i18n';
import { viewerHomeMsg } from './ViewerHome.i18n';
import { MyTryCard, PlayAt, TryMetrics } from './ViewerPanels';
import { REPLAY_LEAD_MS } from '../../lib/replay';
import {
  resetViewerPrefs,
  setViewerMe,
  setViewerPreset,
  toggleViewerSection,
  useViewerPrefs,
  VIEWER_SECTIONS,
  type ViewerPreset,
  type ViewerSection,
} from '../../lib/viewerPrefs';

const PRESET_ORDER: readonly ViewerPreset[] = ['essential', 'personal', 'healer', 'staff'];
const ROLE_ORDER: Record<string, number> = { tank: 0, healer: 1, dps: 2 };

interface Props {
  pulls: Pull[];
  live: LiveStatus;
  /** try lembrado ao voltar da análise completa */
  initialPullId?: number | null;
  /** abre a análise completa do try (opcionalmente já na aba pedida) */
  onOpenPull: (id: number, tab?: PullTab) => void;
}

export function ViewerHome({ pulls: all, live, initialPullId, onOpenPull }: Props) {
  const t = useMessages(viewerHomeMsg);
  const prefs = useViewerPrefs();
  const [customOpen, setCustomOpen] = useState(false);
  const [whoOpen, setWhoOpen] = useState(false);
  const pulls = useMemo(() => {
    const raid = raidOnly(all);
    return (raid.length ? raid : all).slice().sort((a, b) => a.startMs - b.startMs);
  }, [all]);
  const last = pulls[pulls.length - 1];
  const [viewedId, setViewedId] = useState<number | null>(() => {
    if (initialPullId != null && pulls.some((p) => p.id === initialPullId)) return initialPullId;
    return last?.id ?? null;
  });
  const [following, setFollowing] = useState(() => viewedId == null || viewedId === last?.id);

  // chegou try novo: quem acompanha vai para ele; o try visto sumiu (outra noite): volta ao último
  useEffect(() => {
    if (!last) return;
    if (following || !pulls.some((p) => p.id === viewedId)) {
      setViewedId(last.id);
      setFollowing(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last?.id, pulls.length]);

  const viewed = pulls.find((p) => p.id === viewedId) ?? last;

  // replay do try visto, no card de baixo: cada ▶ manda um pedido (instante, quem, de qual try).
  // Só um clique num ▶ rola a página; try novo chegando (acompanhando) não mexe na rolagem.
  const [seek, setSeek] = useState<TrySeek | null>(null);
  const replayRef = useRef<HTMLElement>(null);
  const play = (t: number, guid?: string) => {
    if (!viewed) return;
    // o card rola até ele mesmo ao receber o pedido (ReplayCard)
    setSeek((s) => ({ t: Math.max(0, t - REPLAY_LEAD_MS), n: (s?.n ?? 0) + 1, guid, pullId: viewed.id }));
  };
  // o boss do try visto: a faixa de tries e o resumo são dele
  const bossPulls = useMemo(() => (viewed ? pulls.filter((p) => bossKey(p) === bossKey(viewed)) : []), [pulls, viewed]);
  const bosses = useMemo(() => {
    const m = new Map<string, Pull[]>();
    for (const p of pulls) m.set(bossKey(p), [...(m.get(bossKey(p)) ?? []), p]);
    return [...m.values()];
  }, [pulls]);

  function view(id: number) {
    setViewedId(id);
    setFollowing(id === last?.id);
  }
  const index = viewed ? bossPulls.findIndex((p) => p.id === viewed.id) : -1;
  const step = (d: -1 | 1) => {
    const p = bossPulls[index + d];
    if (p) view(p.id);
  };

  // ← → passam de try (fora de campos de texto)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target;
      if (el instanceof Element && el.closest('input, textarea, select, [contenteditable]')) return;
      if (e.key === 'ArrowLeft') step(-1);
      if (e.key === 'ArrowRight') step(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!viewed) return <p className="muted viewer-home-empty">{t.loading}</p>;
  const newer = !following && last && last.id !== viewed.id ? last : null;
  const roster = viewed.players
    .slice()
    .sort((a, b) => (ROLE_ORDER[a.role ?? 'dps'] ?? 2) - (ROLE_ORDER[b.role ?? 'dps'] ?? 2) || shortName(a.name).localeCompare(shortName(b.name)));
  const mePlayer = prefs.me ? viewed.players.find((p) => p.name === prefs.me) ?? null : null;
  const openSolo = (playerName: string) => {
    setMode('solo');
    setSoloCharacter(playerName);
    onOpenPull(viewed.id, 'me');
  };

  return (
    <div className="viewer-home">
      <header className="vh-head">
        {bosses.length > 1 ? (
          <div className="vh-bosses" role="group" aria-label={t.tries}>
            {bosses.map((bp) => {
              const p = bp[bp.length - 1];
              const on = bossKey(p) === bossKey(viewed);
              return (
                <button key={bossKey(p)} className={`vh-boss ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => view(p.id)} title={bossKey(p)}>
                  <BossIcon encounterId={p.encounterId} size={28} />
                  <span className="vh-boss-count tabular">{bp.length}</span>
                </button>
              );
            })}
          </div>
        ) : null}
        <h1 className="vh-title">
          <BossName encounterId={viewed.encounterId} name={viewed.encounterName} size={36} />
          <span className="muted vh-diff">{viewed.difficultyName}</span>
        </h1>
        <span className="topbar-spacer" />
        {following && live.active && (
          <span className="vh-following small" role="status">
            <Radio size={14} strokeWidth={1.75} aria-hidden /> {t.following}
          </span>
        )}
        {newer && (
          <button className="btn sm" onClick={() => view(newer.id)}>
            {t.newTry(newer.pullNumber)}
          </button>
        )}
        <nav className="vh-nav" aria-label={t.tries}>
          <button className="icon-btn" onClick={() => step(-1)} disabled={index <= 0} aria-label={t.prev} title={t.prev}>
            <ChevronLeft size={18} strokeWidth={1.75} aria-hidden />
          </button>
          <span className="tabular vh-nav-label">{t.tryOf(viewed.pullNumber, bossPulls[bossPulls.length - 1]?.pullNumber ?? viewed.pullNumber)}</span>
          <button className="icon-btn" onClick={() => step(1)} disabled={index >= bossPulls.length - 1} aria-label={t.next} title={t.next}>
            <ChevronRight size={18} strokeWidth={1.75} aria-hidden />
          </button>
        </nav>
      </header>

      <TryStrip pulls={bossPulls} viewedId={viewed.id} onView={view} />

      <div className="vh-toolbar">
        <div className="segmented sm" role="radiogroup" aria-label={t.viewAria}>
          {PRESET_ORDER.map((key) => {
            const active = prefs.preset === key;
            return (
              <button
                key={key}
                role="radio"
                aria-checked={active}
                className={active ? 'active' : ''}
                onClick={() => setViewerPreset(key)}
              >
                {t.presets[key]}
              </button>
            );
          })}
        </div>
        <Popover
          open={whoOpen}
          onClose={() => setWhoOpen(false)}
          label={t.whoAria}
          trigger={
            <button
              className={`btn sm ghost vh-who-btn ${prefs.me ? 'has-me' : ''}`}
              aria-expanded={whoOpen}
              onClick={() => setWhoOpen((o) => !o)}
              title={t.whoAria}
            >
              {prefs.me ? <User size={14} strokeWidth={1.75} aria-hidden /> : <Users size={14} strokeWidth={1.75} aria-hidden />}
              <span style={mePlayer ? { color: classColor(mePlayer.class), fontWeight: 600 } : undefined}>
                {prefs.me ? shortName(prefs.me) : t.allStaff}
              </span>
              <ChevronDown size={13} strokeWidth={1.75} aria-hidden />
            </button>
          }
        >
          <div className="vh-who-pop">
            <button
              className={`vh-who-item ${prefs.me == null ? 'active' : ''}`}
              onClick={() => {
                setViewerMe(null);
                setWhoOpen(false);
              }}
            >
              <Users size={14} strokeWidth={1.75} aria-hidden />
              <span>{t.allFullView}</span>
            </button>
            <div className="vh-who-sep" aria-hidden />
            <div className="vh-who-list">
              {roster.map((p) => {
                const active = prefs.me === p.name;
                return (
                  <button
                    key={p.guid}
                    className={`vh-who-item ${active ? 'active' : ''}`}
                    onClick={() => {
                      setViewerMe(p.name);
                      setWhoOpen(false);
                    }}
                  >
                    <span className="vh-who-name" style={{ color: classColor(p.class) }}>
                      {shortName(p.name)}
                    </span>
                    {p.role && <span className="muted small">{ROLE_LABEL[p.role] ?? p.role}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        </Popover>
        <Popover
          open={customOpen}
          onClose={() => setCustomOpen(false)}
          label={t.customize}
          trigger={
            <button
              className={`btn sm ghost vh-custom-btn ${prefs.preset === 'custom' ? 'active' : ''}`}
              aria-expanded={customOpen}
              onClick={() => setCustomOpen((o) => !o)}
            >
              <SlidersHorizontal size={14} strokeWidth={1.75} aria-hidden />
              {t.customize}
            </button>
          }
        >
          <div className="vh-custom-pop">
            <p className="vh-custom-title small muted">{t.customizeTitle}</p>
            <div className="vh-custom-list">
              {VIEWER_SECTIONS.map((sec) => (
                <label key={sec} className="vh-custom-row">
                  <input type="checkbox" checked={prefs.sections[sec]} onChange={() => toggleViewerSection(sec)} />
                  <span>{t.sections[sec]}</span>
                </label>
              ))}
            </div>
            <div className="vh-custom-foot">
              <button className="btn sm ghost" onClick={() => resetViewerPrefs()}>
                {t.resetPrefs}
              </button>
            </div>
          </div>
        </Popover>
      </div>

      <div className={`vh-grid ${prefs.sections.night ? '' : 'single'}`}>
        <TryReport
          pull={viewed}
          bossPulls={bossPulls}
          sections={prefs.sections}
          meName={prefs.me}
          onPickMe={() => setWhoOpen(true)}
          onClearMe={() => setViewerMe(null)}
          onOpenSolo={openSolo}
          onOpen={(tab) => onOpenPull(viewed.id, tab)}
          onPlay={canLoadFull(viewed) && prefs.sections.replay ? play : undefined}
        />
        {prefs.sections.night && <BossNight pulls={bossPulls} onView={view} />}
      </div>
      {canLoadFull(viewed) && prefs.sections.replay && <ReplayCard key={viewed.id} pull={viewed} seek={seek?.pullId === viewed.id ? seek : null} cardRef={replayRef} />}
    </div>
  );
}


/**
 * O replay completo do try visto, num card embaixo. Só carrega (relê o pull no PC de quem
 * compartilha, ~1,5 MB pelo túnel) quando o card aparece na tela ou alguém aperta um ▶.
 */
/** Pedido de um ▶ do início: o do replay e o try em que foi feito. */
type TrySeek = ReplaySeek & { pullId: number };

function ReplayCard({ pull, seek, cardRef }: { pull: Pull; seek: ReplaySeek | null; cardRef: React.RefObject<HTMLElement | null> }) {
  const t = useMessages(viewerHomeMsg);
  const [active, setActive] = useState(false);
  // o pedido que já existia quando o card apareceu não é um clique novo: não rola nem toca de novo
  const seenAtMount = useRef(seek?.n ?? 0);
  // cada ▶ (pedido novo): carrega o replay e traz o card ao topo. Depois de o React atualizar o card,
  // sem requestAnimationFrame (não roda em aba sem quadros) e sem animação (com o replay tocando, a
  // rolagem suave é cancelada). O card guarda a altura do replay desde o começo, então a rolagem chega
  // nele mesmo antes de o replay terminar de carregar.
  useEffect(() => {
    if (!seek || seek.n <= seenAtMount.current) return;
    setActive(true);
    cardRef.current?.scrollIntoView({ block: 'start' });
  }, [seek?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = cardRef.current;
    if (!el || active) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setActive(true), { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [cardRef, active]);
  return (
    <section className="panel vh-replay" ref={cardRef} aria-label={t.replay}>
      <h3 className="vh-h">{t.replay}</h3>
      {active ? <FightReplay pull={pull} startAt={seek?.t ?? 0} seekTo={seek} /> : <p className="muted small">{t.replayHint}</p>}
    </section>
  );
}

/** Altura (em %) de cada faixa da linha do tempo das mortes. */
const LANE_TOP = [50, 22, 78];

type StripFilter = 'all' | 'best' | 'kills';

/** Uma barra por try do boss: altura = quanto avançou na luta. Clicar abre o try. */
function TryStrip({ pulls, viewedId, onView }: { pulls: Pull[]; viewedId: number; onView: (id: number) => void }) {
  const t = useMessages(viewerHomeMsg);
  const [filter, setFilter] = useState<StripFilter>('all');
  const phases = phaseCountOf(pulls);
  const hasKills = pulls.some((p) => p.success);
  const effectiveFilter: StripFilter = filter === 'kills' && !hasKills ? 'all' : filter;
  // o try visto fica à vista (no celular a faixa rola): só de lado, dentro da faixa. scrollIntoView
  // também rolaria a página, e try novo chegando não pode tirar o leitor de onde ele está
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = ref.current;
    const bar = strip?.querySelector<HTMLElement>('.vh-bar.on');
    if (!strip || !bar) return;
    // a faixa é o offsetParent das barras (position: relative): offsetLeft já é dentro dela
    const left = bar.offsetLeft;
    if (left < strip.scrollLeft) strip.scrollLeft = left - 8;
    else if (left + bar.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = left + bar.offsetWidth - strip.clientWidth + 8;
  }, [viewedId, pulls.length, effectiveFilter]);
  // altura relativa ao melhor try da noite: sem passar da P1, a luta toda deixaria as barras rentes
  const progresses = useMemo(() => pulls.map((p) => pullProgress(p, phases)), [pulls, phases]);
  const best = Math.max(0.0001, ...progresses);
  const bestId = useMemo(() => {
    let bestIdx = 0;
    for (let i = 1; i < progresses.length; i++) if (progresses[i] > progresses[bestIdx]) bestIdx = i;
    return pulls[bestIdx]?.id ?? null;
  }, [pulls, progresses]);
  const visible = useMemo(() => {
    if (effectiveFilter === 'kills') return pulls.filter((p) => p.success);
    if (effectiveFilter === 'best') {
      const topIds = new Set(
        pulls
          .map((p, i) => ({ id: p.id, prog: progresses[i] }))
          .sort((a, b) => b.prog - a.prog)
          .slice(0, 5)
          .map((x) => x.id),
      );
      return pulls.filter((p) => topIds.has(p.id) || p.id === viewedId);
    }
    return pulls;
  }, [pulls, progresses, effectiveFilter, viewedId]);

  return (
    <div className="vh-strip-wrap">
      {pulls.length > 5 && (
        <div className="vh-strip-bar">
          <div className="segmented sm vh-filters" role="radiogroup" aria-label={t.filterAria}>
            <button role="radio" aria-checked={effectiveFilter === 'all'} className={effectiveFilter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>
              {t.filterAll}
            </button>
            <button role="radio" aria-checked={effectiveFilter === 'best'} className={effectiveFilter === 'best' ? 'active' : ''} onClick={() => setFilter('best')}>
              {t.filterBest}
            </button>
            {hasKills && (
              <button role="radio" aria-checked={effectiveFilter === 'kills'} className={effectiveFilter === 'kills' ? 'active' : ''} onClick={() => setFilter('kills')}>
                {t.filterKills}
              </button>
            )}
          </div>
        </div>
      )}
      <div className="vh-strip" role="group" aria-label={t.stripAria} ref={ref}>
        {visible.map((p) => {
          const progress = Math.max(0.04, pullProgress(p, phases) / best);
          const result = p.success ? t.kill : progressLabel(p);
          const on = p.id === viewedId;
          const isBest = p.id === bestId && pulls.length > 1;
          return (
            <button
              key={p.id}
              className={`vh-bar ${on ? 'on' : ''} ${p.success ? 'kill' : ''}`}
              aria-current={on ? 'true' : undefined}
              aria-label={t.tryAria(p.pullNumber, result)}
              title={isBest ? `${t.tryAria(p.pullNumber, result)} · ${t.bestTryBadge}` : t.tryAria(p.pullNumber, result)}
              onClick={() => onView(p.id)}
            >
              {isBest && <Star size={10} strokeWidth={2} className="vh-best-star" aria-hidden />}
              <span className="vh-bar-fill" style={{ height: `${progress * 100}%` }} />
              <span className="vh-bar-n tabular">{p.pullNumber}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** O try da vez: resultado e barra de progresso, gatilho, mortes no tempo e os erros. */
function TryReport({
  pull,
  bossPulls,
  sections,
  meName,
  onPickMe,
  onClearMe,
  onOpenSolo,
  onOpen,
  onPlay,
}: {
  pull: Pull;
  bossPulls: Pull[];
  sections: Record<ViewerSection, boolean>;
  meName: string | null;
  onPickMe: () => void;
  onClearMe: () => void;
  onOpenSolo: (playerName: string) => void;
  onOpen: (tab?: PullTab) => void;
  onPlay?: (t: number, guid?: string) => void;
}) {
  const t = useMessages(viewerHomeMsg);
  const verdict = useMemo(() => analyzePull(pull), [pull]);
  const phases = phaseCountOf(bossPulls);
  const phase = reachedPhase(pull);
  const hp = lowestBossHp(pull);
  const isBestTry = useMemo(() => {
    if (bossPulls.length <= 1) return false;
    let bestId = bossPulls[0].id;
    let bestProg = pullProgress(bossPulls[0], phases);
    for (let i = 1; i < bossPulls.length; i++) {
      const prog = pullProgress(bossPulls[i], phases);
      if (prog > bestProg) {
        bestProg = prog;
        bestId = bossPulls[i].id;
      }
    }
    return bestId === pull.id;
  }, [bossPulls, phases, pull.id]);
  const call = wipeCallText(pull);
  const callTrigger = call ? pull.wipeCall?.trigger : undefined;
  const trigger = callTrigger?.spellId != null
    ? { spellId: callTrigger.spellId, name: callTrigger.spell ?? callTrigger.name ?? '', t: callTrigger.t }
    : pull.trigger
      ? { spellId: mechanicSpellId(pull, pull.trigger.key), name: pull.trigger.name, t: pull.trigger.t }
      : null;
  const first = verdict.decisiveDeaths[0] ?? null;
  const deaths = pull.deaths.filter((d) => !d.ignored);
  const decisive = new Set(verdict.decisiveDeaths.map((d) => `${d.guid}:${d.t}`));
  const span = Math.max(1, pull.durationMs);
  // mortes coladas no tempo não se cobrem: cada uma vai para a primeira faixa livre (até 3)
  const lanes = useMemo(() => {
    const lastAt = [-Infinity, -Infinity, -Infinity];
    return deaths.map((d) => {
      const x = (d.t / span) * 100;
      let lane = lastAt.findIndex((l) => x - l >= 2.2);
      if (lane < 0) lane = lastAt.indexOf(Math.min(...lastAt));
      lastAt[lane] = x;
      return lane;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pull]);

  // erros que pesaram, um por habilidade: quantos jogadores e quantas vezes
  const mistakes = useMemo(() => {
    const seen = new Set<number>();
    const out: { spellId: number; name: string; people: number; times: number; at: number | null }[] = [];
    for (const f of verdict.findings) {
      if (f.spellId == null || seen.has(f.spellId) || (f.severity !== 'wipe' && f.severity !== 'major')) continue;
      seen.add(f.spellId);
      const m = pull.mechanics.find((x) => x.spellId === f.spellId && x.failures > 0);
      const blamed = m ? m.players.filter((x) => !x.credit) : [];
      const byDeath = verdict.decisiveDeaths.filter((d) => d.killingBlow?.spellId === f.spellId);
      const people = blamed.length || new Set(byDeath.map((d) => d.guid)).size;
      const times = m ? m.failures : byDeath.length;
      out.push({ spellId: f.spellId, name: m?.name ?? byDeath[0]?.killingBlow?.spellName ?? '', people, times, at: findingMoment(f, pull, verdict.decisiveDeaths) });
    }
    return out.slice(0, 5);
  }, [pull, verdict]);
  const maxTimes = Math.max(1, ...mistakes.map((m) => m.times));

  return (
    <section className="panel vh-try" aria-label={t.tryOf(pull.pullNumber, pull.pullNumber)}>
      <div className="vh-result">
        <span className={`vh-pct ${pull.success ? 'kill' : ''}`}>{pull.success ? t.kill : phase ? `${phase.short} ${hp != null ? `${hp.toFixed(1)}%` : ''}` : `${(hp ?? 100).toFixed(1)}%`}</span>
        <span className="muted tabular vh-dur">{mmss(pull.durationMs)}</span>
        {isBestTry && (
          <span className="vh-best-pill small">
            <Star size={12} strokeWidth={2} aria-hidden /> {t.bestTryBadge}
          </span>
        )}
        {pull.cutoffT != null && !pull.success && <span className="vh-meta-pill small muted tabular">{t.cutoffNote(mmss(pull.cutoffT))}</span>}
      </div>
      <div className="vh-progress" aria-hidden>
        <span className={`vh-progress-fill ${pull.success ? 'kill' : ''}`} style={{ width: `${pullProgress(pull, phases) * 100}%` }} />
        {phases > 1 && Array.from({ length: phases - 1 }, (_, i) => <span key={i} className="vh-progress-tick" style={{ left: `${((i + 1) / phases) * 100}%` }} />)}
      </div>

      {sections.me && (
        <MyTryCard pull={pull} meName={meName} onPick={onPickMe} onClear={onClearMe} onOpenSolo={onOpenSolo} onPlay={onPlay} />
      )}

      {sections.why && !pull.success && (trigger || first) && (
        <div className="vh-why">
          {trigger && (
            <div className="vh-why-item">
              <span className="muted small">{t.trigger}</span>
              <span className="vh-why-main">
                <SpellName spellId={trigger.spellId} name={trigger.name} size={28} />
                <span className="muted small tabular">{t.at(mmss(trigger.t))}</span>
                {onPlay && <PlayAt onPlay={() => onPlay(trigger.t)} />}
              </span>
            </div>
          )}
          {first && (
            <div className="vh-why-item">
              <span className="muted small">{t.firstDeath}</span>
              <span className="vh-why-main">
                <PlayerName name={first.name} guid={first.guid} cls={first.class} />
                {first.killingBlow && <SpellIcon spellId={first.killingBlow.spellId} size={20} title={first.killingBlow.spellName} />}
                <span className="muted small tabular">{mmss(first.t)}</span>
                {onPlay && <PlayAt onPlay={() => onPlay(first.t, first.guid)} />}
              </span>
            </div>
          )}
        </div>
      )}

      {sections.deaths && deaths.length > 0 && (
        <div className="vh-deaths">
          <div className="vh-section-head">
            <span className="muted small">{t.deaths(deaths.length)}</span>
            <button className="vh-link small" onClick={() => onOpen('deaths')}>
              {t.seeDeaths} →
            </button>
          </div>
          <div className="vh-timeline" role="list" aria-label={t.deathsAria}>
            {pull.cutoffT != null && <span className="vh-cut" style={{ left: `${(pull.cutoffT / span) * 100}%` }} title={t.wipeCall} />}
            {deaths.map((d, i) => {
              const big = decisive.has(`${d.guid}:${d.t}`);
              const lane = lanes[i];
              const label = `${shortName(d.name)} · ${d.killingBlow?.spellName ?? ''} · ${mmss(d.t)}`;
              return (
                <span key={`${d.guid}:${d.t}`} role="listitem" className="vh-death-slot" style={{ left: `${(d.t / span) * 100}%`, top: `${LANE_TOP[lane]}%` }}>
                  {/* clicar na morte leva o replay de baixo até ela, com o player selecionado */}
                  <button className={`vh-death ${big ? 'big' : ''}`} style={{ background: classColor(d.class) }} title={label} aria-label={label} disabled={!onPlay} onClick={() => onPlay?.(d.t, d.guid)} />
                </span>
              );
            })}
          </div>
          <div className="vh-axis muted small tabular" aria-hidden>
            <span>0:00</span>
            <span className="vh-legend">
              <span className="vh-legend-item">
                <span className="vh-legend-dot big" /> {t.legendDecisive}
              </span>
              {deaths.length > verdict.decisiveDeaths.length && (
                <span className="vh-legend-item">
                  <span className="vh-legend-dot" /> {t.legendAfter}
                </span>
              )}
              {pull.cutoffT != null && (
                <span className="vh-legend-item">
                  <span className="vh-legend-cut" /> {t.legendCut}
                </span>
              )}
            </span>
            <span>{mmss(pull.durationMs)}</span>
          </div>
        </div>
      )}

      {sections.mistakes && !pull.success && (
        <div className="vh-mistakes">
          <div className="vh-section-head">
            <span className="muted small">{t.mistakes}</span>
            {mistakes.length > 0 && (
              <button className="vh-link small" onClick={() => onOpen('mechanics')}>
                {t.seeMechanics} →
              </button>
            )}
          </div>
          {mistakes.length === 0 ? (
            <span className="muted small">{t.noMistakes}</span>
          ) : (
            <ul>
              {mistakes.map((m) => (
                // a linha inteira leva ao replay (o ▶ no fim fica para o teclado)
                <li key={m.spellId} className={`vh-row with-play ${onPlay && m.at != null ? 'clickable' : ''}`} onClick={onPlay && m.at != null ? () => onPlay(m.at!) : undefined}>
                  <SpellName spellId={m.spellId} name={m.name} size={22} />
                  <span className="vh-row-bar" aria-hidden>
                    <span style={{ width: `${(m.times / maxTimes) * 100}%` }} />
                  </span>
                  <span className="tabular vh-row-n" title={t.people(m.people)}>
                    {m.times}× <span className="muted small vh-people">· {t.people(m.people)}</span>
                  </span>
                  {onPlay && m.at != null ? <PlayAt onPlay={() => onPlay(m.at!)} stop /> : <span />}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {sections.metrics && <TryMetrics pulls={bossPulls} pull={pull} />}

      <div className="vh-actions">
        <button className="btn sm" onClick={() => onOpen()}>
          {t.open} <ExternalLink size={14} strokeWidth={1.5} aria-hidden />
        </button>
      </div>
    </section>
  );
}

/** O boss na noite: melhor try, kills e wipes, tempo em combate, o que mais derrubou e quem mais morreu cedo. */
function BossNight({ pulls, onView }: { pulls: Pull[]; onView: (id: number) => void }) {
  const t = useMessages(viewerHomeMsg);
  const s = useMemo(() => summarizeNight(pulls), [pulls]);
  const causes = s.causes.filter((c) => c.triggers > 0).slice(0, 5);
  const maxCause = Math.max(1, ...causes.map((c) => c.triggers));
  const firsts = s.players
    .filter((p) => p.decisiveDeaths > 0)
    .sort((a, b) => b.decisiveDeaths - a.decisiveDeaths)
    .slice(0, 5);
  const maxFirst = Math.max(1, ...firsts.map((p) => p.decisiveDeaths));

  return (
    <aside className="panel vh-night" aria-label={t.night}>
      <div className="vh-stats">
        {s.best && (
          <button className="vh-stat vh-best" onClick={() => onView(s.best!.pull.id)} title={t.tryAria(s.best.pull.pullNumber, s.best.label)}>
            <span className="muted small">{t.best}</span>
            <strong className="tabular">{s.best.label}</strong>
            <span className="muted small tabular">#{s.best.pull.pullNumber}</span>
          </button>
        )}
        <div className="vh-stat">
          <span className="muted small">{t.tries}</span>
          <strong className="tabular">{s.pulls.length}</strong>
          <span className="muted small">{s.kills > 0 ? t.kills(s.kills) : t.wipes(s.wipes)}</span>
        </div>
        <div className="vh-stat">
          <span className="muted small">{t.combat}</span>
          <strong className="tabular">{longDuration(s.combatMs)}</strong>
        </div>
      </div>

      {causes.length > 0 && (
        <div className="vh-block">
          <h3 className="vh-h">{t.causes}</h3>
          <ul>
            {causes.map((c) => (
              <li key={c.key} className="vh-row">
                <SpellName spellId={mechanicSpellId(pulls, c.key)} name={c.name} size={22} />
                <span className="vh-row-bar wipe" aria-hidden>
                  <span style={{ width: `${(c.triggers / maxCause) * 100}%` }} />
                </span>
                <span className="tabular vh-row-n">{t.causeCount(c.triggers)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {firsts.length > 0 && (
        <div className="vh-block">
          <h3 className="vh-h">{t.firstToDie}</h3>
          <ul>
            {firsts.map((p) => (
              <li key={p.guid} className="vh-row">
                <PlayerName name={p.name} guid={p.guid} cls={p.class} />
                <span className="vh-row-bar" aria-hidden>
                  <span style={{ width: `${(p.decisiveDeaths / maxFirst) * 100}%`, background: classColor(p.class) }} />
                </span>
                <span className="tabular vh-row-n">{p.decisiveDeaths}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </aside>
  );
}
