import { useState } from 'react';
import { DISCORD_USERNAME } from '../../lib/discordConst';
import { Send } from 'lucide-react';
import { discordPost, discordSetConfig, type DiscordConfig } from '../../lib/api';
import { setGuildLinkOn, useGuildLinkOn, withGuildLink } from '../../lib/discordLink';
import { useMessages } from '../../i18n';
import { discordFormMsg } from './DiscordForm.i18n';

/** Webhook do canal da raid: no modo ao vivo, imagens de cada pull e da noite; no Compartilhar, na hora. */
export function DiscordForm({ current, onSaved }: { current: DiscordConfig | null; onSaved: () => void }) {
  const t = useMessages(discordFormMsg);
  const [webhook, setWebhook] = useState(current?.webhook ?? '');
  const [onWipe, setOnWipe] = useState(current?.onWipe ?? true);
  const [onKill, setOnKill] = useState(current?.onKill ?? true);
  const [onNight, setOnNight] = useState(current?.onNight ?? true);
  const [clip, setClip] = useState(current?.clip ?? true);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [sending, setSending] = useState(false);
  const guildLink = useGuildLinkOn();

  async function test() {
    setSending(true);
    setMsg(null);
    try {
      // igual às mensagens de verdade: com o link da guilda em cima, se estiver ligado
      await discordPost(await withGuildLink({ username: DISCORD_USERNAME, content: t.testContent }), webhook.trim());
      setMsg({ ok: true, text: t.testSent });
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    } finally {
      setSending(false);
    }
  }

  type Sends = { onWipe: boolean; onKill: boolean; onNight: boolean; clip: boolean };
  const sends: Sends = { onWipe, onKill, onNight, clip };

  /** grava o webhook (o salvo, ou o digitado em `hook`) com as opções de envio */
  async function persist(hook: string | null, next: Sends) {
    await discordSetConfig({ webhook: hook, ...next, auto: current?.auto ?? true });
    onSaved();
  }

  async function save() {
    try {
      await persist(webhook.trim() || null, sends);
      setMsg({ ok: true, text: webhook.trim() ? t.saved : t.off });
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    }
  }

  // interruptor: vale na hora (sem Salvar); o webhook continua o que está salvo
  const setters: Record<keyof Sends, (v: boolean) => void> = { onWipe: setOnWipe, onKill: setOnKill, onNight: setOnNight, clip: setClip };
  async function toggle(key: keyof Sends, value: boolean) {
    setters[key](value);
    setMsg(null);
    try {
      await persist(current?.webhook ?? null, { ...sends, [key]: value });
    } catch (e) {
      setters[key](!value);
      setMsg({ ok: false, text: String(e) });
    }
  }

  const dirty = (webhook.trim() || null) !== (current?.webhook ?? null);
  const switches: [keyof Sends, string][] = [
    ['onWipe', t.onWipe],
    ['clip', t.clip],
    ['onKill', t.onKill],
    ['onNight', t.onNight],
  ];
  return (
    <>
      <ol className="small set-steps">
        <li>{t.step1}</li>
        <li>{t.step2()}</li>
      </ol>
      <label className="field">
        {t.url}
        <input
          className="text-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={webhook}
          placeholder="https://discord.com/api/webhooks/…"
          onChange={(e) => setWebhook(e.target.value)}
        />
      </label>
      <div className="set-actions">
        <button className="btn" onClick={test} disabled={!webhook.trim() || sending}>
          <Send size={14} strokeWidth={1.5} aria-hidden /> {t.sendTest}
        </button>
        <button className="btn primary" onClick={save} disabled={!dirty}>
          {t.saveWebhook}
        </button>
      </div>
      {msg && <p className={`small ${msg.ok ? 'ok-text' : 'bad'}`} role="status">{msg.text}</p>}
      <fieldset className="set-switches">
        <legend className="small">
          <strong>{t.autoSend}</strong> <span className="muted">{t.autoSendHint}</span>
        </legend>
        {switches.map(([key, label]) => (
          <label key={key} className="auto-live small">
            <span className="switch">
              <input type="checkbox" checked={sends[key]} onChange={(e) => void toggle(key, e.target.checked)} />
              <span aria-hidden />
            </span>
            {label}
          </label>
        ))}
      </fieldset>
      <fieldset className="set-switches">
        <legend className="small">
          <strong>{t.everyMessage}</strong>
        </legend>
        <label className="auto-live small">
          <span className="switch">
            <input type="checkbox" checked={guildLink} onChange={(e) => setGuildLinkOn(e.target.checked)} />
            <span aria-hidden />
          </span>
          {t.guildLink}
        </label>
        <p className="small muted">{t.guildLinkHint}</p>
      </fieldset>
      {current?.webhook && current.auto === false && <p className="small warn">{t.paused}</p>}
      <p className="muted small">{t.footer()}</p>
    </>
  );
}
