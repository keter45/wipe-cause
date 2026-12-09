import { useEffect, useState } from 'react';
import { Check, CloudUpload, Copy, Settings, Users } from 'lucide-react';
import { Popover } from './Popover';
import { useMessages } from '../i18n';
import { guildMsg } from '../lib/guild.i18n';
import { defaultGuild, ensureSession, guildLink, guildStatus, publishNight, type GuildInfo, type GuildSession, type PublishedNight, type PublishStep } from '../lib/guild';
import { sameLog, type HistoryEntry } from '../lib/api';
import { copyText } from '../lib/share';
import { useSetup } from '../lib/setup';
import { invoke, viewerGuild } from '../lib/backend';
import type { LogReport } from '../types';

const ICON = { size: 16, strokeWidth: 1.5, 'aria-hidden': true } as const;

const dateOf = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: '2-digit', month: '2-digit' });

/** "Publicar para a guilda": a noite aberta, com os replays, vai para o site (docs/designs/guild-share.md). */
export function GuildPublishButton({ report, history }: { report: LogReport; history: HistoryEntry[] }) {
  const t = useMessages(guildMsg);
  const { status, openSettings } = useSetup();
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState<GuildSession | null>(null);
  const [guild, setGuild] = useState<GuildInfo | null>(null);
  const [published, setPublished] = useState<PublishedNight | null>(null);
  const [step, setStep] = useState<PublishStep | null>(null);
  const [done, setDone] = useState<{ key: string; failed: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const entry = history.find((e) => sameLog(e.logPath, report.file)) ?? null;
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
      .then((st) => alive && setPublished(st.nights.find((n) => n.id === entry.id) ?? null))
      .catch(() => alive && setPublished(null));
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
  }, [entry?.id, open]);

  async function publish() {
    if (!entry || !guild) return;
    setDone(null);
    setError(null);
    setCopied(false);
    try {
      const r = await publishNight(entry, guild, setStep);
      setDone({ key: r.key, failed: r.failedReplays });
    } catch (e) {
      setError(String(e));
      setStep(null);
    }
  }

  async function copy() {
    if (!done || !guild) return;
    setCopied(await copyText(guildLink(guild.id, done.key)));
  }

  const fraction = !step ? 0 : step.stage === 'replays' ? (step.total ? step.done / step.total : 1) * 0.5 : 0.5 + (step.total ? step.sent / step.total : 1) * 0.5;

  return (
    <Popover
      open={open}
      onClose={() => !busy && setOpen(false)}
      label={t.publish}
      trigger={
        <button className={`btn ghost ${open ? 'pressed' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} title={t.publishTitle} disabled={!entry}>
          <CloudUpload {...ICON} />
          <span className="topbar-label">{t.settingsTitle}</span>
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
          {published && !done && !busy && <p className="small muted">{t.publishedOn(dateOf(published.publishedAt), published.publishedBy)}</p>}
          {step && !error && !done && (
            <div className="guild-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)}>
              <div className="guild-progress-bar" style={{ transform: `scaleX(${fraction})` }} />
              <span className="small tabular">{step.stage === 'replays' ? t.stepReplays(step.done, step.total) : t.stepUpload(step.sent, step.total)}</span>
            </div>
          )}
          {done && (
            <>
              <p className="small ok-text">
                <Check size={14} strokeWidth={2} aria-hidden /> {t.done(guild?.name ?? '')}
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
            ) : (
              <button className="btn sm primary" onClick={publish} disabled={busy || !guild || !entry}>
                <CloudUpload size={14} strokeWidth={1.5} aria-hidden /> {published ? t.republish : t.publish}
              </button>
            )}
          </div>
        </>
      )}
    </Popover>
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
