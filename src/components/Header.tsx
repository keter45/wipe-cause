import { useEffect, useState } from 'react';
import { ChevronDown, CircleAlert, Crosshair, Eye, ExternalLink, Link2, Menu, MessageSquare, MessageSquareOff, RotateCw, Unlink, User, Users, Video, X } from 'lucide-react';
import type { NavDrawer } from '../lib/navDrawer';
import { GuildBadge, GuildPublishButton } from './GuildPublish';
import { inWeb, viewerGuild } from '../lib/backend';
import { fullAppUrl, type ActiveGuildLink } from '../lib/guildAutoLink';
import { guildMsg } from '../lib/guild.i18n';
import type { LogReport, Pull } from '../types';
import { canEdit, discordSetConfig, hasBackend, migrateWcrDir, openExternal, sameLog, savedWclAuto, savedWclLink, saveWclAuto, saveWclLink, sourceName, wcrCloudVideos, wcrVideos, type HistoryEntry, type LiveStatus, type WcrScan, type WcrVideo, inDesktop, readOnly } from '../lib/api';
import { viewerMsg } from '../lib/viewer.i18n';
import { reportCode } from '../lib/wcl';
import { findNightReport } from '../lib/guildNights';
import { logTitle, mainEncounterId } from '../lib/format';
import { isPtr } from '../lib/raids';
import { tierScopeMsg } from '../lib/tierScope';
import { TierStatusBadge } from './TierPicker';
import { BossName } from './Names';
import { matchVideos } from '../lib/wcr';
import { Popover } from './Popover';
import { LiveBadge, LiveButton } from './LiveControls';
import { CutoffStepper } from './CutoffStepper';
import { useSetup } from '../lib/setup';
import { leaveDiscord, useTurns } from '../lib/raidTurn';
import { setMode, useMode } from '../lib/mode';
import { useMessages } from '../i18n';
import { headerMsg } from './Header.i18n';
import { Hint } from './ui/Hint';

/** Tamanho e traço dos ícones ao lado de texto regular. */
const ICON = { size: 16, strokeWidth: 1.5, 'aria-hidden': true } as const;

interface Props {
  /** telas estreitas: o botão que abre a lateral */
  nav?: NavDrawer;
  /** link de visualização: a marca leva ao início (no celular é a única navegação) */
  onHome?: () => void;
  report: LogReport | null;
  busy: boolean;
  deathCutoff: number;
  /** false quando o log original não existe mais (análise vinda do histórico) */
  canReanalyze: boolean;
  onCutoff: (n: number) => void;
  onReanalyze: () => void;
  onWcl: (code: string | null) => void;
  onVideos: (videos: Map<number, WcrVideo[]>) => void;
  live: LiveStatus;
  /** mostrar o botão "Ao vivo" (só no app; no navegador, com ?demoLive=1) */
  showLive: boolean;
  liveError: string | null;
  onLiveStart: () => void;
  onLiveStop: () => void;
  /** análises salvas: o chip do log abre a lista para trocar de noite */
  history?: HistoryEntry[];
  onOpenEntry?: (e: HistoryEntry) => void;
  /** "Escolher outra noite": a lista de logs */
  onBrowse?: () => void;
  /** link ativo da guilda detectado pelo login do WCL */
  guildLink?: ActiveGuildLink | null;
  /** abre o link ativo da guilda no modo só para ver */
  onOpenGuildView?: () => void;
}

/**
 * Topo do app em grupos: marca · log aberto (e ações do arquivo) · análise (corte de mortes)
 * · desta noite (ao vivo, report do Warcraft Logs, vídeos). O setup das integrações fica na
 * página de Configurações.
 */
