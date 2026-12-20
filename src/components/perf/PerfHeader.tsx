import { useState, type ReactNode } from 'react';
import { ChevronDown, ExternalLink } from 'lucide-react';
import { openExternal } from '../../lib/api';
import { Popover } from '../Popover';
import { PlayerName } from '../Names';
import type { PerfLink } from '../WclTops';
import { messagesOf, useMessages } from '../../i18n';
import { wclTopsMsg } from '../WclTops.i18n';
import { perfPageMsg } from './page.i18n';

export interface RefOption {
  key: string;
  /** posição no ranking (tops) */
  rank?: number;
  name: string;
  cls?: string | null;
  /** o número principal (DPS/HPS) */
  amount: string;
  /** o resto da linha (ilvl, duração, pull) */
  meta?: string;
  /** na pílula, depois do nome (o pull de quem é da raide) */
  tag?: string;
  /** selo à direita (semelhança da composição, para healer) */
  chip?: string;
}

/**
 * A referência numa pílula ("#1 Nome 333,7 mil ▾") que abre a lista: os tops do Warcraft Logs ou as
 * amostras da noite. Substitui os chips e o seletor; `footer` leva "buscar de novo" e "trocar client".
 */
export function RefPicker({
  options,
  value,
  onPick,
  empty,
  note,
  footer,
}: {
  options: RefOption[];
  value: string | null;
  onPick: (key: string) => void;
  /** o que a pílula diz sem opção escolhida (buscando, sem referência) */
  empty: string;
  /** por que a lista está vazia (só no app, ninguém da spec): dentro da lista, não na pílula */
  note?: string;
  footer?: ReactNode;
}) {
  const t = useMessages(perfPageMsg);
  const [open, setOpen] = useState(false);
  const cur = options.find((o) => o.key === value) ?? null;
  return (
    <Popover
      open={open}
      onClose={() => setOpen(false)}
      label={t.pickRef}
      trigger={
        <button className="ref-pill" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="dialog" title={t.pickRef}>
          {cur ? (
            <>
              {cur.rank != null && <span className="ref-rank tabular">{cur.rank}</span>}
              <PlayerName name={cur.name} cls={cur.cls} />
              {cur.tag && <span className="muted small">{cur.tag}</span>}
              <span className="muted tabular">{cur.amount}</span>
            </>
          ) : (
            <span className="muted">{empty}</span>
          )}
          <ChevronDown size={14} strokeWidth={1.75} aria-hidden />
        </button>
      }
    >
      <h4>{t.refList(options.length)}</h4>
      {note && options.length === 0 && <p className="muted small">{note}</p>}
      <div className="ref-menu" role="radiogroup" aria-label={t.pickRef}>
        {options.map((o) => (
          <button
            key={o.key}
            role="radio"
            aria-checked={o.key === value}
            className={`ref-item ${o.key === value ? 'active' : ''}`}
            onClick={() => {
              onPick(o.key);
              setOpen(false);
            }}
          >
            {o.rank != null && <span className="ref-rank tabular">{o.rank}</span>}
            <PlayerName name={o.name} cls={o.cls} />
            <span className="tabular">{o.amount}</span>
            {o.meta && <span className="muted small tabular ref-meta">{o.meta}</span>}
            {o.chip && <span className="chip comp-chip">{o.chip}</span>}
          </button>
        ))}
      </div>
      {footer && <div className="popover-footer">{footer}</div>}
    </Popover>
  );
}

/** Um menu "WCL ↗" com os links do fight: o seu, o da referência, os dois lado a lado e os perfis. */
export function WclMenu({ links }: { links: PerfLink[] }) {
  const t = useMessages(perfPageMsg);
  const who = messagesOf(wclTopsMsg).who;
  const [open, setOpen] = useState(false);
  if (links.length === 0) return null;
  return (
    <Popover
      open={open}
      onClose={() => setOpen(false)}
      label={t.wclTitle}
      trigger={
        <button className="btn sm ghost" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu" title={t.wclTitle}>
          {t.wcl} <ExternalLink size={12} strokeWidth={1.5} aria-hidden />
        </button>
      }
    >
      <div className="ref-menu" role="menu">
        {links.map((l, i) => (
          <button
            key={l.url}
            role="menuitem"
            className="ref-item wcl-item"
            onClick={() => {
              openExternal(l.url);
              setOpen(false);
            }}
          >
            <span>
              {(i === 0 || links[i - 1].who !== l.who) && <span className="muted small">{who[l.who]} · </span>}
              {l.label}
            </span>
            <ExternalLink size={12} strokeWidth={1.5} aria-hidden />
          </button>
        ))}
      </div>
    </Popover>
  );
}
