// Site: a pasta de logs do WoW nas Configurações, a mesma escolha da Nova análise
// (docs/designs/web-logs-folder.md). Chrome/Edge: o seletor de pasta, guardado entre visitas.
// Firefox: a pasta arrastada para a página, que vale até recarregar. Nada sai do PC.

import { useCallback, useEffect, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { allowLogFolder, chooseLogFolder, LOG_FOLDER_EVENT, logFolderPick, logsList, type LogsScan } from '../../lib/api';
import { useMessages } from '../../i18n';
import { settingsMsg } from './SettingsView.i18n';

/** A pasta escolhida no site e o status do cartão. */
export function useWebFolder() {
  const [scan, setScan] = useState<LogsScan | null>(null);
  const reload = useCallback(() => {
    logsList()
      .then(setScan)
      .catch(() => setScan(null));
  }, []);
  useEffect(reload, [reload]);
  // pasta arrastada (Firefox) ou escolhida na Nova análise
  useEffect(() => {
    window.addEventListener(LOG_FOLDER_EVENT, reload);
    return () => window.removeEventListener(LOG_FOLDER_EVENT, reload);
  }, [reload]);
  const t = useMessages(settingsMsg).logs;
  const tone = !scan ? ('info' as const) : scan.access === 'prompt' ? ('todo' as const) : scan.dir ? ('ok' as const) : ('off' as const);
  const label = !scan ? '…' : scan.access === 'prompt' ? t.webNeedsClick : scan.dir ? t.webCount(scan.files.length) : logFolderPick ? t.webOptional : t.webDragIt;
  return { scan, reload, tone, label };
}

export function WebFolderForm({ folder }: { folder: ReturnType<typeof useWebFolder> }) {
  const t = useMessages(settingsMsg).logs;
  const [error, setError] = useState<string | null>(null);
  const { scan, reload } = folder;

  async function choose() {
    setError(null);
    try {
      if (await chooseLogFolder()) reload();
    } catch (e) {
      setError(String(e));
    }
  }
  async function allow() {
    if (await allowLogFolder().catch(() => false)) reload();
  }

  return (
    <>
      {scan?.dir && (
        <div className="folder-status small">
          <code>{scan.dir}</code>
        </div>
      )}
      {scan?.warning && <p className="logs-warning small">{scan.warning}</p>}
      {/* Firefox: sem seletor de pasta; a pasta arrastada vê o log crescer (o botão do navegador, não) */}
      {!logFolderPick && (
        <div className="logs-drop-folder" aria-hidden>
          <FolderOpen size={20} strokeWidth={1.5} /> {t.webDropTarget}
        </div>
      )}
      {logFolderPick && (
        <div className="logs-setup-actions">
          {scan?.access === 'prompt' && (
            <button className="btn primary sm" onClick={allow}>
              <FolderOpen size={14} strokeWidth={1.5} aria-hidden /> {t.webContinue}
            </button>
          )}
          <button className={`btn sm ${scan?.dir ? 'ghost' : 'primary'}`} onClick={choose}>
            <FolderOpen size={14} strokeWidth={1.5} aria-hidden /> {scan?.dir ? t.webChange : t.webChoose}
          </button>
        </div>
      )}
      {error && <p className="error small">{error}</p>}
      <p className="muted small">{logFolderPick ? t.webHint : t.webDropHint}</p>
    </>
  );
}
