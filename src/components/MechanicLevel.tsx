// Peças dos cinco níveis de uma mecânica (docs/designs/mechanic-customization.md): o seletor, o ícone,
// a tabela "O que cada nível faz" e o menu rápido "⋯" dos cartões e achados.

import { useEffect, useState } from 'react';
import { BarChart3, Check, CircleAlert, EyeOff, Minus, MoreHorizontal, Skull, SlidersHorizontal, TriangleAlert, type LucideIcon } from 'lucide-react';
import { LEVEL_PLACES, LEVEL_RANK, LEVEL_TABLE, LEVELS, levelMsg, type MechanicLevel } from '../lib/mechanicLevels';
import { baseMechanic, defaultName, defaultSeverity, levelOf, levelPatch, setMechanicView, useMechanicViewVersion, viewTuning, type MechanicViewTuning } from '../lib/mechanicView';
import { readOnly } from '../lib/api';
import { reportError } from '../lib/errors';
import type { MechanicSeverity } from '../types';
import { useMessages, type Loc } from '../i18n';
import { mechLevelMsg } from './MechanicLevel.i18n';
import { Popover } from './Popover';
import { SpellName } from './SpellIcon';

const ICONS: Record<MechanicLevel, LucideIcon> = { wipe: Skull, major: TriangleAlert, minor: CircleAlert, none: BarChart3, hidden: EyeOff };

export function LevelIcon({ level, size = 13 }: { level: MechanicLevel; size?: number }) {
  const Icon = ICONS[level];
  return <Icon size={size} strokeWidth={1.75} className={`level-icon level-${level}`} aria-hidden />;
}

/** Os cinco níveis lado a lado (ícone + texto); o padrão do boss leva um ponto. */
export function LevelPicker({ value, def, onChange, label, compact = false }: { value: MechanicLevel; def: MechanicLevel; onChange: (l: MechanicLevel) => void; label: string; compact?: boolean }) {
  const lv = useMessages(levelMsg);
  return (
    <span className={`segmented sm level-picker ${compact ? 'compact' : ''}`} role="radiogroup" aria-label={label}>
      {LEVELS.map((l) => (
        <button
          key={l}
          role="radio"
          aria-checked={value === l}
          className={`level-${l} ${value === l ? 'active' : ''} ${l === def ? 'default' : ''}`}
          title={`${lv.level[l]}: ${lv.levelHelp[l]}${l === def ? ` · ${lv.defaultIs(lv.level[def])}` : ''}`}
          onClick={() => onChange(l)}
          disabled={readOnly}
        >
          <LevelIcon level={l} />
          <span className={compact ? 'sr-only' : undefined}>{lv.level[l]}</span>
        </button>
      ))}
    </span>
  );
}