export function Header(props: Props) {
  const { report } = props;
  const t = useMessages(headerMsg);
  const v = useMessages(viewerMsg);
  const g = useMessages(guildMsg);
  return (
    <header className="topbar">
      {props.nav && (
        <button ref={props.nav.button} className="icon-btn nav-toggle" aria-expanded={props.nav.open} aria-controls="sidebar" aria-label={props.nav.open ? t.closeNav : t.openNav} onClick={props.nav.toggle}>
          {props.nav.open ? <X size={20} strokeWidth={1.75} aria-hidden /> : <Menu size={20} strokeWidth={1.75} aria-hidden />}
        </button>
      )}
      {props.onHome ? (
        <button className="brand brand-home" title={v.home} aria-label={v.home} onClick={props.onHome}>
          <Crosshair size={18} strokeWidth={2} className="brand-mark" aria-hidden />
          <span className="brand-name">Wipe Cause</span>
        </button>
      ) : (
        <div className="brand" title="Wipe Cause">
          <Crosshair size={18} strokeWidth={2} className="brand-mark" aria-hidden />
          <span className="brand-name">Wipe Cause</span>
        </div>
      )}
      <ModeSwitch />
      {readOnly && (viewerGuild ? <GuildBadge /> : <ViewOnlyBadge />)}
      {readOnly && viewerGuild && inWeb && (
        <a className="btn ghost sm" href={fullAppUrl()} title={g.analyzeOwnTitle}>
          {g.analyzeOwn}
        </a>
      )}

      <LogGroup {...props} />

      <span className="topbar-spacer" />
      {report && !readOnly && (
        <>
          <CutoffStepper
            value={hasBackend ? props.deathCutoff : report.deathCutoff}
            disabled={!hasBackend || props.busy || !props.canReanalyze}
            title={!props.canReanalyze ? t.cutoffMissingLog : hasBackend ? t.cutoffHint : t.cutoffBrowser}
            onChange={props.onCutoff}
          />
          <span className="topbar-divider" aria-hidden />
        </>
      )}
      <div className="topbar-group" aria-label={t.tonight}>
        {readOnly && <LiveBadge status={props.live} />}
        {!readOnly && props.guildLink && props.onOpenGuildView && (
          <button
            className="btn ghost"
            onClick={props.onOpenGuildView}
            title={g.openViewOnlyTitle(props.guildLink.guildName, props.guildLink.nightsCount)}
          >
            <Eye {...ICON} />
            <span className="topbar-label">{g.viewOnlyPill}</span>
            <span className="status-dot on" aria-hidden />
          </button>
        )}
        {props.showLive && <LiveButton status={props.live} error={props.liveError} onStart={props.onLiveStart} onStop={props.onLiveStop} />}
        {inDesktop && <DiscordAutoButton />}
        {report && !readOnly && <WclButton logFile={report.file} pulls={report.pulls} onWcl={props.onWcl} />}
        {report && !readOnly && hasBackend && <GuildPublishButton report={report} history={props.history ?? []} liveNight={props.live.active && !!props.live.file && sameLog(report.file, props.live.file)} />}
        {report && (canEdit || !!viewerGuild) && <VideosButton pulls={report.pulls} onVideos={props.onVideos} />}
      </div>
    </header>
  );
}

/**
 * Chave geral do envio automático ao Discord (wipes, kills e resumo da noite no ao vivo). Só
 * aparece com o webhook configurado; o que vai em cada caso fica nas Configurações.
 */
function DiscordAutoButton() {
  const { status, reload } = useSetup();
  const t = useMessages(headerMsg);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { discord } = useTurns();
  const cfg = status?.discord;
  if (!cfg?.webhook) return null;
  const on = cfg.auto !== false;
  // com mais gente no ao vivo, só um app manda para o canal (docs/designs/raid-turn.md)
  const other = on && discord.role === 'reserve' ? discord.by : null;
  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      await discordSetConfig({ ...cfg!, auto: !on });
      await reload();
      // pausou: quem está de reserva assume já
      if (on) void leaveDiscord();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const Icon = on ? MessageSquare : MessageSquareOff;
  return (
    <button
      className={`btn ghost discord-auto ${on ? 'on' : 'off'}`}
      aria-pressed={on}
      aria-label={t.discordAria}
      disabled={busy}
      onClick={toggle}
      title={
        error ??
        (other ? t.otherSendsTitle(other) : on ? t.discordOn : t.discordOff)
      }
    >
      <Icon {...ICON} /> <span className="topbar-label">Discord</span> <span className="small live-state">{error ? t.error : other ? t.otherSends(other) : on ? t.automatic : t.paused}</span>
    </button>
  );
}

