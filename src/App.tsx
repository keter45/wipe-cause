import { useEffect, useMemo, useRef, useState } from 'react';
import { leaveLive, publishLive } from './lib/guildLive';
import { dismissNotice, queuePosts, turnPulls, useTurns } from './lib/raidTurn';
import { ChevronRight, Crosshair, LoaderCircle, Settings } from 'lucide-react';
import type { LogReport, Pull } from './types';
import { analyzeLog, historyDelete, historyDeleteUnpinned, historyList, historyLoad, historySetPinned, discordGetConfig, hasBackend, parseWclCode, pickLogFile, rememberFile, sameLog, sourceName, setBackendLocale, type HistoryEntry, inDesktop, inWeb, rememberDroppedFile, rememberDroppedFolder, WCL_SOURCE, canEdit, readOnly } from './lib/api';
import { viewerMsg } from './lib/viewer.i18n';
import { guildMsg } from './lib/guild.i18n';
import { forgetSession, GuildError, openSession } from './lib/guild';
import { fullAppUrl, useGuildAutoLink } from './lib/guildAutoLink';
import { wclLogin, wclLogout } from './lib/wclApi';
import { viewerGuild } from './lib/backend';
import { ViewerHome } from './components/viewer/ViewerHome';
import { BossSummary, NightOverview } from './components/NightSummary';
import { LogBrowser } from './components/LogBrowser';
import { UpdateBanner } from './components/UpdateBanner';
import { GuildLinkBanner } from './components/GuildPublish';
import { useUpdater, type UpdateState } from './lib/updater';
import { listen } from './lib/backend';
import { useLive } from './lib/live';
import { savedGuildId } from './lib/guildNights';
import { useAutoLive } from './lib/autoLive';
import { postPullImage, useNightRecap } from './lib/discordLive';
import { LiveToast, ReadyToast, TurnToast } from './components/LiveToast';
import { TrendsView } from './components/TrendsView';
import { TierView } from './components/TierView';
import { DonateView } from './components/DonateView';
import { NIGHT } from './components/PullList';
import { bossKey } from './lib/night';
import { savedDeathCutoff, saveDeathCutoff } from './lib/cutoff';
import { fetchMissingKillParses } from './lib/wclParses';
import { PullView, type PullTab } from './components/PullView';
import { SpellHoverLayer } from './components/SpellHover';
import { SoloBossView, SoloNightView, SoloTrendsView } from './components/SoloNight';
import { useMode } from './lib/mode';
import { Header } from './components/Header';
import { Sidebar } from './components/Sidebar';
import { liveStatus, logFolderSupported, sharePrefsSet, type LiveStatus, type WcrScan, type WcrVideo } from './lib/api';
import { collectSharedPrefs } from './lib/sharedPrefs';
import { matchVideos } from './lib/wcr';
import { isNight } from './lib/nightParts';
import { closing, useNavDrawer } from './lib/navDrawer';
import { basePage, historyStep, parseRoute, routeHash, routeUrl, type Mover, type Page, type Route } from './lib/viewRoute';
import { followsLive, homePulls, homeTarget, latestRaid } from './lib/follow';
import { raidOnly } from './lib/content';
import { PlayerClassesContext, playerClasses } from './lib/players';
import { SettingsView } from './components/settings/SettingsView';
import { messagesOf, useLocale, useLocaleChoice, useMessages } from './i18n';
import { appMsg } from './App.i18n';
import { unifyPlayerGuids } from './lib/guids';
import { SetupContext, missingRequired, optionalDone, useSetup, useSetupStatus, type SettingsSection } from './lib/setup';
import { KEYS, ls } from './lib/storage';
import { loadMechanicViews, mechanicViewsChanged, useViewedPull, useViewedPulls } from './lib/mechanicView';

const NO_PULLS: Pull[] = [];

/** Onde ir dentro de uma noite: um pull (pelo começo dele), o resumo da noite (NIGHT) ou o de um boss. */
interface Go {
  page?: Page;
  startMs?: number;
  summary?: string;
}
const goOf = (r: Route): Go => ({ page: r.page, startMs: r.pull, summary: r.boss });

/** A tela pedida pelo endereço (`#…`, src/lib/viewRoute.ts); no app instalado não há endereço. */
const urlRoute = (): Route => parseRoute(typeof window !== 'undefined' && !inDesktop ? window.location.hash : '', readOnly);
/** `?settings=guild`: abre direto numa seção das Configurações (vem do link da guilda trocado). */
const settingsLink = () => (typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('settings') : null);

type Status = { kind: 'idle' } | { kind: 'loading'; progress: number; path: string; batch?: { i: number; n: number } } | { kind: 'error'; message: string };

/** Analisar e escolher arquivos/pastas só funciona no app (o navegador é só para desenvolver a UI). */
const needsApp = () => messagesOf(appMsg).needsApp;

/** O endereço pede uma noite que não existe mais aqui (apagada, ou de outro navegador). */
const nightGone = (): Status => ({ kind: 'error', message: messagesOf(viewerMsg).nightGone });

const onboarded = () => ls.getBool(KEYS.onboarded, false);
const markOnboarded = () => ls.setBool(KEYS.onboarded, true);

