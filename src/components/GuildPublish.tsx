import { useEffect, useState } from 'react';
import { Check, CircleAlert, Cloud, CloudOff, CloudUpload, Copy, Eye, LoaderCircle, Settings, Users, X } from 'lucide-react';
import { Popover } from './Popover';
import { useMessages } from '../i18n';
import { guildMsg } from '../lib/guild.i18n';
import { checkConflict, conflictOf, defaultGuild, ensureSession, guildLink, guildStatus, publishNight, type Conflict, type GuildInfo, type GuildSession, type PublishedNight, type PublishStep } from '../lib/guild';
import type { ActiveGuildLink } from '../lib/guildAutoLink';
import { liveDeclined, resolveLive, retryLive, useGuildAutoLive, useGuildLive, type GuildLiveState } from '../lib/guildLive';
import { sameLog, type HistoryEntry } from '../lib/api';
import { copyText } from '../lib/share';
import { useSetup } from '../lib/setup';
import { invoke, viewerGuild } from '../lib/backend';
import type { LogReport } from '../types';

const ICON = { size: 16, strokeWidth: 1.5, 'aria-hidden': true } as const;

const dateOf = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: '2-digit', month: '2-digit' });

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

/** Melhor try de uma versão: as kills, senão a fase e a vida do boss. */
const bestOf = (v: { kills: number | null; bestHp: number | null; bestPhase?: string | null }) =>
  v.kills ? '' : v.bestHp != null ? `${v.bestPhase ? `${v.bestPhase} ` : ''}${v.bestHp.toFixed(1)}%` : '';

/**
 * "Publicar para a guilda": a noite aberta, com os replays, vai para o site (docs/designs/guild-share.md).
 * Na noite do ao vivo, com o envio sozinho ligado, vira o indicador do envio; o botão volta no
 * conflito com a versão de outra pessoa (docs/designs/guild-live-publish.md).
 */
