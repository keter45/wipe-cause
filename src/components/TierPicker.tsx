// Seletor do tier do escopo (docs/designs/raid-tiers.md): na lateral, acima de Evolução e Tier; na lateral
// recolhida, só o ícone. Abre a lista: Automático e os tiers, do mais novo para o mais antigo, cada um
// com as raides, o selo de estado e as noites salvas.

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, FlaskConical, History, Sparkles, CircleCheck } from 'lucide-react';
import type { HistoryEntry } from '../lib/api';
import { TIERS, tierStatus, type Tier, type TierStatus } from '../lib/raids';
import { entryTier, resolveTier, setTierPref, tierLabel, tierScopeMsg, useTierPref, type TierPref } from '../lib/tierScope';
import { useMessages } from '../i18n';
import { BossIcon } from './Names';

/** Ícone do tier: o do boss final da raide principal. */
export const tierIconEncounter = (tier: Tier): number | null => {
  const main = tier.raids[0];
  return main?.encounters[main.encounters.length - 1] ?? null;
};

/** Selo de estado: ícone e texto, nunca só a cor. */
export function TierStatusBadge({ status }: { status: TierStatus }) {
  const t = useMessages(tierScopeMsg);
  const Icon = status === 'ptr' ? FlaskConical : status === 'current' ? CircleCheck : History;
  return (
    <span className={`tier-status ${status}`}>
      <Icon size={11} strokeWidth={2} aria-hidden />
      {t.status[status]}
    </span>
  );
}

interface Props {
  history: HistoryEntry[];
  /** lateral recolhida: só o ícone */
  compact?: boolean;
}

export function TierPicker({ history, compact = false }: Props) {
  const t = useMessages(tierScopeMsg);
  const pref = useTierPref();
  const tier = resolveTier(pref, history);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const options: TierPref[] = ['auto', ...TIERS.map((x) => x.id)];
  const [active, setActive] = useState(0);
  const nights = (x: Tier) => history.filter((e) => entryTier(e) === x).length;

  const close = useCallback((focus = true) => {
    setOpen(false);
    if (focus) button.current?.focus();
  }, []);
  useEffect(() => {
    if (!open) return;
    setActive(Math.max(0, options.indexOf(pref)));
    list.current?.focus();
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const choose = (p: TierPref) => {
    setTierPref(p);
    close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown') setActive((i) => Math.min(options.length - 1, i + 1));
    else if (e.key === 'ArrowUp') setActive((i) => Math.max(0, i - 1));
    else if (e.key === 'Enter' || e.key === ' ') choose(options[active]);
    else return;
    e.preventDefault();
  };
  const label = tierLabel(tier);
  const status = tierStatus(tier);

  return (
    <div className={`tier-picker ${compact ? 'compact' : ''}`} ref={ref}>
      <button
        ref={button}
        className={compact ? 'rail-item' : 'tier-picker-btn'}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={t.pickerTitle(label)}
        aria-label={compact ? t.pickerTitle(label) : undefined}
      >
        <BossIcon encounterId={tierIconEncounter(tier)} size={compact ? 20 : 22} />
        {!compact && (
          <>
            <span className="tier-picker-text">
              <span className="tier-picker-name">{label}</span>
              <span className="tier-picker-sub">
                {pref === 'auto' && <span>{t.auto}</span>}
                <TierStatusBadge status={status} />
              </span>
            </span>
            <ChevronDown size={14} strokeWidth={1.5} className={`chev-down ${open ? 'open' : ''}`} aria-hidden />
          </>
        )}
      </button>
      {open && (
        <div className="tier-picker-list" role="listbox" aria-label={t.picker} tabIndex={-1} onKeyDown={onKey} ref={list} aria-activedescendant={`tier-opt-${active}`}>
          {options.map((p, i) => {
            const x = p === 'auto' ? null : TIERS.find((y) => y.id === p)!;
            const selected = pref === p;
            return (
              <div
                key={p}
                id={`tier-opt-${i}`}
                role="option"
                aria-selected={selected}
                className={`tier-option ${selected ? 'selected' : ''} ${active === i ? 'active' : ''}`}
                onClick={() => choose(p)}
                onMouseEnter={() => setActive(i)}
              >
                {x ? <BossIcon encounterId={tierIconEncounter(x)} size={22} /> : <span className="tier-option-auto" aria-hidden><Sparkles size={14} strokeWidth={1.75} /></span>}
                <span className="tier-option-text" title={x ? x.raids.map((r) => r.name).join('\n') : undefined}>
                  <span className="tier-option-name">{x ? tierLabel(x) : t.auto}</span>
                  <span className="tier-option-sub">{x ? `${x.raids[0].name}${x.raids.length > 1 ? ` +${x.raids.length - 1}` : ''} · ${t.nights(nights(x))}` : t.autoHint}</span>
                </span>
                {x && <TierStatusBadge status={tierStatus(x)} />}
                {selected && <Check size={14} strokeWidth={2} className="tier-option-check" aria-hidden />}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
