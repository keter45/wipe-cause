import { useEffect, useState, type ReactNode } from 'react';
import { Bot, Check, ChevronDown, Circle, CircleAlert, Eye, FolderOpen, Gamepad2, Languages, MessageSquare, Power, RefreshCw, Skull, Trophy, Users, Video, type LucideIcon } from 'lucide-react';
import type { LogReport } from '../../types';
import { experimentalGet, experimentalSet, hasBackend, logsDetectDir, logsGetDir, logsList, logsSetDir, migrateWcrDir, revealInExplorer, rulesDir, wcrDetectDir, wcrGetDir, wcrSetDir, wcrVideos, inDesktop, inWeb, logFolderSupported } from '../../lib/api';
import { useWebFolder, WebFolderForm } from './WebFolderForm';
import { PRESETS } from '../../lib/ai';
import { savedDeathCutoff, saveDeathCutoff } from '../../lib/cutoff';
import { missingRequired, optionalDone, useSetup, type SettingsSection } from '../../lib/setup';
import type { UpdateState } from '../../lib/updater';
import { CutoffStepper } from '../CutoffStepper';
import { AiForm } from './AiForm';
import { DiscordForm } from './DiscordForm';
import { FolderForm, type FolderApi } from './FolderForm';
import { WclApiForm } from './WclApiForm';
import { FirstSteps } from './FirstSteps';
import { StartupSwitch } from './StartupForm';
import { Hint } from '../ui/Hint';
import { startupMsg } from '../misc.i18n';
import { WcrCloudForm } from './WcrCloudForm';
import { WebWcrFolderForm } from './WebWcrFolderForm';
import { ShareForm } from './ShareForm';
import { GuildForm } from './GuildForm';
import { defaultGuild, ensureSession, guildStatus } from '../../lib/guild';
import { countRuns } from '../../lib/nightParts';
import { guildMsg } from '../../lib/guild.i18n';
import { shareFormMsg } from './ShareForm.i18n';
import { LOCALES, messagesOf, setLocale, systemLocale, useLocaleChoice, useMessages, type LocaleChoice } from '../../i18n';
import { settingsMsg } from './SettingsView.i18n';

type Tone = 'ok' | 'todo' | 'off' | 'info';

interface Props {
  /** seção pedida por um atalho (abre e rola até ela); `n` muda a cada pedido */
  focus: { section: SettingsSection; n: number } | null;
  /** log aberto: diz se o Advanced Combat Logging estava ligado */
  report: LogReport | null;
  appVersion: string | null;
  updateState: UpdateState;
  onCheckUpdates: () => void;
  /** primeira vez no app: o passo a passo aparece aberto */
  firstRun: boolean;
  /** "Começar": vai para a escolha da noite */
  onStart: () => void;
}

const LOGS_API: FolderApi = {
  get: logsGetDir,
  set: logsSetDir,
  detect: logsDetectDir,
  scan: async () => {
    const s = await logsList();
    return { dir: s.dir, warning: s.warning, found: messagesOf(settingsMsg).logsFound(s.files.length) };
  },
};

const VIDEOS_API: FolderApi = {
  get: wcrGetDir,
  set: wcrSetDir,
  detect: wcrDetectDir,
  scan: async () => {
    await migrateWcrDir();
    const s = await wcrVideos();
    return { dir: s.dir, warning: s.warning, found: messagesOf(settingsMsg).videosFound(s.videos.length) };
  },
};

/**
 * Tudo o que o app precisa, num lugar. "Geral" são linhas com o controle à direita, que valem na
 * hora (idioma, ao vivo ao abrir o WoW, corte de mortes). Logs do WoW e Integrações são cartões:
 * status à vista e um botão que abre o formulário. Sobre fica no fim.
 */
