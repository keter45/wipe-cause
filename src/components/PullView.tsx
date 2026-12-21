import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ChevronDown, ExternalLink, NotebookPen, Play, Sparkles, Star, Video, X } from 'lucide-react';
import { useNote } from '../lib/notes';
import { addMark, useMarks } from '../lib/marks';
import { PullMarks } from './PullMarks';
import { useWclParses } from '../lib/useWclParses';
import { BossName, Colored, useMentionsSpell } from './Names';
import { Popover } from './Popover';
import { PullProgress } from './ui/PullProgress';
import { useViewerPrefs } from '../lib/viewerPrefs';
import type { Pull } from '../types';
import { classColor, clockOf, mmss, pct, shortName } from '../lib/format';
import { analyzePull, lowestBossHpAtEnd } from '../lib/verdict';
import { bossHeader } from '../lib/bossHeader';
import { reachedPhase } from '../lib/phases';
import { isPtr } from '../lib/raids';
import { tierScopeMsg } from '../lib/tierScope';
import { TierStatusBadge } from './TierPicker';
import { DeathList } from './DeathList';
import { Hint } from './ui/Hint';
import { Clamp } from './ui/Clamp';
import { decodeReplay, REPLAY_LEAD_MS } from '../lib/replay';
import { usePotentials } from '../lib/botRaid';
import { PlayersTable } from './PlayersTable';
import { EnemySpellsTable } from './EnemySpellsTable';
import { MechanicsView } from './MechanicsView';
import { InterruptsView } from './InterruptsView';
import { HealNotePanel } from './HealNotePanel';
import { openExternal, readOnly, type WcrVideo } from '../lib/api';
import { LEAD_MS, SeekContext, useSeek } from '../lib/wcr';
import { bossUrl, wclPullLabel } from '../lib/wcl';
import { PlayAt, VideoPanel } from './VideoPanel';
import { ShareMenu } from './share/ShareMenu';
import { ClipPullContext } from './ClipButton';
import { pullPosts } from '../lib/sharePosts';
import { AskView } from './AskView';
import { ErrorBoundary } from './ErrorBoundary';
import { PerformanceView } from './perf/PerformanceView';
import type { PerfTab } from './perf/PerfTabs';
import { SpellIcon } from './SpellIcon';
import { mechanicSpellId, mechanicSpellMap } from '../lib/spells';
import { pullPayload } from '../lib/discord';
import { MechanicQuickMenu } from './MechanicLevel';
import { RulesGuide } from './RulesGuide';
import { dismissGuide, hasBossRules, showRulesGuide } from '../lib/rulesGuide';
import { useMechanicViewVersion } from '../lib/mechanicView';
import { isDungeon } from '../lib/content';
import { scorePull } from '../lib/score';
import { meIn, useMode, useSoloCharacter, type AppMode } from '../lib/mode';
import { SoloPullView } from './SoloPullView';
import { FightReplay } from './FightReplay';
import { canLoadFull } from '../lib/fullReplay';
import { messagesOf, useMessages } from '../i18n';
import { pullMsg } from './PullView.i18n';
import { wipeCallText } from '../lib/wipeCall';

export type PullTab = 'me' | 'mechanics' | 'deaths' | 'interrupts' | 'healcds' | 'players' | 'perf' | 'spells' | 'replay' | 'ask';
type Tab = PullTab;

/** Abas técnicas secundárias que ficam recolhidas em "Mais ▾" (no modo visitante com perfil Healer, CDs de cura fica visível). */
export function secondaryTabKeys(opts: { solo: boolean; readOnly: boolean; viewerPreset: string }): Set<PullTab> {
  if (opts.solo) return new Set<PullTab>(['interrupts', 'players', 'spells']);
  const s = new Set<PullTab>(['interrupts', 'spells']);
  if (!opts.readOnly || opts.viewerPreset !== 'healer') s.add('healcds');
  return s;
}

/** Aba aberta por último em cada modo: continua nela ao trocar de pull ou voltar das Configurações. */
const lastTab: Record<AppMode, Tab> = { guild: 'deaths', solo: 'me' };



