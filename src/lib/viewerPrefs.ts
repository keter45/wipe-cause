// Preferências pessoais do visitante no modo "Só para ver": perfis prontos (Essencial, Healer,
// Completo/Staff), quais blocos mostrar na tela inicial e o personagem escolhido. O personagem vale em
// qualquer perfil: com um escolhido, o cartão dele aparece no topo do pull. Guardadas no localStorage real do visitante, separadas das
// escolhas da guilda (que ficam em memória no viewerStorage).

import { useSyncExternalStore } from 'react';
import { realLocalStorage } from './viewerStorage';

export type ViewerSection = 'why' | 'deaths' | 'mistakes' | 'metrics' | 'night' | 'me' | 'replay';
export type ViewerPreset = 'essential' | 'healer' | 'staff';

export const VIEWER_SECTIONS: readonly ViewerSection[] = ['why', 'me', 'deaths', 'mistakes', 'metrics', 'night', 'replay'];

export const VIEWER_PRESETS: Record<ViewerPreset, Record<ViewerSection, boolean>> = {
  essential: { why: true, me: true, deaths: true, mistakes: true, metrics: false, night: false, replay: true },
  healer: { why: true, me: true, deaths: true, mistakes: false, metrics: true, night: true, replay: true },
  staff: { why: true, me: true, deaths: true, mistakes: true, metrics: true, night: true, replay: true },
};

export interface ViewerPrefs {
  preset: ViewerPreset | 'custom';
  sections: Record<ViewerSection, boolean>;
  /** nome do personagem escolhido, ou null = nenhum */
  me: string | null;
}

const KEY = 'wipe-cause:viewer-prefs:v1';

const DEFAULT_PREFS: ViewerPrefs = {
  preset: 'staff',
  sections: { ...VIEWER_PRESETS.staff },
  me: null,
};

function storage(): Storage | null {
  if (realLocalStorage) return realLocalStorage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function matchPreset(sections: Record<ViewerSection, boolean>): ViewerPreset | 'custom' {
  for (const name of Object.keys(VIEWER_PRESETS) as ViewerPreset[]) {
    const p = VIEWER_PRESETS[name];
    if (VIEWER_SECTIONS.every((k) => Boolean(sections[k]) === p[k])) return name;
  }
  return 'custom';
}

function load(): ViewerPrefs {
  try {
    const raw = storage()?.getItem(KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<ViewerPrefs>;
    const sections = { ...DEFAULT_PREFS.sections };
    if (parsed.sections && typeof parsed.sections === 'object') {
      for (const k of VIEWER_SECTIONS) {
        if (typeof parsed.sections[k] === 'boolean') sections[k] = parsed.sections[k];
      }
    }
    const me = typeof parsed.me === 'string' && parsed.me.trim() ? parsed.me : null;
    // até a v0.75 o cartão do personagem era um perfil à parte ("Meu personagem" = Essencial + cartão) e
    // ficava desligado nos outros; quem o escondeu no Personalizar (com personagem) continua sem ele
    if (!me || parsed.preset !== 'custom') sections.me = true;
    const preset = matchPreset(sections);
    return { preset, sections, me };
  } catch {
    return DEFAULT_PREFS;
  }
}

let current: ViewerPrefs = load();
const listeners = new Set<() => void>();

function commit(next: ViewerPrefs) {
  current = next;
  try {
    storage()?.setItem(KEY, JSON.stringify(next));
  } catch {
    // modo privado / quota: segue em memória
  }
  for (const fn of listeners) fn();
}

export function getViewerPrefs(): ViewerPrefs {
  return current;
}

export function setViewerPreset(preset: ViewerPreset) {
  commit({
    ...current,
    preset,
    sections: { ...VIEWER_PRESETS[preset] },
  });
}

export function toggleViewerSection(section: ViewerSection, on?: boolean) {
  const sections = { ...current.sections, [section]: on ?? !current.sections[section] };
  commit({
    ...current,
    preset: matchPreset(sections),
    sections,
  });
}

export function setViewerMe(name: string | null) {
  const clean = name && name.trim() ? name : null;
  // escolher (ou tirar) um personagem não muda o perfil: o cartão dele entra (ou sai) do que já está à vista
  const sections = { ...current.sections, me: true };
  commit({
    preset: matchPreset(sections),
    sections,
    me: clean,
  });
}

export function resetViewerPrefs() {
  commit({ preset: 'staff', sections: { ...VIEWER_PRESETS.staff }, me: null });
}

export function useViewerPrefs(): ViewerPrefs {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
    () => DEFAULT_PREFS,
  );
}