export function SettingsView({ focus, report, appVersion, updateState, onCheckUpdates, firstRun, onStart }: Props) {
  const { status, reload } = useSetup();
  const t = useMessages(settingsMsg);
  const [open, setOpen] = useState<Set<SettingsSection>>(() => new Set(focus ? [focus.section] : []));
  const toggle = (s: SettingsSection) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(s)) next.delete(s);
      else next.add(s);
      return next;
    });

  // atalho de outra tela: abre a seção e rola até ela
  useEffect(() => {
    if (!focus) return;
    setOpen((prev) => new Set(prev).add(focus.section));
    // depois do cartão abrir (senão a rolagem é interrompida pelo novo layout)
    const id = window.setTimeout(() => document.getElementById(`set-${focus.section}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60);
    return () => window.clearTimeout(id);
  }, [focus]);

  /** abre o cartão e rola até ele (passo a passo) */
  const openSection = (s: SettingsSection) => {
    setOpen((prev) => new Set(prev).add(s));
    window.setTimeout(() => document.getElementById(`set-${s}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60);
  };

  // o essencial que falta já começa aberto
  const logsMissing = missingRequired(status);
  // site: o essencial é a pasta e a conta do Warcraft Logs; abre o que falta primeiro
  const missingSection: SettingsSection = inWeb && status?.logsDir ? 'wcl' : 'logs';
  useEffect(() => {
    if (logsMissing) setOpen((prev) => new Set(prev).add(missingSection));
  }, [logsMissing, missingSection]);

  const [cutoff, setCutoff] = useState(savedDeathCutoff);
  const webFolder = useWebFolder();
  const ts = useMessages(shareFormMsg);
  const tg = useMessages(guildMsg);
  const [guildNights, setGuildNights] = useState<number | null>(null);
  // status do cartão Guilda sem precisar abrir: quantas noites a guilda tem no site
  const wclUser = status?.wcl?.user?.name ?? null;
  useEffect(() => {
    if (!wclUser || !hasBackend) return;
    let live = true;
    ensureSession()
      .then((s) => {
        const g = defaultGuild(s);
        return g ? guildStatus(g.id) : null;
      })
      .then((st) => live && st && setGuildNights(countRuns(st.nights)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [wclUser]);
  const [sharing, setSharing] = useState(false);
  // recursos experimentais: escondidos até destravar (7 toques na versão, em Sobre)
  const [experimental, setExperimental] = useState(false);
  useEffect(() => {
    experimentalGet().then(setExperimental).catch(() => {});
  }, []);
  async function changeExperimental(next: boolean) {
    await experimentalSet(next);
    setExperimental(next);
    if (!next) setSharing(false);
  }
  const optional = optionalDone(status);
  const aiPreset = PRESETS.find((p) => p.id === status?.ai?.provider);
  const acl = report ? (report.advancedLogging ? 'on' : 'off') : 'unknown';

  const ta = t.actions;
  /** texto do botão do cartão: o que acontece ao abrir */
  const actionOf = (tone: Tone) => (tone === 'ok' ? ta.edit : ta.setUp);
  const card = (id: SettingsSection, icon: LucideIcon, title: string, desc: string, tone: Tone, label: string, body: ReactNode, action = actionOf(tone)) => (
    <SettingsCard key={id} id={id} icon={icon} title={title} desc={desc} tone={tone} label={label} action={action} closeLabel={ta.close} open={open.has(id)} onToggle={() => toggle(id)}>
      {body}
    </SettingsCard>
  );
  const tStartup = useMessages(startupMsg);
  const wclCard = card(
    'wcl',
    Trophy,
    'Warcraft Logs',
    t.wcl.desc,
    status?.wcl?.user ? 'ok' : inWeb ? 'todo' : status?.wcl?.configured ? 'ok' : 'off',
    status?.wcl?.user ? t.wcl.connectedAs(status.wcl.user.name) : status?.wcl?.configured ? t.wcl.connected : t.wcl.notConnected,
    hasBackend ? <WclApiForm current={status?.wcl ?? null} onSaved={reload} /> : <OnlyInApp />,
  );

  return (
    <div className="settings">
      <header className="set-head">
        <h1>{t.title}</h1>
        <p className="muted">{inWeb ? t.introWeb : t.intro}</p>
        {status && (
          <div className="set-summary">
            <span className={`set-chip ${logsMissing ? 'todo' : 'ok'}`}>
              {logsMissing ? <CircleAlert size={14} strokeWidth={2} aria-hidden /> : <Check size={14} strokeWidth={2} aria-hidden />}
              {logsMissing ? (missingSection === 'wcl' ? t.wclMissing : t.logsMissing) : t.essentialReady}
            </span>
            <span className="set-chip">{t.integrationsOn(optional.done, optional.total)}</span>
          </div>
        )}
      </header>
      {firstRun && <FirstSteps firstRun onStart={onStart} onOpen={openSection} />}

      <SettingsGroup title={t.groups.general}>
        <div className="set-rows">
          <SettingRow icon={Languages} title={t.language} desc={t.languageDesc} control={<LanguageSelect label={t.language} />} />
          {!inWeb && (
            <SettingRow
              id="startup"
              icon={Power}
              title={t.startup.title}
              desc={t.startup.desc}
              hint={tStartup.text()}
              control={inDesktop ? <StartupSwitch enabled={!!status?.openWithWow} onSaved={reload} /> : <span className="muted small">{t.onlyInAppShort}</span>}
            />
          )}
          <SettingRow
            id="analysis"
            icon={Skull}
            title={t.cutoff.title}
            desc={t.cutoff.desc}
            hint={t.cutoff.note}
            control={
              <CutoffStepper
                value={cutoff}
                disabled={false}
                title={t.cutoff.stepper}
                onChange={(n) => {
                  setCutoff(n);
                  saveDeathCutoff(n);
                }}
              />
            }
          />
        </div>
      </SettingsGroup>

      <SettingsGroup title={inWeb ? t.groups.essentialWeb : t.groups.essential} hint={inWeb ? t.groups.essentialWebHint : t.groups.essentialHint}>
        <div className="set-cards">
          {!inWeb && card(
            'logs',
            FolderOpen,
            t.logs.title,
            t.logs.desc,
            !status ? 'info' : logsMissing ? 'todo' : 'ok',
            !status ? '…' : logsMissing ? t.logs.missing : status.logsSource === 'detected' ? t.logs.detected : t.logs.configured,
            <FolderForm api={LOGS_API} pickTitle={t.logs.pickTitle} placeholder="C:\Program Files (x86)\World of Warcraft\_retail_\Logs" detectedLabel={t.logs.detectedLabel} onSaved={reload} />,
          )}
          {inWeb && logFolderSupported && card('logs', FolderOpen, t.logs.title, t.logs.descWeb, webFolder.tone, webFolder.label, <WebFolderForm folder={webFolder} />)}
          {card(
            'game',
            Gamepad2,
            t.game.title,
            t.game.desc,
            acl === 'on' ? 'ok' : acl === 'off' ? 'todo' : 'info',
            acl === 'on' ? t.game.on : acl === 'off' ? t.game.off : t.game.check,
            <ol className="small set-steps">
              <li>{t.game.step1()}</li>
              <li>{t.game.step2()}</li>
              <li>{t.game.step3}</li>
            </ol>,
            ta.how,
          )}
          {/* site: o Warcraft Logs é essencial, o 3º passo (docs/designs/web-first-run.md) */}
          {inWeb && wclCard}
        </div>
      </SettingsGroup>

      <SettingsGroup title={t.groups.integrations} hint={t.groups.integrationsHint}>
        <div className="set-cards grid">
          {!inWeb && wclCard}
          {card(
            'guild',
            Users,
            tg.settingsTitle,
            tg.settingsDesc,
            guildNights ? 'ok' : 'off',
            !status?.wcl?.user ? tg.settingsNeedsWcl : guildNights ? tg.settingsCount(guildNights) : tg.settingsOff,
            hasBackend ? <GuildForm loggedIn={!!status?.wcl?.user} onCount={setGuildNights} /> : <OnlyInApp />,
          )}
          {card(
            'discord',
            MessageSquare,
            'Discord',
            inWeb ? t.discord.descWeb : t.discord.desc,
            status?.discord?.webhook ? 'ok' : 'off',
            status?.discord?.webhook ? t.on : t.off,
            hasBackend ? <DiscordForm current={status?.discord ?? null} onSaved={reload} /> : <OnlyInApp />,
          )}
          {card(
            'videos',
            Video,
            t.videos.title,
            t.videos.desc,
            status?.wcrCloud?.configured || (status?.wcrDir && !status.wcrDirNeedsPermission) ? 'ok' : status?.wcrDirNeedsPermission ? 'todo' : 'off',
            [
              status?.wcrDir ? (status.wcrDirNeedsPermission ? t.videos.needsPermission : t.videos.folderFound) : null,
              status?.wcrCloud?.configured ? t.videos.cloud(status.wcrCloud.guild ?? '') : null,
            ]
              .filter(Boolean)
              .join(' · ') || t.videos.noFolder,
            <>
              {inWeb ? (
                <WebWcrFolderForm onSaved={reload} />
              ) : (
                <FolderForm api={VIDEOS_API} pickTitle={t.videos.pickTitle} placeholder="D:\WarcraftRecorder" detectedLabel={t.videos.detectedLabel} onSaved={reload} />
              )}
              {(inDesktop || inWeb) && <WcrCloudForm current={status?.wcrCloud ?? null} onSaved={reload} />}
            </>,
          )}
          {card(
            'ai',
            Bot,
            t.ai.title,
            t.ai.desc,
            status?.ai ? 'ok' : 'off',
            status?.ai ? (aiPreset?.label ?? t.ai.configured) : t.ai.notConfigured,
            hasBackend ? <AiForm current={status?.ai ?? null} onSaved={reload} /> : <OnlyInApp />,
          )}
        </div>
      </SettingsGroup>

      {inDesktop && experimental && (
        <SettingsGroup title={ts.group} hint={ts.groupHint}>
          <div className="set-cards">
            {card(
              'share',
              Eye,
              ts.title,
              ts.desc,
              sharing ? 'ok' : 'off',
              sharing ? ts.on : ts.tag,
              <>
                <ShareForm onChange={(s) => setSharing(s.active)} />
                <div className="set-actions left">
                  <button className="btn ghost sm" onClick={() => void changeExperimental(false)}>
                    {ts.turnOff}
                  </button>
                </div>
              </>,
            )}
          </div>
        </SettingsGroup>
      )}

      {!firstRun && <FirstSteps firstRun={false} onStart={onStart} onOpen={openSection} />}

      <SettingsGroup title={t.groups.about}>
        <div id="set-about" className="set-about">
          <About version={appVersion} state={updateState} onCheck={onCheckUpdates} experimental={experimental} onUnlock={() => void changeExperimental(true)} />
        </div>
      </SettingsGroup>
    </div>
  );
}

function SettingsGroup({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="set-group">
      <h2>
        {title}
        {hint && <span className="muted small">{hint}</span>}
      </h2>
      {children}
    </section>
  );
}

/** Linha de "Geral": nome e descrição à esquerda, o controle (que vale na hora) à direita. */
function SettingRow({ id, icon: Icon, title, desc, hint, control }: { id?: SettingsSection; icon: LucideIcon; title: string; desc: string; hint?: ReactNode; control: ReactNode }) {
  return (
    <div className="set-row" id={id ? `set-${id}` : undefined}>
      <span className="set-icon">
        <Icon size={18} strokeWidth={1.5} aria-hidden />
      </span>
      <span className="set-title">
        <strong>
          {title}
          {hint && <Hint>{hint}</Hint>}
        </strong>
        <span className="muted small">{desc}</span>
      </span>
      <span className="set-row-control">{control}</span>
    </div>
  );
}

const STATUS_ICON: Record<Tone, LucideIcon | null> = { ok: Check, todo: CircleAlert, off: Circle, info: null };

function SettingsCard({
  id,
  icon: Icon,
  title,
  desc,
  tone,
  label,
  action,
  closeLabel,
  open,
  onToggle,
  children,
}: {
  id: SettingsSection;
  icon: LucideIcon;
  title: string;
  desc: string;
  tone: Tone;
  label: string;
  /** o que o botão faz (Configurar, Editar, Como ligar) */
  action: string;
  closeLabel: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const StatusIcon = STATUS_ICON[tone];
  return (
    <article id={`set-${id}`} className={`set-card ${open ? 'open' : ''}`}>
      <button className="set-card-head" onClick={onToggle} aria-expanded={open} aria-controls={`set-${id}-body`}>
        <span className={`set-icon ${tone}`}>
          <Icon size={18} strokeWidth={1.5} aria-hidden />
        </span>
        <span className="set-title">
          <span className="set-title-line">
            <strong>{title}</strong>
            <span className={`set-status ${tone}`}>
              {StatusIcon && <StatusIcon size={tone === 'off' ? 9 : 12} strokeWidth={2.5} aria-hidden />}
              {label}
            </span>
          </span>
          <span className="muted small">{desc}</span>
        </span>
        <span className="set-action">
          {open ? closeLabel : action}
          <ChevronDown size={14} strokeWidth={1.75} className="set-chev" aria-hidden />
        </span>
      </button>
      {open && (
        <div className="set-card-body" id={`set-${id}-body`}>
          {children}
        </div>
      )}
    </article>
  );
}

function OnlyInApp() {
  return <p className="muted small">{useMessages(settingsMsg).onlyInApp}</p>;
}

/** Idioma do app (vale na hora, para todas as telas). */
function LanguageSelect({ label }: { label: string }) {
  const t = useMessages(settingsMsg);
  const choice = useLocaleChoice();
  const system = LOCALES.find((l) => l.value === systemLocale())?.label ?? '';
  return (
    <label className="set-lang">
      <select className="select" aria-label={label} value={choice} onChange={(e) => setLocale(e.target.value as LocaleChoice)}>
        <option value="system">{t.systemLanguage(system)}</option>
        {LOCALES.map((l) => (
          <option key={l.value} value={l.value}>
            {l.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function About({ version, state, onCheck, experimental, onUnlock }: { version: string | null; state: UpdateState; onCheck: () => void; experimental: boolean; onUnlock: () => void }) {
  const t = useMessages(settingsMsg).about;
  const ts = useMessages(shareFormMsg);
  // 7 toques na versão destravam os recursos experimentais (como as opções de desenvolvedor do Android)
  const [taps, setTaps] = useState(0);
  const UNLOCK_TAPS = 7;
  // desligou: a contagem recomeça
  useEffect(() => {
    if (!experimental) setTaps(0);
  }, [experimental]);
  function tap() {
    if (!inDesktop || experimental) return;
    const n = taps + 1;
    setTaps(n);
    if (n >= UNLOCK_TAPS) onUnlock();
  }
  const [rules, setRules] = useState<string | null>(null);
  useEffect(() => {
    rulesDir().then(setRules).catch(() => {});
  }, []);
  const label =
    state.kind === 'checking'
      ? t.checking
      : state.kind === 'none'
        ? t.latest
        : state.kind === 'available'
          ? t.availableLong(state.version)
          : state.kind === 'downloading'
            ? t.downloading
            : state.kind === 'error'
              ? state.message
              : null;
  return (
    <>
      <div className="set-kv">
        <span className="muted">{t.version}</span>
        <span className="tabular version-tap" onClick={tap}>
          {version ? `v${version}` : t.browserDev}
        </span>
      </div>
      {taps >= 3 && (
        <p className="muted small" role="status">
          {experimental ? ts.unlocked : ts.unlockLeft(UNLOCK_TAPS - taps)}
        </p>
      )}
      {inDesktop && (
        <div className="set-actions left">
          <button className="btn" onClick={onCheck} disabled={state.kind === 'checking' || state.kind === 'downloading'}>
            <RefreshCw size={14} strokeWidth={1.5} className={state.kind === 'checking' ? 'spin' : ''} aria-hidden /> {t.check}
          </button>
          {label && <span className={`small ${state.kind === 'error' ? 'bad' : 'muted'}`}>{label}</span>}
        </div>
      )}
      {rules && (
        <>
          <div className="set-kv">
            <span className="muted">{t.rules}</span>
            <code>{rules}</code>
          </div>
          <p className="muted small">{t.rulesNote()}</p>
          <div className="set-actions left">
            <button className="btn ghost" onClick={() => revealInExplorer(rules)}>
              <FolderOpen size={14} strokeWidth={1.5} aria-hidden /> {t.reveal}
            </button>
          </div>
        </>
      )}
    </>
  );
}
