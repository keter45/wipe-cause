import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, RefreshCw, Trash2 } from 'lucide-react';
import { useMessages } from '../../i18n';
import { guildMsg } from '../../lib/guild.i18n';
import { defaultGuild, ensureSession, guildDeleteNight, guildLink, guildNewKey, guildStatus, type GuildInfo, type GuildSession, type GuildStatus } from '../../lib/guild';
import { copyText } from '../../lib/share';
import { inDesktop, openExternal } from '../../lib/api';
import { BossIcon } from '../Names';
import { GuildBulkPublish } from './GuildBulkPublish';
import { setAutoLive, useGuildAutoLive } from '../../lib/guildLive';

const dateOf = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: '2-digit', month: '2-digit', year: '2-digit' }) : '');

/** Configurações → Guilda: o link da guilda, a troca da chave (oficiais) e as noites publicadas. */
export function GuildForm({ loggedIn, onCount }: { loggedIn: boolean; onCount?: (n: number | null) => void }) {
  const t = useMessages(guildMsg);
  const [session, setSession] = useState<GuildSession | null>(null);
  const [guild, setGuild] = useState<GuildInfo | null>(null);
  const [st, setSt] = useState<GuildStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const autoLive = useGuildAutoLive();

  useEffect(() => {
    if (!loggedIn) return;
    ensureSession()
      .then((s) => {
        setSession(s);
        setGuild(defaultGuild(s));
      })
      .catch((e) => setError(String(e)));
  }, [loggedIn]);

  const reload = (g = guild) => {
    if (!g) return;
    setError(null);
    guildStatus(g.id)
      .then((s) => {
        setSt(s);
        onCount?.(s.nights.length);
      })
      .catch((e) => setError(String(e)));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => reload(), [guild?.id]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!loggedIn) return <p className="small muted">{t.loginFirst}</p>;
  if (session && !session.guilds.length) return <p className="small bad">{t.noGuild}</p>;

  const link = guild && st?.key ? guildLink(guild.id, st.key) : null;
  const open = () => link && (inDesktop ? openExternal(link) : window.open(link, '_blank', 'noopener'));

  return (
    <div className="guild-form">
      {session && session.guilds.length > 1 && (
        <label className="guild-pick">
          <span className="small muted">{t.guild}</span>
          <select className="select" value={guild?.id ?? ''} onChange={(e) => setGuild(session.guilds.find((g) => g.id === Number(e.target.value)) ?? null)}>
            {session.guilds.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name} · {g.serverName}
              </option>
            ))}
          </select>
        </label>
      )}

      <section className="set-sub">
        <h4>{t.link}</h4>
        {link ? (
          <>
            <div className="guild-link">
              <input className="text-input" readOnly value={link} onFocus={(e) => e.target.select()} aria-label={t.link} />
              <button className="btn sm" onClick={async () => setCopied(await copyText(link))}>
                {copied ? <Check size={14} strokeWidth={2} aria-hidden /> : <Copy size={14} strokeWidth={1.5} aria-hidden />} {copied ? t.copied : t.copyLink}
              </button>
              <button className="btn ghost sm" onClick={open} title={t.open} aria-label={t.open}>
                <ExternalLink size={14} strokeWidth={1.5} aria-hidden />
              </button>
            </div>
            <p className="small muted">{t.linkHint}</p>
            <div className="set-actions left">
              <button
                className="btn ghost sm"
                disabled={busy || !st?.admin}
                onClick={() => window.confirm(t.newLinkConfirm) && void run(() => guildNewKey(guild!.id))}
              >
                <RefreshCw size={14} strokeWidth={1.5} aria-hidden /> {t.newLink}
              </button>
              {!st?.admin && <span className="small muted">{t.newLinkAdmin}</span>}
            </div>
          </>
        ) : (
          <p className="small muted">{st ? t.noLinkYet : '…'}</p>
        )}
      </section>

      {inDesktop && (
        <section className="set-sub">
          {/* interruptor: vale na hora, como os envios do Discord */}
          <label className="auto-live small">
            <span className="switch">
              <input type="checkbox" checked={autoLive} onChange={(e) => setAutoLive(e.target.checked)} />
              <span aria-hidden />
            </span>
            <strong>{t.autoLive}</strong>
          </label>
          <p className="small muted">{t.autoLiveHint}</p>
        </section>
      )}

      {st && guild && (
        <section className="set-sub">
          <GuildBulkPublish guild={guild} published={st.nights} onDone={() => reload()} />
        </section>
      )}

      {st && st.nights.length > 0 && (
        <section className="set-sub">
          <h4>
            {t.nights}
            <span className="guild-usage" title={t.usage(st.used, st.quota)}>
              <span className="guild-usage-bar" aria-hidden>
                <span style={{ width: `${Math.min(100, (st.used / Math.max(1, st.quota)) * 100)}%` }} />
              </span>
              <span className="muted small tabular">{t.usage(st.used, st.quota)}</span>
            </span>
          </h4>
          <ul className="guild-nights">
            {st.nights.map((n) => (
              <li key={n.id}>
                {n.encounterId ? <BossIcon encounterId={n.encounterId} size={20} /> : null}
                <span className="grow">
                  <strong>{n.title}</strong>{' '}
                  <span className="muted small tabular">
                    {dateOf(n.raidStartMs)} · {t.by(n.publishedBy)} · {t.size(n.size)}
                  </span>
                </span>
                {(st.admin || n.publisherId === st.user) && (
                  <button className="btn ghost sm" disabled={busy} onClick={() => window.confirm(t.removeConfirm) && void run(() => guildDeleteNight(guild!.id, n.id))}>
                    <Trash2 size={14} strokeWidth={1.5} aria-hidden /> {t.remove}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {error && <p className="small bad">{error}</p>}
    </div>
  );
}