export default function App() {
  // padrões das regras e ajustes de cada mecânica (nível, apelido): uma vez, ao abrir
  useEffect(() => {
    void loadMechanicViews();
  }, []);
  // trocar o idioma remonta as telas (textos montados em memória saem de novo), sem perder o log aberto
  const locale = useLocale();
  const localeChoice = useLocaleChoice();
  useEffect(() => {
    void setBackendLocale(locale, localeChoice !== 'system');
    document.documentElement.lang = locale === 'en' ? 'en' : 'pt-BR';
  }, [locale, localeChoice]);
  const [report, setReport] = useState<LogReport | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [pullTabReq, setPullTabReq] = useState<{ tab: PullTab; n: number } | null>(null);
  /** pull mostrado no Início do link de visualização; null = acompanha o último */
  const [homePullId, setHomePullId] = useState<number | null>(null);
  // NIGHT = visão geral; chave de boss = resumo do boss; null = pull selecionado
  const [summary, setSummary] = useState<string | null>(NIGHT);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  // sem relatório aberto, 'analysis' mostra a lista de logs (tela inicial)
  const [page, setPage] = useState<Page>(() => {
    const linked = urlRoute().page;
    if (readOnly) return linked;
    if (linked !== 'browse') return linked;
    return demoTrends ? 'trends' : demoSettings || settingsLink() ? 'settings' : 'analysis';
  });
  // quem mudou a tela agora (a pessoa, as setas ou o app sozinho): decide se o voltar passa por ela
  const mover = useRef<Mover>('auto');
  /** quantas vezes a pessoa mudou de tela: quem demora para carregar não abre por cima da escolha nova */
  const userMoves = useRef(0);
  /** noite pedida pelo endereço, até ela abrir (enquanto isso o endereço não é reescrito) */
  const pendingRoute = useRef<Route | null>(urlRoute().night ? urlRoute() : null);
  /** noite do histórico sendo aberta (o último clique vale) */
  const openSeq = useRef(0);
  const [opening, setOpening] = useState<string | null>(null);
  // aviso no canto: algo ficou pronto (análise ou noite nova) enquanto a pessoa está em outra tela
  const [ready, setReady] = useState<{ kind: 'analysis' | 'night'; title: string; open: () => void } | null>(null);
  const [settingsFocus, setSettingsFocus] = useState<{ section: SettingsSection; n: number } | null>(() =>
    // "Entrar com Warcraft Logs" nas noites da guilda: abre Configurações → Guilda
    !readOnly && settingsLink() === 'guild' ? { section: 'guild', n: 1 } : null,
  );
  const setup = useSetupStatus();
  const guildAuto = useGuildAutoLink({
    setupReady: setup.status != null,
    loggedIn: !!setup.status?.wcl?.user,
  });
  const openSettings = (section?: SettingsSection) => {
    setPage('settings');
    if (section) setSettingsFocus((f) => ({ section, n: (f?.n ?? 0) + 1 }));
  };
  // corte da análise na tela; a preferência (para logs novos) fica salva à parte
  const [deathCutoff, setDeathCutoff] = useState(savedDeathCutoff);
  const cutoffTimer = useRef<number | undefined>(undefined);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [wclCode, setWclCode] = useState<string | null>(null);
  const [videos, setVideos] = useState<Map<number, WcrVideo[]>>(new Map());
  const updater = useUpdater();
  // pull que acabou de ser analisado no modo ao vivo (aviso no canto)
  const [liveToast, setLiveToast] = useState<{ pull: Pull; discord: string | null } | null>(null);
  /** a última análise do ao vivo: a tela pode estar em outra noite */
  const lastLive = useRef<LogReport | null>(null);
  // guilda do login do Warcraft Logs: ao vivo sem log neste PC segue o report ao vivo dela
  const wclGuild = useMemo(() => {
    const guilds = setup.status?.wcl?.user?.guilds ?? [];
    return guilds.find((g) => g.id === savedGuildId()) ?? guilds[0] ?? null;
  }, [setup.status]);
  const live = useLive(onLiveReport, wclGuild);
  useAutoLive(wclGuild, live.status.active, () => live.start(deathCutoff));

  // parse do Warcraft Logs dos kills (entra na nota): busca o que falta uma vez e salva; com parse
  // novo, refaz as contas da noite (os resumos recalculam quando a lista de pulls muda)
  const wclReady = hasBackend && !!setup.status?.wcl?.configured;
  useEffect(() => {
    if (!wclReady || !wclCode || !report) return;
    let alive = true;
    fetchMissingKillParses(wclCode, report.pulls)
      .then((n) => alive && n > 0 && setReport((r) => (r ? { ...r, pulls: [...r.pulls] } : r)))
      .catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wclReady, wclCode, report?.file]);
  // "ao vivo quando o WoW abrir": o backend avisa (o app pode estar só na bandeja)
  const liveRef = useRef({ active: live.status.active, start: live.start, cutoff: deathCutoff });
  liveRef.current = { active: live.status.active, start: live.start, cutoff: deathCutoff };
  useEffect(() => {
    if (!inDesktop) return;
    const off = listen('wow-started', () => {
      const l = liveRef.current;
      if (!l.active) void l.start(l.cutoff, { local: true });
    });
    return () => {
      off.then((f) => f());
    };
  }, []);
  // resumo da noite no Discord quando a raid acaba (ao vivo desligado ou 30 min sem pull)
  const trackNight = useNightRecap(live.status.active);
  const { notice } = useTurns();
  // desligou o ao vivo: outro app da raide continua publicando no site
  const wasLive = useRef(false);
  useEffect(() => {
    if (wasLive.current && !live.status.active) void leaveLive();
    wasLive.current = live.status.active;
  }, [live.status.active]);
  // dev no navegador: ?demoLive=1 mostra o botão e o aviso do modo ao vivo (só visual)
  useEffect(() => {
    if (demoLive && report && !liveToast) setLiveToast({ pull: report.pulls[report.pulls.length - 1], discord: messagesOf(appMsg).sentToDiscord });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report]);

  /** Nova análise do modo ao vivo: atualiza a tela e, se o usuário acompanha o último pull, abre o novo. */
  function onLiveReport(r: LogReport, fresh: Pull[]) {
    const sameFile = report != null && sameLog(report.file, r.file);
    const lastId = report?.pulls[report.pulls.length - 1]?.id;
    // quem está lendo outra noite (ou outra tela) fica onde está: o aviso no canto leva ao pull novo
    const following = followsLive({ page, open: report?.file ?? null, live: r.file, lastLive: lastLive.current?.file ?? null, atEnd: summary === NIGHT || selected === lastId });
    lastLive.current = r;
    mover.current = 'auto';
    if (sameFile) setReport(withUnifiedGuids(r));
    else if (following || !report) showReport(r);
    setStatus({ kind: 'idle' });
    refreshHistory();
    // o app é para raid: pulls de masmorra (M+) entram na lista, mas não abrem nem avisam
    const freshRaid = raidOnly(fresh);
    const newest = freshRaid[freshRaid.length - 1];
    if (!newest) return;
    if (following) {
      setSelected(newest.id);
      setSummary(null);
      setPage('analysis');
    }
    setLiveToast({ pull: newest, discord: null });
    // Discord e guilda sozinhos a cada pull: só no app (no site, o ao vivo é só a tela;
    // docs/designs/web-logs-folder.md)
    if (!inDesktop) return;
    trackNight(r);
    void postToDiscord(freshRaid, r);
    // o pull novo vai sozinho para o site da guilda (docs/designs/guild-live-publish.md); ele sai do
    // histórico: sem salvar, iria a versão anterior da noite
    if (!r.saveError) void publishLive(r);
  }

  /**
   * Pulls novos no Discord, como imagem, conforme a configuração (wipes e/ou kills): wipe = motivo do
   * wipe; kill = resumo do boss. Com mais gente no ao vivo, sai de um app só (lib/raidTurn.ts).
   */
  async function postToDiscord(fresh: Pull[], r: LogReport) {
    const cfg = await discordGetConfig().catch(() => null);
    if (!cfg?.webhook || cfg.auto === false) return;
    const wanted = fresh.filter((p) => (p.success ? cfg.onKill : cfg.onWipe));
    const turns = await turnPulls(r, wanted);
    const say = (p: Pull, discord: string) => setLiveToast((t) => (t && t.pull.startMs === p.startMs ? { ...t, discord } : t));
    await queuePosts(
      wanted.map((p, i) => ({
        pull: turns[i],
        send: (confirm) => postPullImage(p, r.pulls, confirm),
        onSent: () => say(p, messagesOf(appMsg).sentToDiscord),
        onError: (e) => say(p, `Discord: ${e}`),
      })),
    );
  }
  // dev no navegador: ?demoUpdate=1 mostra o aviso de versão nova (só visual)
  const updateState: UpdateState = demoUpdate ? { kind: 'available', version: '0.4.0', notes: messagesOf(appMsg).demoNotes } : updater.state;

  const refreshHistory = () => historyList().then(setHistory).catch(() => {});

  // Link de visualização: segue o que o PC de quem compartilhou está analisando. Relê o histórico a
  // cada 5 s com o ao vivo ligado lá (20 s sem): a noite aberta foi salva de novo → atualiza a tela;
  // quem estava no último pull (ou no resumo) vai para o pull novo, com o aviso no canto, como no
  // app; uma noite nova (outro log) abre sozinha para quem estava acompanhando.
  const shownSavedAt = useRef<number | null>(null);
  const [hostLive, setHostLive] = useState<LiveStatus>(LIVE_OFF);
  // escolhas de quem compartilhou que mudaram: troca a chave do conteúdo para ele reler
  const [prefsVersion, setPrefsVersion] = useState(0);
  // o app de quem compartilhou não responde (ou link da guilda exige login no WCL)
  const [viewerDown, setViewerDown] = useState<{ message: string; code: string | null } | null>(null);
  const [viewerRetry, setViewerRetry] = useState(0);
  // já leu o histórico (e abriu a noite, se havia): antes disso a tela vazia é só carregamento
  const [viewerReady, setViewerReady] = useState(false);
  /** a última raide na leitura anterior: noite nova só abre sozinha para quem estava nela */
  const newestSeen = useRef<HistoryEntry | null>(null);
  /** A noite do endereço não existe: tira ela da barra, para não ser pedida de novo ao recarregar. */
  function dropLinkedNight() {
    pendingRoute.current = null;
    window.history.replaceState(null, '', routeUrl(window.location, ''));
  }
  const viewerState = useRef({ report, openEntry, page, summary, selected, homePullId });
  viewerState.current = { report, openEntry, page, summary, selected, homePullId };
  useEffect(() => {
    if (!readOnly) return;
    let alive = true;
    let timer: number | undefined;
    const tick = async () => {
      let down = null as { message: string; code: string | null } | null;
      const [h, lv] = await Promise.all([
        historyList().catch((e) => {
          down = { message: String(e), code: e instanceof GuildError ? e.code : null };
          return null;
        }),
        liveStatus().catch(() => LIVE_OFF),
      ]);
      if (!alive) return;
      setHostLive(lv);
      // escolhas de quem compartilhou (note de cura, métricas, cards): mudou, redesenha o conteúdo
      if (h && (await import('./lib/viewer').then((m) => m.refreshSharedPrefs()).catch(() => false)) && alive) {
        setPrefsVersion((v) => v + 1);
        mechanicViewsChanged();
      }
      setViewerDown(h ? null : down);
      if (h) {
        setHistory(h);
        const v = viewerState.current;
        const open = v.report;
        const lastId = open?.pulls[open.pulls.length - 1]?.id;
        const atEnd = v.page === 'home' ? v.homePullId == null : v.summary === NIGHT || v.selected === lastId;
        const newest = latestRaid(h);
        const before = newestSeen.current;
        newestSeen.current = newest;
        const current = open ? h.find((x) => sameLog(x.logPath, open.file)) : undefined;
        const nightIsNew = newest != null && before != null && latestRaid([before, newest]) === newest && !sameLog(newest.logPath, before.logPath);
        const following = open != null && followsLive({ page: v.page, open: open.file, live: open.file, lastLive: null, atEnd });
        if (newest && !open) {
          // a noite do endereço, se veio uma; senão a última raide
          const want = pendingRoute.current;
          const linked = want ? h.find((x) => isNight(x, want.night)) : undefined;
          if (want && !linked) dropLinkedNight();
          if (await v.openEntry(linked ?? newest, linked && want ? goOf(want) : {}, 'auto')) pendingRoute.current = null;
          if (alive && want && !linked) setStatus(nightGone());
        } else if (newest && open && nightIsNew && !sameLog(newest.logPath, open.file)) {
          if (following && before != null && sameLog(open.file, before.logPath)) await v.openEntry(newest, {}, 'auto');
          else setReady({ kind: 'night', title: newest.title, open: () => void viewerState.current.openEntry(newest) });
        } else if (open && current && shownSavedAt.current != null && current.savedAt > shownSavedAt.current) {
          const r = await historyLoad(current.id).catch(() => null);
          if (alive && r) {
            shownSavedAt.current = current.savedAt;
            const known = new Set(open.pulls.map((p) => p.startMs));
            const fresh = raidOnly(r.pulls.filter((p) => !known.has(p.startMs)));
            mover.current = 'auto';
            setReport(withUnifiedGuids(r));
            const pull = fresh[fresh.length - 1];
            if (pull) {
              // no início, quem acompanha o pull novo é a própria página (ViewerHome)
              if (following && v.page !== 'home') {
                setSelected(pull.id);
                setSummary(null);
                setPage('analysis');
              }
              if (v.page !== 'home') setLiveToast({ pull, discord: null });
            }
          }
        }
        if (alive) setViewerReady(true);
      }
      if (alive && down?.code !== 'login' && down?.code !== 'member') {
        timer = window.setTimeout(tick, lv.active ? 5_000 : 20_000);
      }
    };
    void tick();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewerRetry]);
  // App: as escolhas da tela que vão para o link de visualização (src/lib/sharedPrefs.ts), mandadas
  // quando mudam; o servidor do link só guarda em memória e entrega a quem abre o link
  useEffect(() => {
    if (!inDesktop) return;
    let last = '';
    const push = () => {
      const json = JSON.stringify(collectSharedPrefs(localStorage));
      if (json === last) return;
      sharePrefsSet(json)
        .then(() => (last = json))
        .catch(() => {});
    };
    push();
    const id = window.setInterval(push, 10_000);
    return () => window.clearInterval(id);
  }, []);

  // primeira vez no app (sem nenhuma análise): abre nas Configurações, com o passo a passo
  const [firstRun, setFirstRun] = useState(false);
  useEffect(() => {
    historyList()
      .then((h) => {
        setHistory(h);
        if (!onboarded()) {
          markOnboarded();
          if (h.length === 0 && inDesktop) {
            setFirstRun(true);
            setPage('settings');
          }
        }
      })
      .catch(() => {});
  }, []);

  // Dev no navegador: ?report=/samples/report.json carrega um relatório gerado pelo wipe-cli;
  // &videos=/samples/wcr-scan.json casa vídeos do Warcraft Recorder (arquivos servidos pelo vite).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const url = params.get('report');
    if (import.meta.env.DEV && !hasBackend && url) {
      fetch(url)
        .then((r) => r.json())
        .then(async (r: LogReport) => {
          showReport(r);
          const scan = params.get('videos');
          if (scan) {
            const s = (await fetch(scan).then((x) => x.json())) as WcrScan;
            setVideos(matchVideos(r.pulls, s.videos));
          }
        })
        .catch((e) => setStatus({ kind: 'error', message: String(e) }));
    }
  }, []);

  async function load(path: string, keepView = false, cutoff = deathCutoff) {
    if (!canEdit) {
      setStatus({ kind: 'error', message: needsApp() });
      return;
    }
    setStatus({ kind: 'loading', progress: 0, path });
    const moves = userMoves.current;
    try {
      const r = await analyzeLog(path, cutoff, (progress) => setStatus({ kind: 'loading', progress, path }));
      rememberFile(path);
      // a pessoa foi para outra tela enquanto analisava: a análise pronta avisa, sem tomar a tela
      const away = userMoves.current !== moves;
      const openNow = viewerState.current.report;
      if (away && openNow && !sameLog(openNow.file, r.file)) keepView = false;
      // noite completada com o Warcraft Logs: a análise só do log do PC fica redundante no histórico
      // (se a nova não foi salva, a antiga é a única que existe)
      if (!r.saveError) for (const e of history.filter((h) => r.localLogs?.some((l) => sameLog(h.logPath, l)))) await historyDelete(e.id).catch(() => {});
      if (keepView) setReport(withUnifiedGuids(r));
      else if (!away) showReport(r);
      else {
        if (openNow) setDeathCutoff(openNow.deathCutoff); // o corte da tela é o da noite que continua aberta
        setReady({ kind: 'analysis', title: sourceName(path), open: () => openReport(r) });
      }
      if (!away) setPage('analysis');
      setStatus({ kind: 'idle' });
      refreshHistory(); // o backend salvou no histórico
    } catch (e) {
      setStatus({ kind: 'error', message: String(e) });
    }
  }

  /** Pulls do WCL e do log da mesma noite: a mesma pessoa com um GUID só. */
  function withUnifiedGuids(r: LogReport): LogReport {
    unifyPlayerGuids(r.pulls);
    return r;
  }

  function showReport(r: LogReport, go: Go = {}) {
    setReport(withUnifiedGuids(r));
    setDeathCutoff(r.deathCutoff);
    // link de fora (`?report=…&fight=N`): vale só para a primeira análise aberta
    const fight = linkedFight.current;
    linkedFight.current = null;
    if (landing.current) mover.current = 'auto';
    landing.current = false;
    const target = go.startMs != null ? r.pulls.find((p) => p.startMs === go.startMs) : fight != null ? r.pulls.find((p) => p.logOffset === fight) : undefined;
    setHomePullId(homeTarget(r.pulls, target?.id ?? null));
    // abre no último wipe (normalmente o que a raid quer ver)
    const raid = raidOnly(r.pulls);
    const pool = raid.length ? raid : r.pulls;
    const lastWipe = [...pool].reverse().find((p) => !p.success) ?? pool[pool.length - 1];
    setSelected((target ?? lastWipe)?.id ?? null);
    setSummary(target && go.page !== 'home' ? null : (go.summary ?? NIGHT)); // sem pull pedido, abre no resumo da noite
  }

  /** Abre uma análise que já está na memória (o aviso do canto), no pull pedido se houver. */
  function openReport(r: LogReport, startMs?: number) {
    showReport(r, { startMs });
    setPage('analysis');
  }

  /** Log novo: usa o corte salvo como preferência. */
  async function analyzePath(path: string) {
    const pref = savedDeathCutoff();
    setDeathCutoff(pref);
    await load(path, false, pref);
  }

  /** "Analisar todos": um log depois do outro, sem abrir; cada análise vai para o histórico. */
  async function analyzeAll(paths: string[]) {
    if (!hasBackend) {
      setStatus({ kind: 'error', message: needsApp() });
      return;
    }
    if (!canEdit) return;
    const cutoff = savedDeathCutoff();
    const failed: string[] = [];
    const notSaved: string[] = [];
    for (const [k, path] of paths.entries()) {
      const batch = { i: k + 1, n: paths.length };
      setStatus({ kind: 'loading', progress: 0, path, batch });
      try {
        const r = await analyzeLog(path, cutoff, (progress) => setStatus({ kind: 'loading', progress, path, batch }));
        if (r.saveError) notSaved.push(sourceName(path));
        refreshHistory();
      } catch {
        failed.push(sourceName(path));
      }
    }
    const t = messagesOf(appMsg);
    const problems = [failed.length && t.batchFailed(failed.join(', ')), notSaved.length && t.batchNotSaved(notSaved.join(', '))].filter(Boolean);
    setStatus(problems.length ? { kind: 'error', message: problems.join(' ') } : { kind: 'idle' });
  }

  // site: arrastar o log para a página também abre
  const analyzeRef = useRef(analyzePath);
  analyzeRef.current = analyzePath;
  useEffect(() => {
    // no link de visualização (também no site) não se analisa nada
    if (!inWeb || !canEdit) return;
    // arrastando arquivo ou pasta: o alvo de soltar se acende (docs/designs/web-first-run.md)
    const root = document.documentElement;
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      root.classList.add('dragging-files');
    };
    const leave = (e: DragEvent) => {
      // saiu da janela (não só de um elemento para outro)
      if (!e.relatedTarget) root.classList.remove('dragging-files');
    };
    const drop = async (e: DragEvent) => {
      root.classList.remove('dragging-files');
      // uma pasta (a Logs, no Firefox): vira a pasta da Nova análise, sem abrir nenhum log
      const folder = rememberDroppedFolder(e);
      if (folder) {
        e.preventDefault();
        await folder;
        setPage('browse');
        return;
      }
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      e.preventDefault();
      const path = await rememberDroppedFile(file, e);
      if (path) await analyzeRef.current(path);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      root.classList.remove('dragging-files');
    };
  }, []);

  async function openFile() {
    if (!canEdit) {
      setStatus({ kind: 'error', message: needsApp() });
      return;
    }
    const path = await pickLogFile();
    if (path) await analyzePath(path);
  }

  /** Regras do boss ajustadas: reanalisa o log aberto (ao vivo, reinicia o acompanhamento). */
  function rulesChanged() {
    if (canEdit && live.status.active) live.start(deathCutoff);
    else if (canEdit && report) void load(report.file, true, deathCutoff);
  }

  /** Mudou o N: salva como preferência e reanalisa o log aberto (o corte é feito no núcleo). */
  function changeCutoff(n: number) {
    setDeathCutoff(n);
    saveDeathCutoff(n);
    window.clearTimeout(cutoffTimer.current);
    // ao vivo: reinicia o acompanhamento com o corte novo (ele já reanalisa o log)
    if (!canEdit) return;
    if (hasBackend && live.status.active) cutoffTimer.current = window.setTimeout(() => live.start(n), 600);
    else if (hasBackend && report) cutoffTimer.current = window.setTimeout(() => load(report.file, true, n), 600);
  }

  /**
   * Abre uma noite do histórico, no pull ou resumo pedido. A tela só troca quando a noite carrega: se a
   * pessoa foi para outro lugar enquanto isso (ou clicou em outra noite), a escolha nova vale. `by`:
   * `auto` = o link de visualização abrindo sozinho (fica na página em que está); `step` = o voltar e o
   * avançar do navegador (o endereço já é o certo). Devolve se a noite foi aberta.
   */
  async function openEntry(e: HistoryEntry, go: Go = {}, by: Mover = 'user'): Promise<boolean> {
    const auto = by === 'auto';
    // link de visualização: no início (ou no Tier), trocar de noite continua lá
    const to = go.page ?? (auto || page === 'home' || (readOnly && page === 'tier') ? null : 'analysis');
    const seq = ++openSeq.current;
    if (report && sameLog(e.logPath, report.file)) {
      setOpening(null);
      mover.current = by;
      const target = go.startMs != null ? report.pulls.find((p) => p.startMs === go.startMs) : undefined;
      if (to) setPage(to);
      if (target) {
        setSelected(target.id);
        setHomePullId(homeTarget(report.pulls, target.id));
      } else if (go.page === 'home') setHomePullId(null);
      setSummary(target && to !== 'home' ? null : (go.summary ?? NIGHT));
      return true;
    }
    if (!hasBackend) {
      if (to) setPage(to); // navegador: o histórico de exemplo é só visual
      return false;
    }
    const moves = userMoves.current;
    setOpening(e.title);
    try {
      const r = await historyLoad(e.id);
      if (seq !== openSeq.current || (!auto && userMoves.current !== moves)) return false;
      mover.current = by;
      showReport(r, { ...go, page: to ?? page });
      if (to) setPage(to);
      shownSavedAt.current = e.savedAt;
      setStatus({ kind: 'idle' });
      return true;
    } catch (err) {
      if (seq === openSeq.current) setStatus({ kind: 'error', message: String(err) });
      return false;
    } finally {
      if (seq === openSeq.current) setOpening(null);
    }
  }

  async function togglePin(e: HistoryEntry) {
    await historySetPinned(e.id, !e.pinned);
    setHistory((h) => h.map((x) => (x.id === e.id ? { ...x, pinned: !e.pinned } : x)));
    refreshHistory();
  }

  async function deleteEntry(e: HistoryEntry) {
    await historyDelete(e.id);
    setHistory((h) => h.filter((x) => x.id !== e.id));
  }

  async function deleteUnpinned() {
    await historyDeleteUnpinned();
    setHistory((h) => h.filter((x) => x.pinned));
  }

  // Site: `?report=CÓDIGO&fight=ID` abre o report do Warcraft Logs direto naquele fight (links de fora, como
  // o do pull no Discord ou na página da guilda). Sem `fight`, abre no resumo da noite, como qualquer report.
  // O endereço da tela (`#…&night=…`, recarregar a página) vem antes, se a noite está neste navegador.
  const linkedFight = useRef<number | null>(null);
  const landing = useRef(false);
  useEffect(() => {
    if (!canEdit) return;
    const params = new URLSearchParams(window.location.search);
    const code = parseWclCode(params.get('report') ?? '');
    const want = pendingRoute.current;
    void (async () => {
      if (want) {
        const e = (await historyList().catch(() => [])).find((x) => isNight(x, want.night));
        const opened = e ? await openEntry(e, goOf(want), 'auto') : false;
        pendingRoute.current = null;
        if (opened) return;
        if (!e) dropLinkedNight();
        if (!e && !code) setStatus(nightGone());
      }
      if (!code) return;
      landing.current = true;
      linkedFight.current = Number(params.get('fight')) || null;
      await analyzePath(WCL_SOURCE + code);
      landing.current = false;
      linkedFight.current = null;
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectPull = (id: number, tab?: PullTab) => {
    setHomePullId(homeTarget(report?.pulls ?? NO_PULLS, id));
    setPage('analysis');
    setSelected(id);
    setSummary(null);
    if (tab) setPullTabReq((prev) => ({ tab, n: (prev?.n ?? 0) + 1 }));
  };
  const backToHome = () => {
    if (selected != null) setHomePullId(homeTarget(report?.pulls ?? NO_PULLS, selected));
    setPage('home');
  };
  // nível, apelido e escondidas de cada mecânica (lib/mechanicView): só na tela, nada muda no histórico
  const pulls = useViewedPulls(report?.pulls ?? NO_PULLS);
  const pull = useViewedPull(useMemo(() => report?.pulls.find((p) => p.id === selected) ?? null, [report, selected]));
  const entry = report ? history.find((e) => sameLog(e.logPath, report.file)) : undefined;
  // análise do histórico cujo log sumiu: dá para ver, mas não para reanalisar
  const logMissing = entry != null && !entry.logExists;

  const browsing = page === 'browse' || (page === 'analysis' && !report);

  // Cada tela tem o seu endereço (src/lib/viewRoute.ts) e o voltar do navegador passa por elas.
  // No Início acompanhando a última raide o endereço fica limpo: aberto de novo, mostra a mais nova.
  const onNewestNight = !readOnly || (report != null && sameLog(latestRaid(history)?.logPath ?? report.file, report.file));
  const route: Route = useMemo(() => {
    if (browsing) return { page: basePage(readOnly) };
    if (!report || (page !== 'analysis' && page !== 'home')) return { page };
    if (page === 'home') {
      if (onNewestNight && homePullId == null) return { page };
      const shown = homePulls(report.pulls);
      return { page, night: entry?.id, pull: (shown.find((p) => p.id === homePullId) ?? shown[shown.length - 1])?.startMs };
    }
    if (summary === null) return { page, night: entry?.id, pull: report.pulls.find((p) => p.id === selected)?.startMs };
    return { page, night: entry?.id, boss: summary === NIGHT ? undefined : summary };
  }, [browsing, page, report, onNewestNight, homePullId, entry?.id, summary, selected]);
  const hash = routeHash(route, readOnly);
  const shownRoute = useRef<Route>(route);
  useEffect(() => {
    if (pendingRoute.current) return;
    // no app instalado não há endereço: só conta que a pessoa mudou de tela
    const step = historyStep(inDesktop ? shownRoute.current : urlRoute(), route, mover.current, readOnly);
    if (mover.current === 'step' || historyStep(shownRoute.current, route, mover.current, readOnly) === 'push') userMoves.current++;
    shownRoute.current = route;
    if (inDesktop || step === 'none') return;
    const url = routeUrl(window.location, hash);
    if (step === 'push') window.history.pushState(null, '', url);
    else window.history.replaceState(null, '', url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hash]);
  // depois de cada desenho: a próxima mudança é da pessoa, a não ser que alguém diga o contrário
  useEffect(() => {
    mover.current = 'user';
  });
  const onPop = useRef<() => void>(() => {});
  onPop.current = () => {
    const to = urlRoute();
    const night = to.night ? history.find((e) => isNight(e, to.night)) : to.page === 'home' ? latestRaid(history) : null;
    if (to.night && !night) setStatus(nightGone());
    else if (night) void openEntry(night, goOf(to), 'step');
    else {
      mover.current = 'step';
      openSeq.current++; // uma noite que ainda carregava não abre por cima
      setOpening(null);
      setPage(to.page);
      if (to.page === 'analysis') {
        const p = report?.pulls.find((x) => x.startMs === to.pull);
        if (p) setSelected(p.id);
        setSummary(p ? null : (to.boss ?? NIGHT));
      }
    }
  };
  useEffect(() => {
    if (inDesktop) return;
    const pop = () => onPop.current();
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  const solo = useMode() === 'solo';
  const nav = useNavDrawer();
  const classes = useMemo(() => playerClasses(report?.pulls ?? []), [report]);
  return (
    <SetupContext.Provider value={{ status: setup.status, reload: setup.reload, openSettings }}>
    <PlayerClassesContext.Provider value={classes}>
    <div className={`app${readOnly ? ' is-viewer' : ''}`} key={locale}>
      <Header
        nav={readOnly ? undefined : nav}
        report={report}
        busy={status.kind === 'loading'}
        deathCutoff={deathCutoff}
        canReanalyze={!logMissing && !readOnly}
        onCutoff={changeCutoff}
        onReanalyze={() => report && load(report.file, true)}
        onWcl={setWclCode}
        onVideos={setVideos}
        live={readOnly ? hostLive : demoLive ? { active: true, state: 'in_combat', file: 'WoWCombatLog-092826_204129.txt', encounter: 'The Coiled Altar', analyzed: 3, message: null } : live.status}
        showLive={inDesktop || (logFolderSupported && canEdit) || demoLive}
        liveError={live.error}
        onLiveStart={() => live.start(deathCutoff)}
        onLiveStop={live.stop}
        history={history}
        onOpenEntry={openEntry}
        onBrowse={readOnly ? undefined : () => setPage('browse')}
        onHome={readOnly ? () => setPage('home') : undefined}
        guildLink={guildAuto.link}
        onOpenGuildView={guildAuto.openViewOnly}
      />

      {status.kind === 'loading' && (
        <div className="progress">
          <div className="progress-bar" style={{ transform: `scaleX(${status.progress})` }} />
          <span>
            {status.batch
              ? messagesOf(appMsg).analyzingBatch(status.batch.i, status.batch.n, sourceName(status.path), Math.round(status.progress * 100))
              : messagesOf(appMsg).analyzing(sourceName(status.path), Math.round(status.progress * 100))}
          </span>
        </div>
      )}
      {opening && (report || !readOnly) && <Opening key={opening} title={opening} />}
      <UpdateBanner state={updateState} onInstall={updater.install} onDismiss={updater.dismiss} />
      {!readOnly && guildAuto.showBanner && guildAuto.link && (
        <GuildLinkBanner link={guildAuto.link} onOpen={guildAuto.openViewOnly} onDismiss={guildAuto.dismiss} />
      )}
      <SpellHoverLayer />
      {status.kind === 'error' && <div className="error">Erro: {status.message}</div>}
      {report?.saveError && (
        <div className="error" role="alert">
          {messagesOf(appMsg).notSaved(report.saveError)}
        </div>
      )}
      {readOnly && viewerDown && report && <div className="error">{messagesOf(viewerMsg).offlineStale}</div>}
      {report && report.ruleErrors?.length > 0 && (
        <div className="error">Regras de boss com erro: {report.ruleErrors.join('; ')}</div>
      )}

      <div className={`layout${nav.open ? ' nav-open' : ''}`}>
        <Sidebar
          drawer={nav.drawer}
          history={history}
          report={report}
          busy={status.kind === 'loading'}
          onNew={closing(nav, () => setPage('browse'))}
          page={browsing ? 'browse' : page}
          onTrends={closing(nav, () => setPage('trends'))}
          onTier={solo ? undefined : closing(nav, () => setPage('tier'))}
          onHome={readOnly ? () => setPage('home') : undefined}
          onSettings={closing(nav, () => openSettings())}
          onDonate={closing(nav, () => setPage('donate'))}
          appVersion={updater.version}
          updateState={updateState}
          onCheckUpdates={() => updater.checkNow(true)}
          onOpenJson={closing(nav, showReport)}
          onOpenEntry={closing(nav, openEntry)}
          onTogglePin={togglePin}
          onDelete={deleteEntry}
          onDeleteUnpinned={deleteUnpinned}
          pulls={pulls}
          selected={selected}
          onSelect={closing(nav, selectPull)}
          // fora da análise (evolução, configurações) nenhum pull ou resumo fica destacado
          summary={page === 'analysis' ? summary : ''}
          onSummary={closing(nav, (k: string) => {
            setPage('analysis');
            setSummary(k);
          })}
        />
        <div className="nav-backdrop" onClick={nav.close} aria-hidden />
        <main className="content" key={prefsVersion} inert={nav.open}>
          {page === 'home' && readOnly ? (
            report ? (
              <ViewerHome
                pulls={pulls}
                // "Acompanhando" só na noite do ao vivo, não numa antiga
                live={onNewestNight ? hostLive : LIVE_OFF}
                viewedId={homePullId}
                onView={(id, stepping) => {
                  if (stepping) mover.current = 'step';
                  setHomePullId(id);
                }}
                onOpenPull={selectPull}
              />
            ) : (
              <ViewerEmpty
                loading={!viewerReady || opening != null}
                hasHistory={history.length > 0}
                down={viewerDown}
                onAuthenticated={() => {
                  setViewerRetry((n) => n + 1);
                  void setup.reload();
                }}
              />
            )
          ) : page === 'settings' && !readOnly ? (
            <SettingsView
              focus={settingsFocus}
              report={report}
              appVersion={updater.version}
              updateState={updateState}
              onCheckUpdates={() => updater.checkNow(true)}
              firstRun={firstRun}
              onStart={() => {
                setFirstRun(false);
                setPage('browse');
              }}
            />
          ) : page === 'donate' ? (
            <DonateView />
          ) : page === 'tier' && !solo ? (
            <TierView guild={wclGuild ?? demoTierGuild} history={history} onAnalyzeAll={canEdit ? analyzeAll : null} busy={status.kind === 'loading'} />
          ) : page === 'trends' ? (
            solo ? (
              <SoloTrendsView history={history} />
            ) : (
              <TrendsView history={history} onReanalyzeAll={analyzeAll} busy={status.kind === 'loading'} canReanalyzeAll={canEdit} />
            )
          ) : browsing ? (
            readOnly ? (
              <ViewerEmpty
                loading={!viewerReady || opening != null}
                hasHistory={history.length > 0}
                down={viewerDown}
                onAuthenticated={() => {
                  setViewerRetry((n) => n + 1);
                  void setup.reload();
                }}
              />
            ) : hasBackend || demoLogs ? (
              <>
                {!report && <Intro />}
                <LogBrowser
                  history={history}
                  busy={status.kind === 'loading'}
                  onAnalyze={analyzePath}
                  onAnalyzeAll={analyzeAll}
                  onOpenFile={openFile}
                  live={inWeb && logFolderSupported && canEdit ? { active: live.status.active, onStart: () => live.start(deathCutoff) } : undefined}
                />
              </>
            ) : (
              <Empty hasHistory={history.length > 0} />
            )
          ) : summary === NIGHT ? (
            solo ? <SoloNightView pulls={pulls} onSelectPull={selectPull} /> : <NightOverview pulls={pulls} onSelectPull={selectPull} onSelectBoss={setSummary} />
          ) : summary != null ? (
            solo ? (
              <SoloBossView key={summary} title={summary} pulls={pulls.filter((p) => bossKey(p) === summary)} onSelectPull={selectPull} />
            ) : (
              <BossSummary key={summary} title={summary} pulls={pulls.filter((p) => bossKey(p) === summary)} onSelectPull={selectPull} live={live.status.active} onRulesChanged={readOnly ? undefined : rulesChanged} />
            )
          ) : pull ? (
            <PullView
              pull={pull}
              wclCode={wclCode ?? undefined}
              povs={videos.get(pull.id)}
              nightPulls={pulls.filter((x) => bossKey(x) === bossKey(pull))}
              onRulesChanged={readOnly ? undefined : rulesChanged}
              onSelectPull={selectPull}
              live={live.status.active}
              initialTab={pullTabReq}
              onBackToHome={readOnly ? backToHome : undefined}
            />
          ) : (
            <p className="muted">{messagesOf(appMsg).noPulls}</p>
          )}
          {notice && !liveToast && <TurnToast key={notice.kind} notice={notice} onClose={dismissNotice} />}
          {ready && !liveToast && !notice && (
            <ReadyToast
              kind={ready.kind}
              title={ready.title}
              onOpen={() => {
                ready.open();
                setReady(null);
              }}
              onClose={() => setReady(null)}
            />
          )}
          {liveToast && (
            <LiveToast
              pull={liveToast.pull}
              discord={liveToast.discord}
              onOpen={() => {
                const p = report?.pulls.find((x) => x.startMs === liveToast.pull.startMs);
                if (p) selectPull(p.id);
                else if (lastLive.current) openReport(lastLive.current, liveToast.pull.startMs);
                setLiveToast(null);
              }}
              onClose={() => setLiveToast(null)}
            />
          )}
        </main>
      </div>
    </div>
    </PlayerClassesContext.Provider>
    </SetupContext.Provider>
  );
}

/** Ao vivo desligado (link de visualização, antes da primeira leitura). */
const LIVE_OFF: LiveStatus = { active: false, state: 'stopped', file: null, encounter: null, analyzed: 0, message: null };

/** Dev no navegador: `?demoLogs=1` mostra a lista de logs de exemplo. */
const demoLive = import.meta.env.DEV && new URLSearchParams(window.location.search).has('demoLive');
const demoUpdate = import.meta.env.DEV && new URLSearchParams(window.location.search).has('demoUpdate');
const demoLogs = import.meta.env.DEV && new URLSearchParams(window.location.search).has('demoLogs');
const demoTrends = import.meta.env.DEV && new URLSearchParams(window.location.search).has('demoTrends');
/** Dev no navegador: `?demoTrends=history&demoGuild=us/azralon/Dynamic` abre o Tier com essa guilda (sem o WCL). */
const demoTierGuild = (() => {
  const v = import.meta.env.DEV ? new URLSearchParams(window.location.search).get('demoGuild') : null;
  const [region, realm, name] = v?.split('/') ?? [];
  return region && realm && name ? { id: 0, name, serverSlug: realm, serverName: realm[0].toUpperCase() + realm.slice(1), region: region.toUpperCase() } : null;
})();
const demoSettings = import.meta.env.DEV && new URLSearchParams(window.location.search).has('demoSettings');

/** Noite do histórico sendo aberta: a tela de antes continua, com o aviso em cima (só se demorar). */
function Opening({ title }: { title: string }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setShow(true), 300);
    return () => window.clearTimeout(id);
  }, []);
  if (!show) return null;
  return (
    <div className="progress" role="status">
      <span className="opening-note">
        <LoaderCircle size={14} strokeWidth={1.5} aria-hidden className="spin" /> {messagesOf(viewerMsg).openingNight(title)}
      </span>
    </div>
  );
}

/** Tela inicial do app, acima da lista de logs. */
function Intro() {
  const { status, openSettings } = useSetup();
  const optional = optionalDone(status);
  const t = useMessages(appMsg);
  return (
    <div className="intro">
      <Crosshair size={32} strokeWidth={1.5} className="empty-mark" aria-hidden />
      <div>
        <h1>{t.title}</h1>
        {/* site: uma linha; o passo a passo do essencial fica na Nova análise (FirstRun) */}
        <p className="muted">{inWeb ? t.webIntro : t.intro()}</p>
        {inWeb && <p className="muted small">{t.webNote()}</p>}
        {status && !(inWeb && missingRequired(status)) && optional.done < optional.total && (
          <button className="intro-setup" onClick={() => openSettings()}>
            <Settings size={14} strokeWidth={1.5} aria-hidden />
            <span>
              <span className="tabular">{t.outOf(optional.done, optional.total)}</span> {inWeb ? t.webIntegrations : t.integrations}
            </span>
            <ChevronRight size={14} strokeWidth={1.5} aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}

/** Link de visualização sem noite aberta (ou aguardando login no Warcraft Logs para confirmar a guilda). */
function ViewerEmpty({
  loading,
  hasHistory,
  down,
  onAuthenticated,
}: {
  /** a lista de noites ou a noite ainda não chegou: carregando, não vazio */
  loading: boolean;
  hasHistory: boolean;
  down: { message: string; code: string | null } | null;
  onAuthenticated: () => void;
}) {
  const t = useMessages(viewerMsg);
  const tg = useMessages(guildMsg);
  const [busy, setBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const needsAuth = !!viewerGuild && !!down && (down.code === 'login' || down.code === 'wcl' || down.code === 'token' || down.code === 'key');
  const notMember = !!viewerGuild && down?.code === 'member';

  async function signIn(switchAccount = false) {
    setBusy(true);
    setLoginError(null);
    try {
      if (switchAccount) {
        await wclLogout().catch(() => {});
      }
      forgetSession();
      await wclLogin();
      await openSession();
      onAuthenticated();
    } catch (e) {
      setLoginError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="empty">
      <Crosshair size={40} strokeWidth={1.5} className="empty-mark" aria-hidden />
      <h1>Wipe Cause</h1>
      <p className="muted small" role="status">
        {loading && !down ? (
          <span className="opening-note">
            <LoaderCircle size={14} strokeWidth={1.5} aria-hidden className="spin" /> {t.loadingNights}
          </span>
        ) : (
          (down?.message ?? (hasHistory ? t.pickNight : viewerGuild ? tg.noNights : t.empty))
        )}
      </p>
      {notMember && <p className="muted small">{tg.viewerNotMemberHint}</p>}
      {loginError && <p className="small bad">{loginError}</p>}
      {(needsAuth || notMember) && (
        <div className="set-actions">
          <button className="btn primary sm" disabled={busy} onClick={() => void signIn(notMember)}>
            {busy ? tg.signingIn : notMember ? tg.switchAccount : tg.loginInstead}
          </button>
          <a className="btn ghost sm" href={fullAppUrl()}>
            {tg.analyzeOwn}
          </a>
        </div>
      )}
    </div>
  );
}

function Empty({ hasHistory }: { hasHistory: boolean }) {
  const t = useMessages(appMsg);
  return (
    <div className="empty">
      <Crosshair size={40} strokeWidth={1.5} className="empty-mark" aria-hidden />
      <h1>{t.title}</h1>
      <p className="muted small">{t.browserMode()}</p>
      {hasHistory && <p className="muted small">{t.orHistory}</p>}
    </div>
  );
}
