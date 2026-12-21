import { useEffect, useMemo, useRef, useState } from 'react';
import { publishLive } from './lib/guildLive';
import { ChevronRight, Crosshair, Settings } from 'lucide-react';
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
import { LiveToast } from './components/LiveToast';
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
import { Sidebar, SidebarRail } from './components/Sidebar';
import { liveStatus, logFolderSupported, sharePrefsSet, type LiveStatus, type WcrScan, type WcrVideo } from './lib/api';
import { collectSharedPrefs } from './lib/sharedPrefs';
import { matchVideos } from './lib/wcr';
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

/** O que ocupa a área principal: a análise aberta, a lista de logs, a evolução ou as configurações. */
/** `home`: início do link de visualização (o try da vez e o resumo do boss). */
type Page = 'home' | 'analysis' | 'browse' | 'trends' | 'tier' | 'settings' | 'donate';

/** Link de visualização com `#tier` (a mensagem do Resumo do tier no Discord): abre direto no Tier. */
const viewerStartsOnTier = () => typeof window !== 'undefined' && window.location.hash === '#tier';
/** `?settings=guild`: abre direto numa seção das Configurações (vem do link da guilda trocado). */
const settingsLink = () => (typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('settings') : null);

type Status = { kind: 'idle' } | { kind: 'loading'; progress: number; path: string; batch?: { i: number; n: number } } | { kind: 'error'; message: string };

/** Analisar e escolher arquivos/pastas só funciona no app (o navegador é só para desenvolver a UI). */
const needsApp = () => messagesOf(appMsg).needsApp;