/** Link de visualização: avisa que as análises são de outra pessoa e que nada muda daqui. */
function ViewOnlyBadge() {
  const t = useMessages(viewerMsg);
  return (
    <span className="set-chip view-only" title={t.badgeTitle}>
      <Eye size={14} strokeWidth={1.5} aria-hidden /> {t.badge}
    </span>
  );
}

/** Guilda (por que a raid wipou) ou Solo (como você pode melhorar): muda o foco do app inteiro. */
function ModeSwitch() {
  const mode = useMode();
  const t = useMessages(headerMsg);
  return (
    <div className="segmented sm mode-switch" role="radiogroup" aria-label={t.focusAria}>
      <button
        role="radio"
        aria-checked={mode === 'guild'}
        className={mode === 'guild' ? 'active' : ''}
        onClick={() => setMode('guild')}
        title={t.guildTitle}
        aria-label={t.guild}
      >
        <Users size={14} strokeWidth={1.5} aria-hidden /> <span className="mode-label">{t.guild}</span>
      </button>
      <button
        role="radio"
        aria-checked={mode === 'solo'}
        className={mode === 'solo' ? 'active' : ''}
        onClick={() => setMode('solo')}
        title={t.soloTitle}
        aria-label={t.solo}
      >
        <User size={14} strokeWidth={1.5} aria-hidden /> <span className="mode-label">{t.solo}</span>
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Log aberto

function LogGroup({ report, busy, onReanalyze, canReanalyze, history, onOpenEntry, onBrowse }: Props) {
  const t = useMessages(headerMsg);
  const tierText = useMessages(tierScopeMsg);
  const [open, setOpen] = useState(false);
  if (!report) return null;

  const fileName = sourceName(report.file);
  const short = report.ignoredShortPulls;
  const meta = readOnly
    ? t.pulls(report.pulls.length)
    : [
        t.pulls(report.pulls.length),
        short > 0 ? t.shortIgnored(short) : null,
        fileName + (report.localLogs?.length ? t.sources(report.pulls.length - (report.wclPulls ?? 0), report.wclPulls ?? 0) : ''),
      ]
        .filter(Boolean)
        .join(' · ');
  // o chip corta o texto: o tooltip mostra tudo, com o caminho do log
  // noite do PTR: algum pull de raide antes do lançamento da raide dele (docs/designs/raid-tiers.md)
  const ptrNight = report.pulls.some((p) => isPtr(p.encounterId, p.startMs));
  const full = [`${logTitle(report.pulls)} · ${meta}`, report.file, ...(report.localLogs ?? [])].join('\n');
  const chipBody = (
    <>
      <div className="log-chip-text">
        <span className="log-title">
          <BossName encounterId={mainEncounterId(report.pulls)} name={logTitle(report.pulls)} size={18} />
        </span>
        <span className="log-meta">{meta}</span>
      </div>
      {ptrNight && (
        <span title={tierText.ptrNight}>
          <TierStatusBadge status="ptr" />
        </span>
      )}
      {!report.advancedLogging && (
        <span className="warn-pill" title={t.advancedOffTitle}>
          <CircleAlert size={14} strokeWidth={2} aria-hidden /> {t.advancedOff}
        </span>
      )}
    </>
  );
  // com o histórico, o chip abre a lista das noites salvas (trocar de noite sem ir à barra lateral)
  const pickable = history && onOpenEntry;
  return (
    <div className="topbar-group log-group">
      {pickable ? (
        <Popover
          open={open}
          onClose={() => setOpen(false)}
          label={t.nights}
          trigger={
            <button className={`log-chip pick ${open ? 'pressed' : ''}`} title={full} onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu">
              {chipBody}
              <ChevronDown size={14} strokeWidth={1.5} className={`chev-down ${open ? 'open' : ''}`} aria-hidden />
            </button>
          }
        >
          <div className="night-menu" role="menu" aria-label={t.nights}>
            {history.slice(0, 12).map((e) => (
              <button
                key={e.id}
                role="menuitem"
                className={sameLog(e.logPath, report.file) ? 'active' : ''}
                onClick={() => {
                  setOpen(false);
                  onOpenEntry(e);
                }}
              >
                <BossName encounterId={e.encounterId} name={e.title} size={16} />
                <span className="muted small">{t.pulls(e.pulls)}</span>
              </button>
            ))}
            {onBrowse && (
              <button
                role="menuitem"
                className="night-menu-more"
                onClick={() => {
                  setOpen(false);
                  onBrowse();
                }}
              >
                {t.otherNight}
              </button>
            )}
          </div>
        </Popover>
      ) : (
        <div className="log-chip" title={full}>
          {chipBody}
        </div>
      )}
      {hasBackend && canReanalyze && (
        <button className="icon-btn" onClick={onReanalyze} disabled={busy} title={t.reanalyze}>
          <RotateCw {...ICON} />
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Warcraft Logs: link do report da noite

function WclButton({ logFile, pulls, onWcl }: { logFile: string; pulls: Pull[]; onWcl: (code: string | null) => void }) {
  const t = useMessages(headerMsg);
  const { status } = useSetup();
  const [input, setInput] = useState(() => savedWclLink(logFile));
  const [auto, setAuto] = useState(() => savedWclAuto(logFile));
  const [searching, setSearching] = useState(false);
  const [open, setOpen] = useState(false);
  const code = reportCode(input);
  const canSearch = hasBackend && !!status?.wcl?.configured;
  // ao vivo: o report da noite pode ainda não existir no começo; procura de novo a cada pull novo
  const raidPulls = pulls.filter((p) => !p.dungeon).length;

  // outro log: recupera o link salvo para ele; sem link, procura o report da noite no Warcraft
  // Logs pelo horário dos pulls (nas guildas do login e nos reports que o próprio usuário subiu)
  useEffect(() => {
    const saved = savedWclLink(logFile);
    setInput(saved);
    setAuto(savedWclAuto(logFile));
    onWcl(reportCode(saved));
    if (saved || !canSearch || savedWclAuto(logFile) === 'off') return;
    let alive = true;
    setSearching(true);
    findNightReport(pulls, status?.wcl?.user ?? null)
      .then((found) => {
        if (!alive || !found || savedWclLink(logFile)) return;
        const url = `https://www.warcraftlogs.com/reports/${found.report.code}`;
        const info = { owner: found.report.owner, matched: found.matched };
        saveWclLink(logFile, url);
        saveWclAuto(logFile, info);
        setInput(url);
        setAuto(info);
        onWcl(found.report.code);
      })
      .catch(() => {})
      .finally(() => alive && setSearching(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [logFile, canSearch, raidPulls]);

  function change(value: string) {
    setInput(value);
    saveWclLink(logFile, value);
    // colado à mão: vale o do usuário; tirado: não procura de novo
    const next = value ? null : 'off';
    saveWclAuto(logFile, next);
    setAuto(next);
    onWcl(reportCode(value));
  }

  return (
    <Popover
      open={open}
      onClose={() => setOpen(false)}
      label={t.wclPopover}
      trigger={
        <button className={`btn ghost ${open ? 'pressed' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Warcraft Logs" title={t.wclTitle}>
          <Link2 {...ICON} />
          <span className="topbar-label">Warcraft Logs</span>
          <span className={`status-dot ${code ? 'on' : ''}`} aria-label={code ? t.reportOn : t.noReport} />
        </button>
      }
    >
      <h4>{t.reportTitle} <Hint>{t.reportHint}</Hint></h4>
      {searching && !input && <p className="muted small">{t.searchingReport}</p>}
      {input && auto && auto !== 'off' && <p className="small ok-text">{t.autoFound(auto.owner, auto.matched)}</p>}
      <input
        className="text-input"
        autoFocus
        placeholder="https://www.warcraftlogs.com/reports/…"
        value={input}
        onChange={(e) => change(e.target.value)}
      />
      <div className="popover-footer">
        {input ? (
          <span className={`small ${code ? 'muted' : 'bad'}`}>{code ? t.report(code) : t.invalidLink}</span>
        ) : (
          <span className="small muted">{t.noReportLinked}</span>
        )}
        <span className="topbar-spacer" />
        {input && (
          <button className="btn ghost sm" onClick={() => change('')}>
            <Unlink size={14} strokeWidth={1.5} aria-hidden /> {t.remove}
          </button>
        )}
        {code && (
          <button className="btn sm" onClick={() => openExternal(`https://www.warcraftlogs.com/reports/${code}`)}>
            {t.open} <ExternalLink size={14} strokeWidth={1.5} aria-hidden />
          </button>
        )}
      </div>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
// Warcraft Recorder: vídeos locais

function VideosButton({ pulls, onVideos }: { pulls: Pull[]; onVideos: (videos: Map<number, WcrVideo[]>) => void }) {
  const { status, openSettings } = useSetup();
  const t = useMessages(headerMsg);
  const [scan, setScan] = useState<WcrScan | null>(null);
  const [count, setCount] = useState(0);
  const [cloud, setCloud] = useState(0);

  // relê quando a pasta ou a conta da nuvem mudam nas Configurações
  useEffect(() => {
    let alive = true;
    Promise.all([migrateWcrDir().then(wcrVideos), wcrCloudVideos().catch(() => [] as WcrVideo[])])
      .then(([s, fromCloud]) => {
        if (!alive) return;
        setScan(s);
        const m = matchVideos(pulls, [...s.videos, ...fromCloud]);
        setCount(m.size);
        setCloud([...m.values()].reduce((n, povs) => n + povs.filter((v) => v.cloud).length, 0));
        onVideos(m);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pulls, status?.wcrDir, status?.wcrDirNeedsPermission, status?.wcrCloud?.configured, status?.wcrCloud?.guild]);

  const ok = (scan?.dir && !scan.warning && !scan.needsPermission) || status?.wcrCloud?.configured;
  if (readOnly) {
    if (!ok && count === 0) return null;
    return (
      <span className="set-chip" title={t.videosOk(count, pulls.length, cloud, scan?.needsPermission ? null : (scan?.dir ?? null))}>
        <Video size={14} strokeWidth={1.5} aria-hidden />
        <span className="topbar-label">{t.videos}</span>
        <span className="count-badge tabular">
          {count}/{pulls.length}
        </span>
      </span>
    );
  }
  return (
    <button
      className="btn ghost"
      aria-label={t.videosAria}
      onClick={() => openSettings('videos')}
      title={
        scan?.warning ??
        (ok
          ? t.videosOk(count, pulls.length, cloud, scan?.needsPermission ? null : (scan?.dir ?? null))
          : scan?.needsPermission
            ? t.videosAllow(scan.dir ?? '')
            : t.videosSetup)
      }
    >
      {scan?.warning ? <CircleAlert {...ICON} className="warn" /> : <Video {...ICON} />}
      <span className="topbar-label">{t.videos}</span>
      {ok ? (
        <span className="count-badge tabular">
          {count}/{pulls.length}
        </span>
      ) : (
        <span className="small muted">{scan?.warning ? t.check : scan?.needsPermission ? t.allow : t.configure}</span>
      )}
    </button>
  );
}