interface Props {
  pull: Pull;
  /** código do report da noite no Warcraft Logs */
  wclCode?: string;
  /** vídeo do Warcraft Recorder casado com o pull */
  /** POVs do pull (Warcraft Recorder: este PC e a nuvem da guilda) */
  povs?: WcrVideo[];
  /** pulls do mesmo boss na noite (contexto da IA) */
  nightPulls?: Pull[];
  /** regras do boss ajustadas: reanalisar o log aberto */
  onRulesChanged?: () => void;
  /** o relatório está ao vivo (versão nova da note começa no pull seguinte) */
  live?: boolean;
  /** aba inicial pedida por um atalho contextual do resumo */
  initialTab?: { tab: PullTab; n: number } | null;
  /** modo visitante: voltar ao resumo do início exatamente no try atual */
  onBackToHome?: () => void;
}

/** guid -> classe (cores dos mini mapas). */
const classesOf = (p: Pull) => new Map(p.players.map((x) => [x.guid, x.class] as const));

/** Erro no pull (dados inesperados de um log) fica no pull: a lista e o resto do app seguem. */
export function PullView(props: Props) {
  return (
    <ErrorBoundary label={messagesOf(pullMsg).errorScope} resetKey={props.pull.id}>
      <PullViewInner {...props} />
    </ErrorBoundary>
  );
}