export function GuildPublishButton({ report, history, liveNight = false }: { report: LogReport; history: HistoryEntry[]; liveNight?: boolean }) {
  const t = useMessages(guildMsg);
  const { status, openSettings } = useSetup();
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState<GuildSession | null>(null);
  const [guild, setGuild] = useState<GuildInfo | null>(null);
  const [published, setPublished] = useState<PublishedNight | null>(null);
  const [step, setStep] = useState<PublishStep | null>(null);
  const [done, setDone] = useState<{ key: string; failed: number; covered?: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [found, setFound] = useState<Conflict | null>(null);
  const live = useGuildLive();
  const auto = useGuildAutoLive();

  const entry = history.find((e) => sameLog(e.logPath, report.file)) ?? null;
  const liveHere = live.state !== 'idle' && sameLog(live.file, report.file) ? live : null;
  const conflict = found ?? (liveHere?.state === 'conflict' ? liveHere.conflict : null);
  const loggedIn = !!status?.wcl?.user;
  const busy = step != null && !done && !error;

  // abriu: sessão do site (com o login do WCL) e se esta noite já está publicada
  useEffect(() => {
    if (!open || !loggedIn) return;
    let alive = true;
    setError(null);
    ensureSession()
      .then((s) => {
        if (!alive) return;
        setSession(s);
        setGuild((g) => g ?? defaultGuild(s));
      })
      .catch((e) => alive && setError(String(e)));
    return () => {
      alive = false;
    };
  }, [open, loggedIn]);

  useEffect(() => {
    if (!open || !guild || !entry) return;
    let alive = true;
    guildStatus(guild.id)
      .then((st) => {
        if (!alive) return;
        setPublished(st.nights.find((n) => n.id === entry.id && n.publisherId === st.user) ?? null);
      })
      .catch(() => alive && setPublished(null));
    void checkConflict(entry, report, guild.id)
      .then((c) => alive && setFound(c))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open, guild, entry?.id, done]);

  // trocou de noite ou fechou o painel: ao abrir de novo, mostra "Publicada em…" e o botão de republicar
  useEffect(() => {
    if (open) return;
    setDone(null);
    setStep(null);
    setError(null);
    setFound(null);
  }, [entry?.id, open]);

  async function publish(replace?: string) {
    if (!entry || !guild) return;
    setDone(null);
    setError(null);
    setCopied(false);
    try {
      const r = await publishNight(entry, guild, setStep, { replace });
      setDone({ key: r.key, failed: r.failedReplays, covered: r.covered });
      setFound(null);
      // substituiu (ou publicou a noite do ao vivo): o envio sozinho segue com os replays que estão no site
      if (replace || liveNight) resolveLive(entry.id, { replaced: r.onSite });
    } catch (e) {
      setStep(null);
      const c = conflictOf(e);
      if (c) setFound(c);
      else setError(String(e));
    }
  }

  /** Deixar a versão da outra pessoa: na noite do ao vivo, o envio sozinho para de tentar. */
  function keepTheirs() {
    if (entry) resolveLive(entry.id, 'kept');
    setFound(null);
    setOpen(false);
  }

  async function copy() {
    if (!done || !guild) return;
    setCopied(await copyText(guildLink(guild.id, done.key)));
  }

  if (liveNight && auto && loggedIn && !conflict && !(entry && liveDeclined(entry.id))) return <GuildLiveChip report={report} live={liveHere} />;

  const fraction = !step ? 0 : step.stage === 'replays' ? (step.total ? step.done / step.total : 1) * 0.5 : 0.5 + (step.total ? step.sent / step.total : 1) * 0.5;

  return (
    <Popover
      open={open}
      onClose={() => !busy && setOpen(false)}
      label={t.publish}
      trigger={
        <button className={`btn ghost ${open ? 'pressed' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-label={t.publish} title={t.publishTitle} disabled={!entry}>
          <CloudUpload {...ICON} />
          <span className="topbar-label wide-only">{t.publish}</span>
          <span className="topbar-label narrow-only">{t.publishShort}</span>
          <span className={`status-dot ${published || done ? 'on' : ''}`} aria-label={published || done ? t.published : undefined} />
        </button>
      }
    >
      <h4>{t.publish}</h4>
      {!loggedIn ? (
        <>
          <p className="small muted">{t.needLogin}</p>
          <div className="popover-footer">
            <span className="topbar-spacer" />
            <button className="btn sm" onClick={() => openSettings('wcl')}>
              <Settings size={14} strokeWidth={1.5} aria-hidden /> Warcraft Logs
            </button>
          </div>
        </>
      ) : session && !session.guilds.length ? (
        <p className="small bad">{t.noGuild}</p>
      ) : (
        <>
          <div className="guild-pick">
            <Users {...ICON} />
            {session && session.guilds.length > 1 ? (
              <select className="select" aria-label={t.guild} value={guild?.id ?? ''} disabled={busy} onChange={(e) => setGuild(session.guilds.find((g) => g.id === Number(e.target.value)) ?? null)}>
                {session.guilds.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} · {g.serverName}
                  </option>
                ))}
              </select>
            ) : (
              <span>
                <strong>{guild?.name ?? '…'}</strong> <span className="muted">{guild ? `${guild.serverName} · ${guild.region}` : ''}</span>
              </span>
            )}
          </div>
          {published && !done && !busy && !conflict && <p className="small muted">{t.publishedOn(dateOf(published.publishedAt), published.publishedBy)}</p>}
          {conflict && !done && !busy && entry && (
            <div className="guild-conflict">
              <p className="small">
                <CircleAlert size={14} strokeWidth={2} aria-hidden className="warn-icon" /> <strong>{t.conflictTitle}</strong>
              </p>
              <ul className="guild-versions">
                <li>
                  <span className="small muted">{t.theirs(conflict.by)}</span>
                  <strong className="tabular">{t.version(conflict.pulls, conflict.kills)}</strong>
                  <span className="small muted tabular">{bestOf(conflict)}</span>
                </li>
                <li>
                  <span className="small muted">{t.mine}</span>
                  <strong className="tabular">{t.version(entry.pulls, entry.kills)}</strong>
                  <span className="small muted tabular">{bestOf(entry)}</span>
                </li>
              </ul>
            </div>
          )}
          {step && !error && !done && (
            <div className="guild-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)}>
              <div className="guild-progress-bar" style={{ transform: `scaleX(${fraction})` }} />
              <span className="small tabular">{step.stage === 'replays' ? t.stepReplays(step.done, step.total) : t.stepUpload(step.sent, step.total)}</span>
            </div>
          )}
          {done && (
            <>
              <p className="small ok-text">
                <Check size={14} strokeWidth={2} aria-hidden /> {done.covered ? t.covered : t.done(guild?.name ?? '')}
              </p>
              {done.failed > 0 && <p className="small muted">{t.replaysFailed(done.failed)}</p>}
              <p className="small muted">{t.linkHint}</p>
            </>
          )}
          {error && <p className="small bad">{error}</p>}
          <div className="popover-footer">
            <span className="topbar-spacer" />
            {done ? (
              <button className="btn sm" onClick={copy}>
                {copied ? <Check size={14} strokeWidth={2} aria-hidden /> : <Copy size={14} strokeWidth={1.5} aria-hidden />} {copied ? t.copied : t.copyLink}
              </button>
            ) : conflict ? (
              <>
                <button className="btn sm ghost" onClick={keepTheirs} disabled={busy}>
                  {t.keepTheirs(conflict.by)}
                </button>
                <button className="btn sm primary" onClick={() => void publish(conflict.night)} disabled={busy || !guild || !entry}>
                  <CloudUpload size={14} strokeWidth={1.5} aria-hidden /> {t.replaceMine}
                </button>
              </>
            ) : (
              <button className="btn sm primary" onClick={() => void publish()} disabled={busy || !guild || !entry}>
                <CloudUpload size={14} strokeWidth={1.5} aria-hidden /> {published ? t.republish : t.publish}
              </button>
            )}
          </div>
        </>
      )}
    </Popover>
  );
}

/** Na noite do ao vivo: o estado do envio sozinho no lugar do botão (erro = tentar de novo). */
function GuildLiveChip({ report, live }: { report: LogReport; live: GuildLiveState | null }) {
  const t = useMessages(guildMsg);
  if (live?.state === 'error')
    return (
      <button className="btn ghost guild-live bad" title={live.error} onClick={() => void retryLive(report)}>
        <CloudOff {...ICON} />
        <span className="topbar-label">{t.liveFailed}</span> · {t.liveRetry}
      </button>
    );
  return (
    <span className="set-chip guild-live" role="status" title={t.liveTitle}>
      {live?.state === 'sending' ? <LoaderCircle size={14} strokeWidth={1.5} aria-hidden className="spin" /> : <Cloud size={14} strokeWidth={1.5} aria-hidden />}
      <span className="topbar-label">{live?.state === 'sending' ? t.liveSending : live?.state === 'sent' ? t.liveOn(timeOf(live.at)) : t.settingsTitle}</span>
    </span>
  );
}

/** Topo das noites da guilda (visitante): nome da guilda e realm no lugar do "Só para ver". */
export function GuildBadge() {
  const t = useMessages(guildMsg);
  const [info, setInfo] = useState<{ name: string; serverName: string; region: string } | null>(null);
  useEffect(() => {
    if (!viewerGuild) return;
    invoke<{ name: string; serverName: string; region: string }>('guild_info')
      .then(setInfo)
      .catch(() => {});
  }, []);
  return (
    <span className="set-chip view-only guild-badge" title={t.badgeTitle}>
      <Users size={14} strokeWidth={1.5} aria-hidden />
      {info ? (
        <>
          <strong>{info.name}</strong> <span className="muted">{info.serverName}</span>
        </>
      ) : (
        t.settingsTitle
      )}
    </span>
  );
}

/** Faixa discreta abaixo do topo avisando que a guilda tem link de visualização ativo. */
export function GuildLinkBanner({ link, onOpen, onDismiss }: { link: ActiveGuildLink; onOpen: () => void; onDismiss: () => void }) {
  const t = useMessages(guildMsg);
  return (
    <div className="guild-link-banner" role="status">
      <div className="guild-link-main">
        <span className="status-dot on" aria-hidden />
        <Eye size={15} strokeWidth={1.75} aria-hidden />
        <strong>{t.activeLinkTitle(link.guildName)}</strong>
        <span className="vh-meta-pill small muted tabular">{t.activeLinkNights(link.nightsCount)}</span>
      </div>
      <div className="guild-link-actions">
        <button className="btn primary sm" onClick={onOpen}>
          <Eye size={14} strokeWidth={1.75} aria-hidden /> {t.openViewOnly}
        </button>
        <button className="icon-btn sm" onClick={onDismiss} aria-label={t.dismissBanner} title={t.dismissBanner}>
          <X size={14} strokeWidth={1.5} aria-hidden />
        </button>
      </div>
    </div>
  );
}