const savedSidebarOpen = () => ls.getBool(KEYS.sidebarOpen, true);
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
  const [homePullId, setHomePullId] = useState<number | null>(null);
  // NIGHT = visão geral; chave de boss = resumo do boss; null = pull selecionado
  const [summary, setSummary] = useState<string | null>(NIGHT);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  // sem relatório aberto, 'analysis' mostra a lista de logs (tela inicial)
  const [page, setPage] = useState<Page>(() => (readOnly ? (viewerStartsOnTier() ? 'tier' : 'home') : demoTrends ? 'trends' : demoSettings || settingsLink() ? 'settings' : 'analysis'));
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
  const [sidebarOpen, setSidebarOpen] = useState(savedSidebarOpen);
  // corte da análise na tela; a preferência (para logs novos) fica salva à parte
  const [deathCutoff, setDeathCutoff] = useState(savedDeathCutoff);
  const cutoffTimer = useRef<number | undefined>(undefined);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [wclCode, setWclCode] = useState<string | null>(null);
  const [videos, setVideos] = useState<Map<number, WcrVideo[]>>(new Map());
  const updater = useUpdater();
  // pull que acabou de ser analisado no modo ao vivo (aviso no canto)
  const [liveToast, setLiveToast] = useState<{ pull: Pull; discord: string | null } | null>(null);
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
  // dev no navegador: ?demoLive=1 mostra o botão e o aviso do modo ao vivo (só visual)
  useEffect(() => {
    if (demoLive && report && !liveToast) setLiveToast({ pull: report.pulls[report.pulls.length - 1], discord: messagesOf(appMsg).sentToDiscord });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report]);

  /** Nova análise do modo ao vivo: atualiza a tela e, se o usuário acompanha o último pull, abre o novo. */
  function onLiveReport(r: LogReport, fresh: Pull[]) {
    const sameFile = report != null && sameLog(report.file, r.file);
    const lastId = report?.pulls[report.pulls.length - 1]?.id;
    const following = page !== 'settings' && page !== 'donate' && (!sameFile || summary === NIGHT || page === 'browse' || selected === lastId);
    if (sameFile) setReport(withUnifiedGuids(r));
    else showReport(r);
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
    trackNight(r.pulls);
    postToDiscord(freshRaid, r.pulls);
    // o pull novo vai sozinho para o site da guilda (docs/designs/guild-live-publish.md); ele sai do
    // histórico: sem salvar, iria a versão anterior da noite
    if (!r.saveError) void publishLive(r);
  }

  /** Envia os pulls novos para o Discord, conforme a configuração (wipes e/ou kills). */
  /** Pulls novos no Discord, como imagem: wipe = motivo do wipe; kill = resumo do boss. */
  async function postToDiscord(fresh: Pull[], all: Pull[]) {
    const cfg = await discordGetConfig().catch(() => null);
    if (!cfg?.webhook || cfg.auto === false) return;
    for (const p of fresh) {
      if (p.success ? !cfg.onKill : !cfg.onWipe) continue;
      try {
        await postPullImage(p, all);
        setLiveToast((t) => (t && t.pull.startMs === p.startMs ? { ...t, discord: messagesOf(appMsg).sentToDiscord } : t));
      } catch (e) {
        setLiveToast((t) => (t && t.pull.startMs === p.startMs ? { ...t, discord: `Discord: ${e}` } : t));
      }
    }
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
  const viewerState = useRef({ report, openEntry, page, summary, selected });
  viewerState.current = { report, openEntry, page, summary, selected };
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
        const following = v.page !== 'trends' && v.page !== 'tier' && v.page !== 'donate' && (v.summary === NIGHT || v.selected === lastId || !open);
        const newest = [...h].sort((a, b) => b.savedAt - a.savedAt)[0];
        const current = open ? h.find((x) => sameLog(x.logPath, open.file)) : undefined;
        if (newest && (!open || (following && newest !== current && newest.savedAt > (shownSavedAt.current ?? 0)))) {
          await v.openEntry(newest);
        } else if (open && current && shownSavedAt.current != null && current.savedAt > shownSavedAt.current) {
          const r = await historyLoad(current.id).catch(() => null);
          if (alive && r) {
            shownSavedAt.current = current.savedAt;
            const known = new Set(open.pulls.map((p) => p.startMs));
            const fresh = raidOnly(r.pulls.filter((p) => !known.has(p.startMs)));
            setReport(withUnifiedGuids(r));
            const pull = fresh[fresh.length - 1];
            if (pull) {
              // no início, quem acompanha o try novo é a própria página (ViewerHome)
              if (following && v.page !== 'home') {
                setSelected(pull.id);
                setSummary(null);
                setPage('analysis');
              }
              if (v.page !== 'home') setLiveToast({ pull, discord: null });
            }
          }
        }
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

  function toggleSidebar() {
    const next = !sidebarOpen;
    setSidebarOpen(next);
    ls.setBool(KEYS.sidebarOpen, next);
  }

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
    try {
      const r = await analyzeLog(path, cutoff, (progress) => setStatus({ kind: 'loading', progress, path }));
      rememberFile(path);
      // noite completada com o Warcraft Logs: a análise só do log do PC fica redundante no histórico
      // (se a nova não foi salva, a antiga é a única que existe)
      if (!r.saveError) for (const e of history.filter((h) => r.localLogs?.some((l) => sameLog(h.logPath, l)))) await historyDelete(e.id).catch(() => {});
      if (keepView) setReport(withUnifiedGuids(r));
      else showReport(r);
      setPage('analysis');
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

  function showReport(r: LogReport) {
    setReport(withUnifiedGuids(r));
    setDeathCutoff(r.deathCutoff);
    // abre no último wipe (normalmente o que a raid quer ver)
    const raid = raidOnly(r.pulls);
    const pool = raid.length ? raid : r.pulls;
    const lastWipe = [...pool].reverse().find((p) => !p.success) ?? pool[pool.length - 1];
    setSelected(lastWipe?.id ?? null);
    setSummary(NIGHT); // abre no resumo da noite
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

  async function openEntry(e: HistoryEntry) {
    // link de visualização: no início (ou no Tier), trocar de noite continua lá
    setPage((pg) => (pg === 'home' || (readOnly && pg === 'tier') ? pg : 'analysis'));
    if (report && sameLog(e.logPath, report.file)) {
      setSummary(NIGHT);
      return;
    }
    if (!hasBackend) return; // navegador: o histórico de exemplo é só visual
    try {
      showReport(await historyLoad(e.id));
      shownSavedAt.current = e.savedAt;
      setStatus({ kind: 'idle' });
    } catch (err) {
      setStatus({ kind: 'error', message: String(err) });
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
  const linkedFight = useRef<number | null>(null);
  useEffect(() => {
    if (!canEdit) return;
    const params = new URLSearchParams(window.location.search);
    const code = parseWclCode(params.get('report') ?? '');
    if (!code) return;
    linkedFight.current = Number(params.get('fight')) || null;
    void analyzePath(WCL_SOURCE + code);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const fight = linkedFight.current;
    if (!report || fight == null) return;
    linkedFight.current = null;
    const p = report.pulls.find((x) => x.logOffset === fight);
    if (p) {
      setPage('analysis');
      setSelected(p.id);
      setSummary(null);
    }
  }, [report]);

  const selectPull = (id: number, tab?: PullTab) => {
    setHomePullId(id);
    setPage('analysis');
    setSelected(id);
    setSummary(null);
    if (tab) setPullTabReq((prev) => ({ tab, n: (prev?.n ?? 0) + 1 }));
  };
  const backToHome = () => {
    if (selected != null) setHomePullId(selected);
    setPage('home');
  };
  // nível, apelido e escondidas de cada mecânica (lib/mechanicView): só na tela, nada muda no histórico
  const pulls = useViewedPulls(report?.pulls ?? NO_PULLS);
  const pull = useViewedPull(useMemo(() => report?.pulls.find((p) => p.id === selected) ?? null, [report, selected]));
  const entry = report ? history.find((e) => sameLog(e.logPath, report.file)) : undefined;
  // análise do histórico cujo log sumiu: dá para ver, mas não para reanalisar
  const logMissing = entry != null && !entry.logExists;

  const browsing = page === 'browse' || (page === 'analysis' && !report);
  const solo = useMode() === 'solo';
  const classes = useMemo(() => playerClasses(report?.pulls ?? []), [report]);
  return (
    <SetupContext.Provider value={{ status: setup.status, reload: setup.reload, openSettings }}>
    <PlayerClassesContext.Provider value={classes}>
    <div className={`app${readOnly ? ' is-viewer' : ''}`} key={locale}>
      <Header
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

      <div className="layout">
        {sidebarOpen ? (
          <Sidebar
            onCollapse={toggleSidebar}
            history={history}
            report={report}
            busy={status.kind === 'loading'}
            onNew={() => setPage('browse')}
            page={browsing ? 'browse' : page}
            onTrends={() => setPage('trends')}
            onTier={solo ? undefined : () => setPage('tier')}
            onHome={readOnly ? () => setPage('home') : undefined}
            onSettings={() => openSettings()}
            onDonate={() => setPage('donate')}
            appVersion={updater.version}
            updateState={updateState}
            onCheckUpdates={() => updater.checkNow(true)}
            onOpenJson={showReport}
            onOpenEntry={openEntry}
            onTogglePin={togglePin}
            onDelete={deleteEntry}
            onDeleteUnpinned={deleteUnpinned}
            pulls={pulls}
            selected={selected}
            onSelect={selectPull}
            // fora da análise (evolução, configurações) nenhum pull ou resumo fica destacado
            summary={page === 'analysis' ? summary : ''}
            onSummary={(k) => {
              setPage('analysis');
              setSummary(k);
            }}
          />
        ) : (
          <SidebarRail
            history={history}
            report={report}
            page={browsing ? 'browse' : page}
            onNew={() => setPage('browse')}
            onTrends={() => setPage('trends')}
            onTier={solo ? undefined : () => setPage('tier')}
            onHome={readOnly ? () => setPage('home') : undefined}
            onSettings={() => openSettings()}
            onDonate={() => setPage('donate')}
            onOpenEntry={openEntry}
            onExpand={toggleSidebar}
          />
        )}
        <main className="content" key={prefsVersion}>
          {page === 'home' && readOnly ? (
            report ? (
              <ViewerHome pulls={pulls} live={hostLive} initialPullId={homePullId} onOpenPull={selectPull} />
            ) : (
              <ViewerEmpty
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
              live={live.status.active}
              initialTab={pullTabReq}
              onBackToHome={readOnly ? backToHome : undefined}
            />
          ) : (
            <p className="muted">{messagesOf(appMsg).noPulls}</p>
          )}
          {liveToast && (
            <LiveToast
              pull={liveToast.pull}
              discord={liveToast.discord}
              onOpen={() => {
                const p = report?.pulls.find((x) => x.startMs === liveToast.pull.startMs);
                if (p) selectPull(p.id);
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
  hasHistory,
  down,
  onAuthenticated,
}: {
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
      <p className="muted small" role="status">{down?.message ?? (hasHistory ? t.pickNight : viewerGuild ? tg.noNights : t.empty)}</p>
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