function PullViewInner({ pull, wclCode, povs, nightPulls, onRulesChanged, live = false, initialTab, onBackToHome }: Props) {
  const t = useMessages(pullMsg);
  const mentions = useMentionsSpell();
  const tierText = useMessages(tierScopeMsg);
  useMarks(pull);
  const replayData = useMemo(() => decodeReplay(pull), [pull]);
  const mode = useMode();
  const chosen = useSoloCharacter();
  const viewerPrefs = useViewerPrefs();
  const solo = mode === 'solo';
  const [moreOpen, setMoreOpen] = useState(false);
  const [tabState, setTabState] = useState<Tab>(initialTab?.tab ?? lastTab[mode]);
  // trocou de modo: volta para a última aba daquele modo ("Você" não existe no modo guilda)
  useEffect(() => setTabState(lastTab[mode]), [mode]);
  useEffect(() => {
    if (!initialTab) return;
    lastTab[mode] = initialTab.tab;
    setTabState(initialTab.tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab?.n]);
  const tab: Tab = !solo && tabState === 'me' ? 'deaths' : tabState;
  // ▶ da note de CDs de cura: a aba Replay abre nesse instante; abrir o Replay pela aba começa do zero
  const [replayAt, setReplayAt] = useState(0);
  // "Ver todas" no ⋯ de um achado: a aba Mecânicas com a tela Mecânicas do boss aberta (só daquela vez)
  const [mechanicsScreen, setMechanicsScreen] = useState({ n: 0, open: false });
  const setTab = (t: Tab) => {
    lastTab[mode] = t;
    setTabState(t);
    setReplayAt(0);
    setMechanicsScreen((m) => (m.open ? { ...m, open: false } : m));
  };
  // o placar da página Você abre o Desempenho numa aba
  const [perfTab, setPerfTab] = useState<{ tab: PerfTab; n: number }>({ tab: 'lost', n: 0 });
  // guia da primeira regra: a aba Habilidades do boss com os passos (fica ligado depois de salvar)
  const [rulesGuide, setRulesGuide] = useState(false);
  const [, setGuideHidden] = useState(0);
  useMechanicViewVersion();
  const startRulesGuide = () => {
    setTab('spells');
    setRulesGuide(true);
  };
  const guideCard = !solo && !readOnly && showRulesGuide(pull) && (
    <RulesGuide
      pull={pull}
      onStart={startRulesGuide}
      onDismiss={() => {
        dismissGuide(pull.encounterId);
        setGuideHidden((n) => n + 1);
      }}
    />
  );
  const seeAllMechanics = () => {
    setTab('mechanics');
    setMechanicsScreen((m) => ({ n: m.n + 1, open: true }));
  };
  const replayFrom = canLoadFull(pull)
    ? (t: number) => {
        setTab('replay');
        setReplayAt(t);
      }
    : undefined;
  const [showVerdict, setShowVerdict] = useState(false);
  const [videoOpen, setVideoOpen] = useState(false);
  // POV escolhido (o primeiro é o deste PC, se houver)
  const [povIndex, setPovIndex] = useState(0);
  const video = povs?.[Math.min(povIndex, povs.length - 1)];
  const [showMinor, setShowMinor] = useState(false);
  const [seekReq, setSeekReq] = useState<{ t: number; n: number } | null>(null);
  const seek = video
    ? (t: number) => {
        setSeekReq((prev) => ({ t, n: (prev?.n ?? 0) + 1 }));
        setVideoOpen(true);
      }
    : null;
  // outro pull: fecha o vídeo e recolhe os avisos
  useEffect(() => {
    setVideoOpen(false);
    setPovIndex(0);
    setSeekReq(null);
    setShowMinor(false);
  }, [pull.id]);
  const mechFailures = pull.mechanics.filter((m) => m.failures > 0).length;
  const verdict = analyzePull(pull);
  // pull do PTR: as regras do boss são de rascunho (docs/designs/raid-tiers.md)
  const ptr = isPtr(pull.encounterId, pull.startMs);
  const head = bossHeader(pull);
  // número grande: num boss de várias fases, o progresso da fase (como na lista de pulls e no Warcraft
  // Logs, a vida somada dos bosses dela) e todos os bosses embaixo; sem fases, a vida do principal
  const progress = lowestBossHpAtEnd(pull);
  const phase = pull.success ? null : reachedPhase({ ...pull, cutoffT: null });
  const big =
    phase && progress != null
      ? { label: phase.short, title: phase.name, hp: progress as number | null, isProgress: true }
      : head.main && { label: head.main.name, title: head.main.name, hp: head.main.hp, isProgress: false };
  const small = phase && progress != null ? [...(head.main ? [head.main] : []), ...head.others] : head.others;
  const call = wipeCallText(pull);
  // com call de wipe, o gatilho do título é o que levou a ela
  const callTrigger = call ? pull.wipeCall?.trigger : undefined;
  const decisive = new Set(verdict.decisiveDeaths.map((d) => `${d.guid}:${d.t}`));
  // no resumo da try, só o que causou o wipe; o resto (erros graves e avisos) fica recolhido
  const main = verdict.findings.filter((f) => f.severity === 'wipe');
  const minor = verdict.findings.filter((f) => f.severity !== 'wipe');
  const deathCount = pull.deaths.filter((d) => !d.ignored).length;
  // abas por assunto: o que deu errado · quem jogou como · a luta · IA
  const tabGroups: { label: string; tabs: { key: Tab; label: string; count?: number }[] }[] = solo
    ? [
        {
          label: t.groups.you,
          tabs: [
            { key: 'me', label: t.tabs.me },
            { key: 'perf', label: t.tabs.perfSolo },
          ],
        },
        {
          label: t.groups.raid,
          tabs: [
            { key: 'deaths', label: t.tabs.deaths, count: deathCount },
            { key: 'mechanics', label: t.tabs.mechanics, count: hasBossRules(pull) ? mechFailures : undefined },
            { key: 'interrupts', label: t.tabs.interrupts },
            { key: 'players', label: t.tabs.players, count: pull.players.length },
          ],
        },
        { label: t.groups.fight, tabs: [{ key: 'replay', label: t.tabs.replay }, { key: 'spells', label: t.tabs.spells }] },
      ]
    : [
    {
      label: t.groups.happened,
      tabs: [
        { key: 'deaths', label: t.tabs.deaths, count: deathCount },
        { key: 'mechanics', label: t.tabs.mechanics, count: hasBossRules(pull) ? mechFailures : undefined },
        { key: 'interrupts', label: t.tabs.interrupts },
        { key: 'healcds', label: t.tabs.healCds },
      ],
    },
    {
      label: t.groups.who,
      tabs: [
        { key: 'players', label: t.tabs.players, count: pull.players.length },
        { key: 'perf', label: t.tabs.perf },
      ],
    },
    { label: t.groups.fight, tabs: [{ key: 'replay', label: t.tabs.replay }, { key: 'spells', label: t.tabs.spells }] },
      ];

  // abas técnicas secundárias ficam recolhidas em "Mais ▾" (no modo visitante com perfil Healer, CDs de cura fica visível)
  const secondaryKeys = useMemo(
    () => secondaryTabKeys({ solo, readOnly, viewerPreset: viewerPrefs.preset }),
    [solo, viewerPrefs.preset],
  );
  const primaryGroups = useMemo(
    () => tabGroups.map((g) => ({ ...g, tabs: g.tabs.filter((x) => !secondaryKeys.has(x.key)) })).filter((g) => g.tabs.length > 0),
    [tabGroups, secondaryKeys],
  );
  const secondaryTabs = useMemo(
    () => tabGroups.flatMap((g) => g.tabs).filter((x) => secondaryKeys.has(x.key)),
    [tabGroups, secondaryKeys],
  );
  const activeSecondary = secondaryTabs.find((x) => x.key === tab) ?? null;

  const clipCtx = useMemo(() => ({ pull, title: `Pull ${pull.pullNumber} · ${pull.encounterName}` }), [pull]);

  return (
    <ClipPullContext.Provider value={clipCtx}>
    <SeekContext.Provider value={seek}>
    <div className="pull-view">
      {onBackToHome && (
        <div className="pull-back">
          <button className="btn ghost sm" onClick={onBackToHome}>
            <ArrowLeft size={14} strokeWidth={1.75} aria-hidden /> {t.backToHome(pull.pullNumber)}
          </button>
        </div>
      )}
      <div className="pull-header">
        <div className="pull-heading">
          <h2>
            <BossName encounterId={pull.encounterId} name={pull.encounterName} size={30} />
          </h2>
          <div className="pull-facts muted">
            {pull.difficultyName} · pull {pull.pullNumber} · {clockOf(pull)} · {t.fightLength(mmss(pull.durationMs))}
            {pull.incomplete && <span className="warn">{t.incomplete}</span>}
            {call ? (
              <span title={call.detail} className={call.possible ? '' : 'wipe-call'}>
                {' · '}
                {call.short}
                {!pull.success && t.bossAtEnd(pct(lowestBossHpAtEnd(pull)))}
              </span>
            ) : (
              pull.cutoffT != null && (
                <span title={t.cutoffTitle}>
                  {t.analyzedUntil(mmss(pull.cutoffT))}
                  {!pull.success && t.bossAtEnd(pct(lowestBossHpAtEnd(pull)))}
                </span>
              )
            )}
          </div>
        </div>
        <div className="pull-outcome">
          <div className={`pull-outcome-big ${pull.success ? 'kill' : 'wipe'}`}>{pull.success ? 'Kill' : 'Wipe'}</div>
          <div className="muted small">
            {t.deathsN(deathCount)}
            {/* "boss em X%" só quando o número grande embaixo não é ele */}
            {!pull.success && progress != null && !big?.isProgress && (big?.hp == null || Math.abs(progress - big.hp) >= 0.05) && <> · {t.bossAt(pct(progress))}</>}
          </div>
          {big && (
            <div className="boss-main" role="img" aria-label={t.bossHpAria(big.title, pct(big.hp))}>
              <span className={big.isProgress ? 'boss-main-name phase' : 'boss-main-name'} title={big.title}>
                {big.label}
              </span>
              <b className="boss-main-pct tabular">{pct(big.hp)}</b>
              <PullProgress pull={pull} among={nightPulls} />
            </div>
          )}
          {small.length > 0 && (
            <div className="boss-others small muted">
              {small.map((b, i) => (
                <span key={b.name}>
                  {i > 0 && ' · '}
                  {b.name} <b className="tabular">{pct(b.hp)}</b>
                </span>
              ))}
            </div>
          )}
          {head.adds.length > 0 && (
            <div className="boss-adds muted" title={t.addsTitle}>
              {head.adds.map((a, i) => (
                <span key={a.name}>
                  {i > 0 && ' · '}
                  {a.name}
                  {a.count > 1 && ` ×${a.count}`} <span className="tabular">{pct(a.hp)}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="pull-toolbar">
        {/* anotações e marcas ficam no navegador de quem usa: fora do link de visualização */}
        {!readOnly && <PullNote pull={pull} />}
        {!readOnly && <PullMarks pull={pull} />}
        <span className="pull-actions">
          {video && (
            <button className="btn sm" onClick={() => (videoOpen ? setVideoOpen(false) : seek?.(0))}>
              {videoOpen ? <X size={14} strokeWidth={1.5} aria-hidden /> : <Play size={14} strokeWidth={1.5} aria-hidden />}
              {videoOpen ? t.closeVideo : povs && povs.length > 1 ? t.videoPovs(povs.length) : t.video(video.player ?? 'POV')}
            </button>
          )}
          {wclCode && (
            <button
              className="btn sm"
              onClick={() => openExternal(bossUrl(wclCode, pull))}
              title={t.wclTitle(wclPullLabel(pull))}
            >
              Warcraft Logs <span className="muted">{wclPullLabel(pull)}</span>
              <ExternalLink size={14} strokeWidth={1.5} aria-hidden />
            </button>
          )}
          {(video || wclCode) && <span className="toolbar-divider" aria-hidden />}
          <ShareMenu discord={() => pullPayload(pull, wclCode)} posts={(detail) => pullPosts(pull, detail)} />
        </span>
      </div>

      {video && videoOpen && povs && (
        <VideoPanel povs={povs} video={video} onPov={(v) => setPovIndex(povs.indexOf(v))} seek={seekReq} onClose={() => setVideoOpen(false)} />
      )}

      {solo && (
        <p className="solo-raid small">
          <span className="muted">{t.raid}</span> <Colored text={verdict.headline} />{' '}
          <button className="link small" onClick={() => setShowVerdict(!showVerdict)} aria-expanded={showVerdict}>
            {showVerdict ? t.hide : t.why}
          </button>
        </p>
      )}
      {(!solo || showVerdict) && (
      <section className={`verdict ${pull.success ? 'kill' : 'wipe'}`}>
        {ptr && (
          <p className="verdict-ptr small">
            <TierStatusBadge status="ptr" /> {tierText.ptrRules}
          </p>
        )}
        <h3>{t.weighedMost}</h3>
        <p className="verdict-headline">
          {mentions(verdict.headline) ? null : callTrigger ? (
            callTrigger.spellId != null && <SpellIcon spellId={callTrigger.spellId} size={18} />
          ) : (
            pull.trigger && <SpellIcon spellId={mechanicSpellId(pull, pull.trigger.key)} size={18} />
          )}
          <Colored text={verdict.headline} />
          {callTrigger ? <PlayAt t={callTrigger.t} seek={seek} label={t.seeTrigger} /> : pull.trigger && <PlayAt t={pull.trigger.t} seek={seek} label={t.seeTrigger} />}
        </p>
        {guideCard}
        {call && (
          <p className="small wipe-call-note">
            <span className={`sev-tag ${call.possible ? 'minor' : 'none'}`}>{call.possible ? t.callPossibleTag : t.callTag}</span> {call.explain}
          </p>
        )}
        {main.length > 0 && (
          <ul className="findings">
            {main.map((f, i) => (
              <Finding key={i} f={f} pull={pull} decisive={verdict.decisiveDeaths} onReplay={replayFrom} onSeeAll={seeAllMechanics} />
            ))}
          </ul>
        )}
        {minor.length > 0 && (
          <>
            <button className="link small more-toggle" onClick={() => setShowMinor(!showMinor)} aria-expanded={showMinor}>
              <ChevronDown size={14} strokeWidth={1.5} className={`chev-down ${showMinor ? 'open' : ''}`} aria-hidden />
              {t.minor(showMinor, minor.length)}
            </button>
            {showMinor && (
              <ul className="findings minor">
                {minor.map((f, i) => (
                  <Finding key={i} f={f} pull={pull} decisive={verdict.decisiveDeaths} onReplay={replayFrom} onSeeAll={seeAllMechanics} />
                ))}
              </ul>
            )}
          </>
        )}
      </section>
      )}

      <div className="tabs" role="tablist" aria-label={t.tabsAria}>
        {primaryGroups.map((g) => (
          <div key={g.label} className="tab-group" role="presentation" aria-label={g.label}>
            {g.tabs.map((item) => (
              <button key={item.key} role="tab" aria-selected={tab === item.key} className={tab === item.key ? 'active' : ''} onClick={() => setTab(item.key)}>
                {item.label}
                {item.count != null && <span className="tab-count">{item.count}</span>}
              </button>
            ))}
          </div>
        ))}
        {secondaryTabs.length > 0 && (
          <div className="tab-group" role="presentation">
            <Popover
              open={moreOpen}
              onClose={() => setMoreOpen(false)}
              label={t.moreTabsAria}
              trigger={
                <button
                  role="tab"
                  aria-selected={activeSecondary != null}
                  aria-expanded={moreOpen}
                  className={`tab-more-btn ${activeSecondary ? 'active' : ''}`}
                  onClick={() => setMoreOpen((o) => !o)}
                >
                  {activeSecondary ? activeSecondary.label : t.moreTabs}
                  <ChevronDown size={13} strokeWidth={1.75} aria-hidden />
                </button>
              }
            >
              <div className="tab-more-menu" role="menu">
                {secondaryTabs.map((item) => (
                  <button
                    key={item.key}
                    role="menuitem"
                    className={`tab-more-item ${tab === item.key ? 'active' : ''}`}
                    onClick={() => {
                      setTab(item.key);
                      setMoreOpen(false);
                    }}
                  >
                    <span>{item.label}</span>
                    {item.count != null && <span className="muted small tabular">{item.count}</span>}
                  </button>
                ))}
              </div>
            </Popover>
          </div>
        )}
        <span className="topbar-spacer" />
        {/* a IA usa a chave de quem compartilhou: fora do link de visualização */}
        {!readOnly && (
          <button role="tab" aria-selected={tab === 'ask'} className={`tab-ask ${tab === 'ask' ? 'active' : ''}`} onClick={() => setTab('ask')}>
            <Sparkles size={14} strokeWidth={1.5} aria-hidden /> {t.tabs.ask}
          </button>
        )}
      </div>

      {/* erro numa aba fica na aba: as outras e o resto do pull continuam */}
      <ErrorBoundary
        label={t.tabScope(tab === 'ask' ? t.tabs.ask : (tabGroups.flatMap((g) => g.tabs).find((x) => x.key === tab)?.label ?? ''))}
        resetKey={`${pull.id}:${tab}`}
      >
      {tab === 'mechanics' && <MechanicsView key={mechanicsScreen.n} pull={pull} nightPulls={nightPulls ?? [pull]} onRulesChanged={onRulesChanged} openScreen={mechanicsScreen.open} onCreateRule={startRulesGuide} guideShown={!!guideCard} />}
      {tab === 'deaths' && (
        <DeathList
          deaths={pull.deaths}
          decisive={decisive}
          cutoffT={pull.cutoffT ?? null}
          wipeCall={pull.wipeCall}
          classes={classesOf(pull)}
          mechanicSpells={mechanicSpellMap([pull])}
          replayData={replayData}
          onMark={(d) =>
            addMark(pull, {
              guid: d.guid,
              name: d.name,
              what: t.diedTo(d.killingBlowMechanic ?? d.killingBlow?.spellName ?? t.damage),
              severity: 'major',
              t: d.t,
              spellId: d.killingBlow?.spellId ?? null,
            })
          }
        />
      )}
      {tab === 'interrupts' && <InterruptsView pull={pull} nightPulls={nightPulls ?? [pull]} live={live} />}
      {tab === 'healcds' && <HealNotePanel key={pull.id} pulls={nightPulls ?? [pull]} focus={pull} live={live} onReplay={replayFrom} />}
      {tab === 'players' && <PlayersTab pull={pull} nightPulls={nightPulls ?? [pull]} wclCode={wclCode} />}
      {tab === 'me' && (
        <SoloPullView
          pull={pull}
          nightPulls={nightPulls ?? [pull]}
          onOpenPerf={(k) => {
            setPerfTab((x) => ({ tab: k, n: x.n + 1 }));
            setTab('perf');
          }}
        />
      )}
      {tab === 'perf' && (
        <PerformanceView
          pull={pull}
          nightPulls={nightPulls ?? [pull]}
          wclCode={wclCode}
          defaultGuid={solo ? meIn(pull, chosen)?.guid : undefined}
          solo={solo && !!meIn(pull, chosen)}
          initialTab={perfTab.n > 0 ? perfTab : undefined}
        />
      )}
      {tab === 'spells' && <EnemySpellsTable pull={pull} onRulesChanged={onRulesChanged} guide={!readOnly && (rulesGuide || (!isDungeon(pull) && !hasBossRules(pull)))} />}
      {tab === 'replay' && <FightReplay key={`${pull.logFile ?? ''}:${pull.logOffset ?? ''}:${pull.startMs}:${pull.id}`} pull={pull} startAt={replayAt} />}
      {tab === 'ask' && <AskView pull={pull} nightPulls={nightPulls ?? [pull]} />}
      </ErrorBoundary>
    </div>
    </SeekContext.Provider>
    </ClipPullContext.Provider>
  );
}

/** Aba Jogadores: nota do app + parse do Warcraft Logs (DPS para dps, HPS para healers). */
function PlayersTab({ pull, nightPulls, wclCode }: { pull: Pull; nightPulls: Pull[]; wclCode?: string }) {
  const parseState = useWclParses(pull, wclCode);
  const potentials = usePotentials(nightPulls, pull);
  return <PlayersTable players={pull.players} scores={scorePull(pull)} parseState={parseState} pull={pull} potentials={potentials} />;
}

/** Anotação livre do pull (a mesma do aviso do modo ao vivo). */
function PullNote({ pull }: { pull: Pull }) {
  const [note, setNote] = useNote(pull);
  const t = useMessages(pullMsg);
  return (
    <label className="pull-note">
      <NotebookPen size={14} strokeWidth={1.5} className="muted" aria-hidden />
      <input
        className="text-input"
        value={note}
        placeholder={pull.success ? t.notePlaceholderKill : t.notePlaceholderWipe}
        aria-label={t.noteAria}
        onChange={(e) => setNote(e.target.value)}
      />
    </label>
  );
}

type FindingT = ReturnType<typeof analyzePull>['findings'][number];
type Who = { key: string; name: string; cls: string | null; x: string };

/** Quem o achado envolve, dos mesmos dados que o verdict leu: os players da mecânica, ou as mortes que ele agrupa. */
function whoOf(f: FindingT, pull: Pull, decisive: Pull['deaths']): Who[] {
  if (f.spellId == null) return [];
  const cls = (guid: string) => pull.players.find((p) => p.guid === guid)?.class ?? null;
  const m = pull.mechanics.find((x) => x.spellId === f.spellId && x.failures > 0);
  const blamed = m ? m.players.filter((x) => !x.credit) : [];
  if (blamed.length) return [...blamed].sort((a, b) => b.count - a.count).map((x) => ({ key: x.guid, name: shortName(x.name), cls: cls(x.guid), x: `${x.incidents ?? x.count}×` }));
  const ds = decisive.filter((d) => d.killingBlow?.spellId === f.spellId);
  return ds.length >= 2 ? ds.map((d) => ({ key: `${d.guid}:${d.t}`, name: shortName(d.name), cls: d.class ?? cls(d.guid), x: mmss(d.t) })) : [];
}


/**
 * Quando o achado aconteceu: a primeira falha de quem foi culpado na mecânica (sem quem fez a
 * parte), senão a primeira falha registrada, senão a primeira morte decisiva por aquela habilidade.
 */
export function findingMoment(f: FindingT, pull: Pull, decisive: Pull['deaths']): number | null {
  if (f.spellId == null) return null;
  const m = pull.mechanics.find((x) => x.spellId === f.spellId && x.failures > 0);
  const first = (ts: (number | null | undefined)[]) => {
    const ok = ts.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
    return ok.length ? Math.min(...ok) : null;
  };
  return (
    first(m?.players.filter((p) => !p.credit).map((p) => p.firstT) ?? []) ??
    first(m?.events.map((e) => e.t) ?? []) ??
    first(decisive.filter((d) => d.killingBlow?.spellId === f.spellId).map((d) => d.t))
  );
}

/** Uma linha do que pesou: ícone, o achado, quem (cor da classe, quantas vezes) e quantos jogadores à direita. */
function Finding({ f, pull, decisive, onReplay, onSeeAll }: { f: FindingT; pull: Pull; decisive: Pull['deaths']; onReplay?: (t: number) => void; onSeeAll?: () => void }) {
  const t = useMessages(pullMsg);
  const who = whoOf(f, pull, decisive);
  // vídeo do Warcraft Recorder deste pull (null = sem vídeo): o mesmo momento do Replay
  const seekVideo = useSeek();
  const at = onReplay || seekVideo ? findingMoment(f, pull, decisive) : null;
  const shown = who.slice(0, 6);
  const people = new Set(who.map((w) => w.name)).size;
  // a mecânica do achado: o nome (apelido) quando a frase não o diz, e o menu de nível e apelido
  const mech = f.mechanicKey ? pull.mechanics.find((x) => x.key === f.mechanicKey) : undefined;
  return (
    <li className={`finding ${f.severity}`}>
      {f.spellId != null ? <SpellIcon spellId={f.spellId} size={36} /> : <span className={`finding-dot ${f.severity}`} title={t.severity[f.severity]} />}
      <div className="finding-body">
        <div className="finding-title">
          {f.focus && (
            <span className="focus-mark" title={t.focus}>
              <Star size={14} strokeWidth={1.75} fill="currentColor" aria-label={t.focusMark} />
            </span>
          )}
          <strong>
            <Colored text={f.title} plainStart={f.spellId != null} />
          </strong>
          {f.tip && (
            <Hint>
              <Colored text={f.tip} />
            </Hint>
          )}
          {mech && !f.title.includes(mech.name) && (
            <span className="muted small finding-mech" title={mech.originalName && mech.originalName !== mech.name ? mech.originalName : undefined}>
              · <Colored text={mech.name} />
            </span>
          )}
        </div>
        {shown.length > 0 ? (
          <div className="finding-who">
            {shown.map((w) => (
              <span key={w.key} className="who-chip" style={{ color: classColor(w.cls) }}>
                {w.name} <span className="muted">{w.x}</span>
              </span>
            ))}
            {who.length > shown.length && <span className="who-chip muted">+{who.length - shown.length}</span>}
          </div>
        ) : (
          f.detail && (
            <Clamp className="finding-detail muted small">
              <Colored text={f.detail} />
            </Clamp>
          )
        )}
      </div>
      {((at != null && (onReplay || seekVideo)) || (mech && !readOnly)) && (
        <div className="finding-actions">
          {onReplay && at != null && (
            <button className="btn ghost sm" onClick={() => onReplay(Math.max(0, at - REPLAY_LEAD_MS))} title={t.replayAtTitle(mmss(at))}>
              <Play size={12} strokeWidth={2} aria-hidden /> {t.replayAt(mmss(at))}
            </button>
          )}
          {seekVideo && at != null && (
            <button className="btn ghost sm" onClick={() => seekVideo(at)} title={t.videoAtTitle(mmss(Math.max(0, at - LEAD_MS)), mmss(at))}>
              <Video size={12} strokeWidth={2} aria-hidden /> {t.videoAt}
            </button>
          )}
          {mech && (
            <MechanicQuickMenu
              encounterId={pull.encounterId}
              mechKey={mech.key}
              name={mech.name}
              original={mech.originalName ?? mech.name}
              difficultyId={pull.difficultyId}
              severity={mech.severity}
              bossName={pull.encounterName}
              onSeeAll={onSeeAll}
            />
          )}
        </div>
      )}
      {people > 0 && (
        <div className="finding-count">
          {people}
          <span className="muted small">{t.players(people)}</span>
        </div>
      )}
    </li>
  );
}
