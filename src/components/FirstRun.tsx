// Primeira visita no site (docs/designs/web-first-run.md): o essencial em 3 passos, cada um com um
// elemento visual e um botão, e o opcional numa linha. Com os três prontos, vira uma linha de status.

import { useState, type ReactNode } from 'react';
import { AlertTriangle, Bot, Check, FileText, FolderOpen, Gauge, Lock, LogIn, MessageSquare, Trophy, Users } from 'lucide-react';
import type { LogsScan } from '../lib/api';
import { useSetup } from '../lib/setup';
import { wclLogin } from '../lib/wclApi';
import { useMessages } from '../i18n';
import { firstRunMsg } from './FirstRun.i18n';

export type Acl = 'on' | 'off' | 'unknown';
/** Como a pasta entra neste navegador: seletor (Chrome/Edge), arrastar (Firefox) ou só abrir um log. */
export type FolderWay = 'pick' | 'drop' | 'none';

interface Props {
  scan: LogsScan | null;
  acl: Acl;
  way: FolderWay;
  onChooseFolder: () => void;
  onContinueFolder: () => void;
  onOpenFile: () => void;
}

/** Os três passos estão prontos? (pasta com acesso, Advanced ligado no log mais novo, conta do WCL) */
export function essentialsDone(scan: LogsScan | null, acl: Acl, wclUser: string | null) {
  return { folder: !!scan?.dir && scan.access !== 'prompt', acl: acl === 'on', wcl: !!wclUser };
}

