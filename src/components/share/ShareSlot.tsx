// O modo de escolher cartões (docs/designs/page-share.md): o estado da escolha de uma tela e a caixinha
// de cada cartão. Sem importar o menu, para os painéis (BossMetrics) poderem usar.

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isPicked, loadPicks, savePicks, setPicked, type PageScreen, type PageSection, type Picks } from '../../lib/pageShare';
import { useMessages } from '../../i18n';
import { shareMsg } from './share.i18n';

/** A escolha de cartões de uma tela: o que está marcado, o modo de escolher e os cartões que aparecem. */
export interface PickState {
  screen: PageScreen;
  sections: PageSection[];
  picks: Picks;
  active: boolean;
  setActive: (on: boolean) => void;
  toggle: (id: string) => void;
  setAll: (on: boolean) => void;
  /** cartões que desenharam algo na tela (painel sem dados some e não conta) */
  present: Set<string>;
  report: (id: string, has: boolean) => void;
  /** marcados que aparecem */
  marked: PageSection[];
}

export const PickContext = createContext<PickState | null>(null);

export function usePagePick(screen: PageScreen, sections: PageSection[]): PickState {
  const [picks, setPicks] = useState<Picks>(() => loadPicks(screen));
  const [active, setActive] = useState(false);
  const [present, setPresent] = useState<Set<string>>(() => new Set());
  const save = useCallback(
    (p: Picks) => {
      setPicks(p);
      savePicks(screen, p);
    },
    [screen],
  );
  const report = useCallback((id: string, has: boolean) => {
    setPresent((old) => {
      if (old.has(id) === has) return old;
      const next = new Set(old);
      if (has) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  return useMemo(() => {
    const byId = new Map(sections.map((s) => [s.id, s]));
    const shown = sections.filter((s) => present.has(s.id));
    return {
      screen,
      sections,
      picks,
      active,
      setActive,
      present,
      report,
      toggle: (id) => {
        const s = byId.get(id);
        if (s) save(setPicked(picks, s, !isPicked(picks, s)));
      },
      setAll: (on) => save(shown.reduce((p, s) => setPicked(p, s, on), picks)),
      marked: shown.filter((s) => isPicked(picks, s)),
    };
  }, [screen, sections, picks, active, present, report, save]);
}

/**
 * Um cartão da tela que pode ir no Compartilhar. Fora do modo de escolher não muda nada
 * (`display: contents`); no modo, ganha a caixinha em cima e o fundo de marcado.
 */
export function ShareSlot({ id, children }: { id: string; children: ReactNode }) {
  const ctx = useContext(PickContext);
  const t = useMessages(shareMsg);
  const ref = useRef<HTMLDivElement>(null);
  const report = ctx?.report;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!report || !el) return;
    // o cartão desenhou algo (fora a caixinha)
    report(id, [...el.children].some((c) => !c.classList.contains('share-pick')));
  });
  useEffect(() => () => report?.(id, false), [id, report]);
  const section = ctx?.sections.find((s) => s.id === id);
  if (!ctx?.active || !section) {
    return (
      <div className="share-slot" ref={ref}>
        {children}
      </div>
    );
  }
  const on = isPicked(ctx.picks, section);
  return (
    <div className={`share-slot active ${on ? 'picked' : ''}`} ref={ref}>
      <label className="share-pick">
        <input type="checkbox" checked={on} onChange={() => ctx.toggle(id)} aria-label={t.pickAria(section.title)} />
        <span>{section.title}</span>
      </label>
      {children}
    </div>
  );
}

