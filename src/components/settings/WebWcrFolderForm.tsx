import { useEffect, useState } from 'react';
import { FolderCheck, FolderOpen, Trash2 } from 'lucide-react';
import { wcrGrantDir, wcrPickDir, wcrSetDir, wcrVideos, type WcrScan } from '../../lib/api';
import { useMessages } from '../../i18n';
import { webWcrFolderMsg } from './WebWcrFolderForm.i18n';

/**
 * Pasta local de vídeos do Warcraft Recorder no site: usa a File System Access API
 * (`showDirectoryPicker`, lembrada no IndexedDB com reautorização em 1 clique após recarregar)
 * ou `webkitdirectory` na sessão em navegadores sem suporte.
 */
export function WebWcrFolderForm({ onSaved }: { onSaved: () => void }) {
  const t = useMessages(webWcrFolderMsg);
  const [scan, setScan] = useState<WcrScan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const persistent = typeof window !== 'undefined' && 'showDirectoryPicker' in window;

  useEffect(() => {
    wcrVideos()
      .then(setScan)
      .catch((e) => setError(String(e)));
  }, []);

  async function pick() {
    setBusy(true);
    setError(null);
    try {
      const next = await wcrPickDir();
      if (!next) return;
      setScan(next);
      onSaved();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function grant() {
    setBusy(true);
    setError(null);
    try {
      const next = await wcrGrantDir();
      setScan(next);
      onSaved();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await wcrSetDir(null);
      setScan({ dir: null, source: 'none', videos: [], warning: null });
      onSaved();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="folder-status small">
        {scan?.dir ? (
          <>
            <div className="folder-path">
              <FolderOpen size={14} strokeWidth={1.5} aria-hidden /> <code>{scan.dir}</code>
              {!persistent && <span className="muted">· {t.sessionOnly}</span>}
            </div>
            {scan.warning ? (
              <div className="bad">{scan.warning}</div>
            ) : scan.needsPermission ? (
              <div className="muted">{t.needsPermission}</div>
            ) : (
              <div className="ok-text">{t.found(scan.videos.length)}</div>
            )}
          </>
        ) : (
          <div className="muted">{t.none}</div>
        )}
      </div>

      {!persistent && <p className="muted small">{t.sessionHint}</p>}
      {error && <p className="small bad">{error}</p>}

      <div className="set-actions left">
        {scan?.needsPermission && (
          <button className="btn primary sm" onClick={grant} disabled={busy}>
            <FolderCheck size={14} strokeWidth={1.5} aria-hidden /> {t.allow}
          </button>
        )}
        <button className={scan?.dir ? 'btn sm' : 'btn primary sm'} onClick={pick} disabled={busy}>
          <FolderOpen size={14} strokeWidth={1.5} aria-hidden /> {scan?.dir ? t.change : t.pick}
        </button>
        {scan?.dir && (
          <button className="btn ghost sm" onClick={remove} disabled={busy}>
            <Trash2 size={14} strokeWidth={1.5} aria-hidden /> {t.remove}
          </button>
        )}
      </div>
    </>
  );
}
