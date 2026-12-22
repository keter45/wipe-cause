import { useEffect, useState } from 'react';
import { Check, Cloud, Copy, ExternalLink, RefreshCw, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useMessages } from '../../i18n';
import { guildMsg } from '../../lib/guild.i18n';
import { defaultGuild, ensureSession, guildDeleteNight, guildLink, guildNewKey, guildSetWcrCloud, guildStatus, guildUsePrefs, type GuildInfo, type GuildSession, type GuildStatus } from '../../lib/guild';
import { wcrCloudMsg } from './WcrCloudForm.i18n';
import { copyText } from '../../lib/share';
import { inDesktop, openExternal } from '../../lib/api';
import { BossIcon } from '../Names';
import { GuildBulkPublish } from './GuildBulkPublish';
import { setAutoLive, useGuildAutoLive } from '../../lib/guildLive';
import { Bar } from '../ui/Bar';
import { countRuns, groupParts } from '../../lib/nightParts';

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
        onCount?.(countRuns(s.nights));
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
  const runs = groupParts(st?.nights ?? []);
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

      {st?.prefsBy && guild && (
        <section className="set-sub">
          <p className="guild-prefs small">
            <SlidersHorizontal size={14} strokeWidth={1.5} aria-hidden />
            <span className="grow">
              {t.prefsOf} <strong>{t.prefsFrom(st.prefsBy.name)}</strong>
            </span>
            {st.admin && (
              <button className="btn ghost sm" disabled={busy} onClick={() => void run(() => guildUsePrefs(guild.id))}>
                {t.prefsUse}
              </button>
            )}
          </p>
          <p className="small muted">{t.prefsHint}</p>
        </section>
      )}

      {st && guild && (
        <section className="set-sub">
          <GuildWcrCloudSection guild={guild} status={st} onSaved={() => reload()} />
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
              <Bar value={st.used} max={Math.max(1, st.quota)} className="guild-usage-bar" />
              <span className="muted small tabular">{t.usage(st.used, st.quota)}</span>
            </span>
          </h4>
          <ul className="guild-nights">
            {st.nights.map((n) => {
              const parts = runs.get(n.run ?? n.id) ?? [];
              return (
              <li key={n.id}>
                {n.encounterId ? <BossIcon encounterId={n.encounterId} size={20} /> : null}
                <span className="grow">
                  <strong>{n.title}</strong>{' '}
                  <span className="muted small tabular">
                    {dateOf(n.raidStartMs)}
                    {parts.length > 1 && ` · ${t.part(parts.indexOf(n) + 1, parts.length)}`} · {t.by(n.publishedBy)} · {t.size(n.size)}
                  </span>
                </span>
                {(st.admin || n.publisherId === st.user) && (
                  <button className="btn ghost sm" disabled={busy} onClick={() => window.confirm(parts.length > 1 ? t.removePartConfirm : t.removeConfirm) && void run(() => guildDeleteNight(guild!.id, n.id))}>
                    <Trash2 size={14} strokeWidth={1.5} aria-hidden /> {t.remove}
                  </button>
                )}
              </li>
              );
            })}
          </ul>
        </section>
      )}
      {error && <p className="small bad">{error}</p>}
    </div>
  );
}

function GuildWcrCloudSection({ guild, status, onSaved }: { guild: GuildInfo; status: GuildStatus; onSaved: () => void }) {
  const t = useMessages(guildMsg);
  const tc = useMessages(wcrCloudMsg);
  const current = status.wcrCloud ?? null;
  const [user, setUser] = useState(current?.user ?? '');
  const [pass, setPass] = useState('');
  const [wcrGuild, setWcrGuild] = useState(current?.guild ?? '');
  const [guilds, setGuilds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setUser(current?.user ?? '');
    setWcrGuild(current?.guild ?? '');
    setPass('');
    setGuilds([]);
    setMsg(null);
  }, [guild.id, current?.user, current?.guild]);

  async function save(next = { user, pass, wcrGuild }) {
    setBusy(true);
    setMsg(null);
    try {
      const res = await guildSetWcrCloud(guild.id, next.user, next.pass, next.wcrGuild, {
        name: guild.name,
        serverName: guild.serverName,
        region: guild.region,
      });
      if (!next.user.trim()) {
        setGuilds([]);
        setMsg({ ok: true, text: tc.disconnected });
      } else if (!res.configured && res.guilds.length > 1) {
        setGuilds(res.guilds);
        setMsg({ ok: true, text: tc.pickGuild });
        return;
      } else {
        setPass('');
        setGuilds(res.guilds);
        setMsg({ ok: true, text: tc.connected });
      }
      onSaved();
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="wcr-cloud">
      <h4>
        <Cloud size={14} strokeWidth={1.75} aria-hidden /> {t.wcrTitle}
      </h4>
      <p className="small muted">{t.wcrHint}</p>
      <p className={`small ${current?.configured ? 'ok-text' : 'muted'}`}>
        {current?.configured && current.guild ? t.wcrConnectedAs(current.guild) : t.wcrNotConnected}
      </p>
      {status.admin ? (
        <>
          <div className="field-row">
            <label className="field">
              {tc.user}
              <input className="text-input" value={user} spellCheck={false} autoComplete="off" onChange={(e) => setUser(e.target.value)} />
            </label>
            <label className="field">
              {tc.password}
              <input
                className="text-input"
                type="password"
                value={pass}
                autoComplete="off"
                placeholder={current?.configured ? tc.passwordSaved : ''}
                onChange={(e) => setPass(e.target.value)}
              />
            </label>
            <label className="field">
              {tc.guild}
              {guilds.length > 1 ? (
                <select className="text-input" value={wcrGuild} onChange={(e) => setWcrGuild(e.target.value)}>
                  <option value="">{tc.choose}</option>
                  {guilds.map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
              ) : (
                <input className="text-input" value={wcrGuild} spellCheck={false} placeholder={tc.guildHint} onChange={(e) => setWcrGuild(e.target.value)} />
              )}
            </label>
          </div>
          {msg && <p className={`small ${msg.ok ? 'ok-text' : 'bad'}`}>{msg.text}</p>}
          <div className="set-actions left">
            <button className="btn primary sm" onClick={() => void save()} disabled={busy || !user.trim() || (!pass && !current?.configured)}>
              {busy ? tc.checking : current?.configured ? tc.save : tc.connect}
            </button>
            {current?.configured && (
              <button className="btn ghost sm" onClick={() => void save({ user: '', pass: '', wcrGuild: '' })} disabled={busy}>
                {tc.disconnect}
              </button>
            )}
          </div>
        </>
      ) : (
        <p className="small muted">{t.wcrAdminOnly}</p>
      )}
    </div>
  );
}