/** Tabela com ícones: onde cada nível aparece. */
export function LevelTable() {
  const lv = useMessages(levelMsg);
  const t = useMessages(mechLevelMsg);
  const cell = { yes: Check, part: CircleAlert, no: Minus } as const;
  return (
    <table className="level-table">
      <caption className="sr-only">{t.tableTitle}</caption>
      <thead>
        <tr>
          <th scope="col">{t.level}</th>
          {LEVEL_PLACES.map((p) => (
            <th key={p} scope="col">
              {lv.place[p]}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {LEVELS.map((l) => (
          <tr key={l}>
            <th scope="row">
              <span className={`level-chip level-${l}`}>
                <LevelIcon level={l} /> {lv.level[l]}
              </span>
            </th>
            {LEVEL_PLACES.map((p) => {
              const v = LEVEL_TABLE[l][p];
              const Icon = cell[v];
              return (
                <td key={p} className={`level-cell ${v}`} title={v === 'part' ? (lv.partNote[l] ?? lv.cell.part) : lv.cell[v]}>
                  <Icon size={14} strokeWidth={2} aria-hidden />
                  <span className="sr-only">{v === 'part' ? (lv.partNote[l] ?? lv.cell.part) : lv.cell[v]}</span>
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Padrão do boss para uma mecânica nesta dificuldade. */
export function defaultLevel(encounterId: number, key: string, difficultyId: number | null, fallback: MechanicSeverity): MechanicLevel {
  return defaultSeverity(baseMechanic(encounterId, key), difficultyId, fallback);
}

/** Campo do apelido: salva no Enter e ao sair. */
/** `callout`: o apelido padrão que veio na análise (quando a regra não está carregada). */
export function AliasInput({ encounterId, mechKey, original, callout, bossName, autoFocus }: { encounterId: number; mechKey: string; original: string; callout?: Loc | null; bossName?: string | null; autoFocus?: boolean }) {
  const t = useMessages(mechLevelMsg);
  useMechanicViewVersion();
  const saved = viewTuning(encounterId, mechKey)?.alias ?? '';
  const [text, setText] = useState(saved);
  useEffect(() => setText(saved), [saved]);
  const commit = () => {
    if (text.trim() === saved.trim()) return;
    setMechanicView(encounterId, mechKey, { alias: text }, bossName).catch((e) => reportError(e));
  };
  return (
    <input
      className="text-input sm alias-input"
      value={text}
      // sem apelido do usuário, o campo mostra o nome padrão (o apelido do boss ou o nome do jogo)
      placeholder={defaultName(encounterId, mechKey, original, callout)}
      aria-label={t.alias}
      title={t.aliasHint}
      disabled={readOnly}
      autoFocus={autoFocus}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') setText(saved);
      }}
    />
  );
}

/**
 * Menu "⋯" de uma mecânica (cartão da aba Mecânicas, achado do veredito): o nível e o apelido, que
 * valem na hora, com Desfazer; e o caminho para a tela de todas as mecânicas.
 */
export function MechanicQuickMenu({
  encounterId,
  mechKey,
  name,
  original,
  difficultyId,
  severity,
  bossName,
  onSeeAll,
}: {
  encounterId: number;
  mechKey: string;
  name: string;
  original: string;
  difficultyId: number | null;
  /** gravidade que veio na análise (padrão de regra criada pelo usuário) */
  severity: MechanicSeverity;
  bossName?: string | null;
  onSeeAll?: () => void;
}) {
  const t = useMessages(mechLevelMsg);
  const lv = useMessages(levelMsg);
  useMechanicViewVersion();
  const [open, setOpen] = useState(false);
  const [undo, setUndo] = useState<{ prev: MechanicViewTuning; level: MechanicLevel } | null>(null);
  if (readOnly) return null;
  const value = levelOf(encounterId, mechKey, difficultyId, severity);
  const def = defaultLevel(encounterId, mechKey, difficultyId, severity);
  const choose = (l: MechanicLevel) => {
    const patch = l === def ? { severity: undefined, hidden: undefined } : levelPatch(l);
    setMechanicView(encounterId, mechKey, patch, bossName)
      .then((prev) => setUndo({ prev, level: l }))
      .catch((e) => reportError(e));
  };
  return (
    <span className="mech-quick" onClick={(e) => e.stopPropagation()}>
      <Popover
        open={open}
        onClose={() => {
          setOpen(false);
          setUndo(null);
        }}
        label={t.quickTitle(name)}
        trigger={
          <button className={`icon-btn sm ${open ? 'pressed' : ''}`} aria-expanded={open} aria-label={t.more} title={t.more} onClick={() => setOpen(!open)}>
            <MoreHorizontal size={15} strokeWidth={1.75} aria-hidden />
          </button>
        }
      >
        <div className="mech-quick-body">
          <span className="small muted">{t.howItShows}</span>
          <LevelPicker value={value} def={def} onChange={choose} label={t.howItShows} />
          <p className="small muted level-help">{lv.levelHelp[value]}</p>
          {undo && (
            <p className="small mech-quick-undo" role="status">
              {t.changed(lv.level[undo.level])}{' '}
              <button
                className="link small"
                onClick={() => {
                  setMechanicView(encounterId, mechKey, undo.prev, bossName).catch((e) => reportError(e));
                  setUndo(null);
                }}
              >
                {t.undo}
              </button>
            </p>
          )}
          <label className="field sm">
            {t.alias}
            <AliasInput encounterId={encounterId} mechKey={mechKey} original={original} bossName={bossName} />
          </label>
          {original !== name && <span className="small muted">{t.original(original)}</span>}
          {onSeeAll && (
            <button
              className="link small"
              onClick={() => {
                setOpen(false);
                onSeeAll();
              }}
            >
              {t.seeAll}
            </button>
          )}
        </div>
      </Popover>
    </span>
  );
}

export interface LevelMenuItem {
  key: string;
  name: string;
  spellId?: number | null;
  level: MechanicLevel;
  defaultLevel: MechanicLevel;
}

/**
 * Menu "Níveis": lista as mecânicas do boss com os cinco níveis lado a lado (vale no app inteiro).
 * Usado na linha do tempo do replay (abre para cima) e na aba Habilidades do boss (`openDown`).
 */
export function LevelsMenu({
  items,
  onSet,
  openDown = false,
}: {
  items: LevelMenuItem[];
  onSet: (key: string, level: MechanicLevel | null) => void;
  openDown?: boolean;
}) {
  const t = useMessages(mechLevelMsg);
  const lv = useMessages(levelMsg);
  const [open, setOpen] = useState(false);
  // pelo padrão do boss (fixo: a linha não pula ao mudar o nível) e, dentro dele, pelo nome
  const list = [...items].sort((a, b) => LEVEL_RANK[a.defaultLevel] - LEVEL_RANK[b.defaultLevel] || a.name.localeCompare(b.name));
  const changed = items.filter((l) => l.level !== l.defaultLevel);
  return (
    <span className={`weight-menu${openDown ? ' down' : ''}`}>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        label={t.levelsTitle}
        trigger={
          <button className={`btn sm ${openDown ? '' : 'ghost'} ${open ? 'pressed' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)} title={t.levelsTitle}>
            <SlidersHorizontal size={13} strokeWidth={1.75} aria-hidden />
            {t.levels}
            {changed.length > 0 && <span className="num muted">{changed.length}</span>}
          </button>
        }
      >
        <div className="map-filter-head small">
          <span className="muted">{t.levelsTitle}</span>
          {changed.length > 0 && (
            <button className="link small" onClick={() => changed.forEach((l) => onSet(l.key, null))}>
              {t.levelsReset}
            </button>
          )}
        </div>
        <p className="small muted weight-help">{t.levelsHelp}</p>
        <ul className="plain weight-list">
          {list.map((l) => (
            <li key={l.key} className="weight-row">
              {l.spellId != null ? <SpellName spellId={l.spellId} name={l.name} size={16} /> : <span className="spell-name-text">{l.name}</span>}
              <span className="segmented sm" role="radiogroup" aria-label={l.name}>
                {LEVELS.map((w) => (
                  <button
                    key={w}
                    role="radio"
                    aria-checked={l.level === w}
                    className={`level-${w} ${l.level === w ? 'active' : ''} ${w === l.defaultLevel ? 'default' : ''}`}
                    title={w === l.defaultLevel ? lv.defaultIs(lv.level[l.defaultLevel]) : lv.levelHelp[w]}
                    onClick={() => onSet(l.key, w === l.defaultLevel ? null : w)}
                  >
                    {lv.level[w]}
                  </button>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </Popover>
    </span>
  );
}
