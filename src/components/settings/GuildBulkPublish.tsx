import { useEffect, useMemo, useState } from 'react';
import { Check, CloudUpload } from 'lucide-react';
import { useMessages } from '../../i18n';
import { guildMsg } from '../../lib/guild.i18n';
import { conflictOf, pendingNights, publishNight, type GuildInfo, type PublishedNight, type PublishStep } from '../../lib/guild';
import { historyList, type HistoryEntry } from '../../lib/api';
import { BossIcon } from '../Names';

const dateOf = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: '2-digit', month: '2-digit', year: '2-digit' }) : '');

type Progress = { i: number; n: number; step: PublishStep | null };

const stepFraction = (s: PublishStep | null) => (!s ? 0 : s.stage === 'replays' ? (s.total ? s.done / s.total : 1) * 0.5 : 0.5 + (s.total ? s.sent / s.total : 1) * 0.5);

/** Configurações → Guilda: publicar de uma vez as noites do histórico que ainda não estão no site. */
export function GuildBulkPublish({ guild, published, onDone }: { guild: GuildInfo; published: PublishedNight[]; onDone: () => void }) {
  const t = useMessages(guildMsg);
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [result, setResult] = useState<{ n: number; failed: number; conflicts: string[]; covered: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    historyList()
      .then(setHistory)
      .catch(() => setHistory([]));
  }, []);

  // noites cujos pulls já estão no site em outra parte da mesma raide: não faltam mais
  const [covered, setCovered] = useState<Set<string>>(new Set());
  const pending = useMemo(() => (history ? pendingNights(history, published).filter((e) => !covered.has(e.id)) : []), [history, published, covered]);
  // começa com todas escolhidas; some da escolha o que já foi publicado
  const picked = pending.filter((e) => !chosen || chosen.has(e.id));

  if (!history) return null;

  async function run() {
    const list = picked;
    setError(null);
    setResult(null);
    let failed = 0;
    let done = 0;
    const conflicts: string[] = [];
    const already: string[] = [];
    for (const [i, e] of list.entries()) {
      setProgress({ i: i + 1, n: list.length, step: null });
      try {
        const r = await publishNight(e, guild, (step) => setProgress({ i: i + 1, n: list.length, step }));
        failed += r.failedReplays;
        if (r.covered) already.push(e.id);
        else done++;
        // pausa curta entre noites para evitar rajada contínua de requisições no Cloudflare
        if (i + 1 < list.length) await new Promise((resolve) => setTimeout(resolve, 400));
      } catch (err) {
        // a mesma noite de outra pessoa: fica de fora, para a escolha no botão Guilda
        const c = conflictOf(err);
        if (c) {
          conflicts.push(`${e.title} (${c.by})`);
          continue;
        }
        setError(`${t.bulkStopped(e.title)} ${String(err)}`);
        break;
      }
    }
    setProgress(null);
    setResult({ n: done, failed, conflicts, covered: already.length });
    if (already.length) setCovered((c) => new Set([...c, ...already]));
    setChosen(null);
    onDone();
  }

  const toggle = (id: string) => {
    const next = new Set(chosen ?? pending.map((e) => e.id));
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setChosen(next);
  };

  const stale = pending.filter((e) => e.stale).length;
  const fraction = progress ? (progress.i - 1 + stepFraction(progress.step)) / progress.n : 0;

  return (
    <div className="guild-bulk">
      <h4>{t.bulkTitle}</h4>
      {pending.length === 0 && !progress ? (
        <p className="small muted">
          <Check size={14} strokeWidth={2} aria-hidden /> {t.bulkNone}
        </p>
      ) : (
        <>
          {!progress && <p className="small">{t.bulkPending(pending.length - stale, stale)}</p>}
          {progress && (
            <div className="guild-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)}>
              <div className="guild-progress-bar" style={{ transform: `scaleX(${fraction})` }} />
              <span className="small tabular">
                {t.bulkStep(progress.i, progress.n)}
                {progress.step && ` · ${progress.step.stage === 'replays' ? t.stepReplays(progress.step.done, progress.step.total) : t.stepUpload(progress.step.sent, progress.step.total)}`}
              </span>
            </div>
          )}
          {!progress && (
            <details className="guild-bulk-pick">
              <summary className="small">{t.bulkChoose}</summary>
              <ul className="guild-nights">
                {pending.map((e) => (
                  <li key={e.id}>
                    <label className="grow guild-bulk-row">
                      <input type="checkbox" checked={!chosen || chosen.has(e.id)} onChange={() => toggle(e.id)} />
                      {e.encounterId ? <BossIcon encounterId={e.encounterId} size={20} /> : null}
                      <strong>{e.title}</strong>
                      <span className="muted small tabular">{dateOf(e.raidStartMs)}</span>
                      {e.stale && <span className="badge">{t.bulkStale}</span>}
                    </label>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <p className="small muted">{t.bulkHint}</p>
          <div className="set-actions left">
            <button className="btn sm" disabled={!!progress || picked.length === 0} onClick={() => void run()}>
              <CloudUpload size={14} strokeWidth={1.5} aria-hidden /> {t.bulkPublish(picked.length)}
            </button>
          </div>
        </>
      )}
      {result && !progress && (result.n > 0 || !result.covered) && <p className="small ok-text">{t.bulkDone(result.n, result.failed)}</p>}
      {result && !progress && result.covered > 0 && <p className="small muted">{t.bulkCovered(result.covered)}</p>}
      {result && !progress && result.conflicts.length > 0 && (
        <p className="small muted">
          {t.bulkConflicts(result.conflicts.length)} {result.conflicts.join(', ')}
        </p>
      )}
      {error && <p className="small bad">{error}</p>}
    </div>
  );
}