export function FirstRun({ scan, acl, way, onChooseFolder, onContinueFolder, onOpenFile }: Props) {
  const t = useMessages(firstRunMsg);
  const { status, reload, openSettings } = useSetup();
  const wclUser = status?.wcl?.user?.name ?? null;
  const done = essentialsDone(scan, acl, wclUser);
  const [busy, setBusy] = useState(false);
  const [wclError, setWclError] = useState<string | null>(null);

  async function signIn() {
    // sem o login pelo navegador (client não cadastrado), o cartão das Configurações explica
    if (!status?.wcl?.loginAvailable) return openSettings('wcl');
    setBusy(true);
    setWclError(null);
    try {
      await wclLogin();
      await reload();
    } catch (e) {
      setWclError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const files = scan?.files.length ?? 0;
  const folderChip = <span className="set-chip ok"><Check size={13} strokeWidth={2.5} aria-hidden /> {t.folderReady(files)}</span>;
  const aclChip =
    acl === 'on' ? (
      <span className="set-chip ok"><Check size={13} strokeWidth={2.5} aria-hidden /> {t.aclOn}</span>
    ) : acl === 'off' ? (
      <span className="set-chip warn"><AlertTriangle size={13} strokeWidth={2} aria-hidden /> {t.aclOff}</span>
    ) : (
      <span className="set-chip">{t.aclCheck}</span>
    );
  const wclChip = <span className="set-chip ok"><Check size={13} strokeWidth={2.5} aria-hidden /> {t.wclReady(wclUser ?? '')}</span>;

  // pronto: uma linha; o caminho de teclas só volta se o log veio sem o Advanced
  if (done.folder && done.wcl && acl !== 'unknown') {
    return (
      <div className="first-run-strip" role="status">
        {wclChip}
        {aclChip}
        {folderChip}
        {acl === 'off' && <GamePath />}
      </div>
    );
  }

  // só o botão do primeiro passo pendente é primário; o login vem antes de tudo, e os outros passos
  // continuam livres para quem não quiser entrar
  const primary = !done.wcl ? 'wcl' : !done.folder ? 'folder' : null;

  return (
    <>
      <section className="first-run panel" aria-labelledby="first-run-title">
        <header className="first-run-head">
          <h2 id="first-run-title">{t.title}</h2>
          <span className="set-chip todo">{t.essential}</span>
        </header>
        <ol className="first-run-steps">
          <Step n={1} done={done.wcl} lead title={t.wclTitle} status={done.wcl ? wclChip : null}>
            {!done.wcl && (
              <>
                <ul className="first-run-gains">
                  <li><Users size={16} strokeWidth={1.75} aria-hidden /> {t.wclNights}</li>
                  <li><Trophy size={16} strokeWidth={1.75} aria-hidden /> {t.wclTops}</li>
                  <li><Gauge size={16} strokeWidth={1.75} aria-hidden /> {t.wclParses}</li>
                </ul>
                <button className={`btn ${primary === 'wcl' ? 'primary' : 'ghost'} first-run-login`} onClick={signIn} disabled={busy}>
                  <LogIn size={22} strokeWidth={2} aria-hidden /> {busy ? t.wclWaiting : t.wclSignIn}
                </button>
                {wclError && <p className="bad small" role="alert">{wclError}</p>}
              </>
            )}
          </Step>

          <Step n={2} done={done.acl} title={t.gameTitle} status={aclChip}>
            {!done.acl && (
              <>
                <GamePath />
                <p className="first-run-path">
                  <kbd>/combatlog</kbd> <span className="muted small">{t.gameWhen}</span>
                </p>
              </>
            )}
          </Step>

          <Step n={3} done={done.folder} title={t.folderTitle} status={done.folder ? folderChip : null}>
            {!done.folder && (
              <>
                <p className="first-run-path" aria-label={t.folderPathLabel}>
                  <kbd>World of Warcraft</kbd>
                  <span aria-hidden>›</span>
                  <kbd>_retail_</kbd>
                  <span aria-hidden>›</span>
                  <kbd>Logs</kbd>
                </p>
                {way === 'drop' && (
                  <div className="logs-drop-folder" aria-hidden>
                    <FolderOpen size={20} strokeWidth={1.5} /> {t.dropTarget}
                  </div>
                )}
                <div className="logs-setup-actions">
                  {scan?.access === 'prompt' ? (
                    <button className={`btn ${primary === 'folder' ? 'primary' : 'ghost'}`} onClick={onContinueFolder}>
                      <FolderOpen size={16} strokeWidth={2} aria-hidden /> {t.continueFolder(scan.dir ?? 'Logs')}
                    </button>
                  ) : (
                    way === 'pick' && (
                      <button className={`btn ${primary === 'folder' ? 'primary' : 'ghost'}`} onClick={onChooseFolder}>
                        <FolderOpen size={16} strokeWidth={2} aria-hidden /> {t.chooseFolder}
                      </button>
                    )
                  )}
                  <button className={`btn ${way === 'none' && primary === 'folder' ? 'primary' : 'ghost'}`} onClick={onOpenFile}>
                    <FileText size={16} strokeWidth={2} aria-hidden /> {t.openLog}
                  </button>
                </div>
                {way === 'drop' && <p className="muted small">{t.dropNote}</p>}
              </>
            )}
          </Step>
        </ol>
        <p className="muted small first-run-privacy">
          <Lock size={13} strokeWidth={1.75} aria-hidden /> {t.privacy}
        </p>
      </section>

      <div className="first-run-optional">
        <span className="set-chip">{t.optional}</span>
        <button className="first-run-opt" onClick={() => openSettings('discord')}>
          <MessageSquare size={15} strokeWidth={1.5} aria-hidden /> Discord <span className="muted small">{t.discordWhy}</span>
          {status?.discord?.webhook && <Check size={13} strokeWidth={2.5} className="ok-text" aria-label={t.on} />}
        </button>
        <button className="first-run-opt" onClick={() => openSettings('ai')}>
          <Bot size={15} strokeWidth={1.5} aria-hidden /> {t.ai} <span className="muted small">{t.aiWhy}</span>
          {status?.ai && <Check size={13} strokeWidth={2.5} className="ok-text" aria-label={t.on} />}
        </button>
      </div>
    </>
  );
}

/** O caminho do Advanced Combat Logging no jogo, como teclas. */
function GamePath() {
  const t = useMessages(firstRunMsg);
  return (
    <p className="first-run-path" aria-label={t.gamePathLabel}>
      <kbd>Esc</kbd>
      <span aria-hidden>›</span>
      <kbd>{t.options}</kbd>
      <span aria-hidden>›</span>
      <kbd>{t.network}</kbd>
      <span aria-hidden>›</span>
      <kbd>☑ Advanced Combat Logging</kbd>
    </p>
  );
}

function Step({ n, done, lead, title, status, children }: { n: number; done: boolean; /** o passo em destaque, enquanto falta */ lead?: boolean; title: string; status: ReactNode; children: ReactNode }) {
  const t = useMessages(firstRunMsg);
  return (
    <li className={`first-run-step ${done ? 'done' : lead ? 'lead' : ''}`}>
      <span className="first-run-num" aria-hidden>
        {done ? <Check size={16} strokeWidth={2.5} /> : n}
      </span>
      <div>
        <h3>
          {title} {done && <span className="sr-only">{t.ready}</span>}
          {status}
        </h3>
        {children}
      </div>
    </li>
  );
}
