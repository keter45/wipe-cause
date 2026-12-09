import { useEffect, useRef } from 'react';
import { Check, ClipboardCopy, ImageDown, MessageSquare } from 'lucide-react';
import type { SharePost } from '../../lib/sharePosts';
import { hasBackend } from '../../lib/api';
import { useSetup } from '../../lib/setup';
import { useMessages } from '../../i18n';
import { shareMsg } from './share.i18n';
import { useShareActions, type Action } from './ShareMenu';
import type { PickState } from './ShareSlot';

/**
 * A barra do modo de escolher (fixa embaixo): marcar todos, a contagem e as ações com os marcados.
 * `Esc` ou Concluir sai; a escolha já está salva.
 */
export function PagePicker({ state, posts }: { state: PickState; posts: () => SharePost[] }) {
  const t = useMessages(shareMsg);
  const { status } = useSetup();
  const hasDiscord = !!status?.discord?.webhook;
  const { run, busy, msg } = useShareActions(posts);
  const all = useRef<HTMLInputElement>(null);
  const total = state.sections.filter((s) => state.present.has(s.id)).length;
  const n = state.marked.length;
  const { setActive } = state;
  useEffect(() => {
    if (all.current) all.current.indeterminate = n > 0 && n < total;
  }, [n, total, state.active]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setActive(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setActive]);
  if (!state.active) return null;
  const actions: Action[] = ['copy', 'png', ...(hasBackend && hasDiscord ? (['discord'] as const) : [])];
  const icons = { copy: ClipboardCopy, png: ImageDown, discord: MessageSquare } as Record<Action, typeof ClipboardCopy>;
  return (
    <div className="share-pick-bar" role="toolbar" aria-label={t.pickBar}>
      <label className="share-pick-all">
        <input ref={all} type="checkbox" checked={total > 0 && n === total} onChange={() => state.setAll(n < total)} />
        <span>{t.pickAll}</span>
      </label>
      <span className="muted small tabular">{t.pickCount(n, total)}</span>
      <span className="share-pick-actions">
        {actions.map((a) => {
          const Icon = icons[a];
          return (
            <button key={a} className="btn ghost sm" onClick={() => run(a)} disabled={busy != null || n === 0}>
              <Icon size={14} strokeWidth={1.5} aria-hidden /> {busy === a ? t.generating : t.label[a]}
            </button>
          );
        })}
      </span>
      {msg && (
        <span className={`small ${msg.ok ? 'ok-text' : 'bad'}`} role="status">
          {msg.ok && <Check size={12} strokeWidth={2} aria-hidden />} {msg.text}
        </span>
      )}
      <button className="btn primary sm" onClick={() => setActive(false)}>
        {t.pickDone}
      </button>
    </div>
  );
}
