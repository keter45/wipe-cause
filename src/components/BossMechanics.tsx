// Tela "Mecânicas do boss" (docs/designs/mechanic-customization.md): como cada mecânica aparece (os
// cinco níveis), o apelido e o foco, que valem na hora e em todas as noites; e, no Avançado, os
// campos que mudam a análise (tolerância, stacks, culpa, textos, medir ou não), que reanalisam o log.

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Download, Plus, RotateCcw, Search, Star, Upload } from 'lucide-react';
import { saveJson, fileSlug } from '../lib/share';
import type { MechanicSeverity, Pull } from '../types';
import { effective, exportTuning, parseTuningFile, PER_HIT, rulesGet, type BossRules, type MechanicTuning, type RuleMechanic, type Tuning } from '../lib/rules';
import { displayName, levelOf, levelPatch, loadMechanicViews, saveTuning, setMechanicView, tuningOf, useMechanicViewVersion, viewTuning } from '../lib/mechanicView';
import { LEVEL_RANK, LEVELS, levelMsg, type MechanicLevel } from '../lib/mechanicLevels';
import { mechanicSpellId } from '../lib/spells';
import { readOnly } from '../lib/api';
import { SpellIcon } from './SpellIcon';
import { BossIcon } from './Names';
import { messagesOf, tr, useMessages, type Loc } from '../i18n';
import { tuningMsg } from './RuleTuning.i18n';
import { Hint } from './ui/Hint';
import { useCollapsed } from './CollapsiblePanel';
import { AliasInput, defaultLevel, LevelIcon, LevelPicker, LevelTable } from './MechanicLevel';
import { EnemySpellsTable } from './EnemySpellsTable';

/** Nome do tipo de regra no idioma atual. */
export const kindLabel = (kind: string) => messagesOf(tuningMsg).kinds[kind] ?? kind;

const ROLES = [
  { value: 'tank', label: 'Tank' },
  { value: 'healer', label: 'Healer' },
  { value: 'dps', label: 'DPS' },
];

/** Campos do Avançado (mudam a análise). */
const ADVANCED: (keyof MechanicTuning)[] = ['enabled', 'tolerance', 'warn_stacks', 'lethal_stacks', 'max_delay', 'target_s', 'max_s', 'roles', 'tip', 'message'];

type Filter = 'all' | 'failed' | 'tuned' | 'hidden';

/** Spell que representa a regra (o ícone), quando ela não apareceu nos pulls. */
function ruleSpell(m: RuleMechanic): number | null {
  const d = (m.detect ?? {}) as Record<string, unknown>;
  for (const k of ['damage_ids', 'aura_id', 'hit_aura_id', 'cast_id', 'fail_ids', 'fail_aura_ids', 'soak_aura_id', 'enrage_aura_id']) {
    const v = d[k];
    if (typeof v === 'number') return v;
    if (Array.isArray(v) && typeof v[0] === 'number') return v[0];
  }
  return null;
}

/**
 * `pulls`: os pulls deste boss na noite aberta (já com a camada de leitura), para "falhou em X de Y".
 * `onReanalyze`: o Avançado mudou a análise.
 */
export function BossMechanics({ pulls, onReanalyze, onClose }: { pulls: Pull[]; onReanalyze?: () => void; onClose: () => void }) {
  const t = useMessages(tuningMsg);
  const lv = useMessages(levelMsg);
  const pull = pulls[0];
  const enc = pull.encounterId;
  useMechanicViewVersion();
  const [rules, setRules] = useState<BossRules | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [tableOpen, toggleTable] = useCollapsed('mechanics.levels', true, true);
  const [tracking, setTracking] = useState(false);

  useEffect(() => {
    let alive = true;
    // os ajustes têm de estar lidos antes de editar (senão salvar apagaria os outros)
    Promise.all([rulesGet(pull), loadMechanicViews()])
      .then(([r]) => alive && setRules(r))
      .catch((e) => alive && setError(String(e)));
    return () => {
      alive = false;
    };
  }, [enc]); // eslint-disable-line react-hooks/exhaustive-deps

  // falhas por mecânica na noite aberta
  const stats = useMemo(() => {
    const out = new Map<string, number>();
    for (const p of pulls) for (const m of p.mechanics) if (m.failures > 0) out.set(m.key, (out.get(m.key) ?? 0) + 1);
    return out;
  }, [pulls]);
  const tuning = tuningOf(enc, rules?.name);
  const custom = tuning.custom;
  const rows = useMemo(() => [...(rules?.mechanics ?? []), ...custom.map((c) => ({ ...c, custom: true }))], [rules, custom]);
  const severityOf = (m: RuleMechanic) => (m.severity ?? 'minor') as MechanicSeverity;
  const levelOfRow = (m: RuleMechanic) => levelOf(enc, m.key, pull.difficultyId, severityOf(m));
  // o grupo de cada linha fica o da abertura da tela: mudar o nível não tira a linha debaixo do mouse
  const groupAt = useRef(new Map<string, MechanicLevel>());
  for (const m of rows) if (!groupAt.current.has(m.key)) groupAt.current.set(m.key, levelOfRow(m));
  const [filter, setFilter] = useState<Filter | null>(null);
  const active: Filter = filter ?? (stats.size > 0 ? 'failed' : 'all');

  if (error) return <p className="bad pad">{error}</p>;
  if (!rules) return <p className="muted pad">{t.reading}</p>;

  const tunedKeys = Object.keys(tuning.mechanics);
  // boss sem regra do app nem do usuário (o guia mostra a lista de habilidades já aberta)
  const noRules = rules.mechanics.length === 0 && !custom.length;
  const q = query.trim().toLowerCase();
  const shown = rows.filter((m) => {
    if (q) {
      const d = displayName(enc, m.key, m.name, (m as RuleMechanic).callout as Loc | undefined);
      if (!`${d.name} ${d.original}`.toLowerCase().includes(q)) return false;
    }
    if (active === 'failed') return stats.has(m.key);
    if (active === 'tuned') return tunedKeys.includes(m.key);
    if (active === 'hidden') return levelOfRow(m) === 'hidden';
    return true;
  });
  const groups = LEVELS.map((l) => ({ level: l, items: shown.filter((m) => groupAt.current.get(m.key) === l) })).filter((g) => g.items.length);
  const counts: Record<Filter, number> = {
    all: rows.length,
    failed: rows.filter((m) => stats.has(m.key)).length,
    tuned: tunedKeys.length,
    hidden: rows.filter((m) => levelOfRow(m) === 'hidden').length,
  };

  async function replaceAll(next: Tuning, text: string) {
    try {
      await saveTuning(next);
      setMsg({ ok: true, text });
      onReanalyze?.();
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    }
  }

  return (
    <div className="rule-tuning boss-mechanics">
      <header className="rule-tuning-head">
        <div>
          <h3 className="boss-mechanics-title">
            <BossIcon encounterId={enc} size={20} /> {t.title(rules.name)} <Hint>{t.intro}</Hint>
          </h3>
          <span className="muted small">{tunedKeys.length ? t.tuned(tunedKeys.length) : t.defaults}</span>
        </div>
        <div className="rule-tuning-actions">
          <button
            className="btn sm"
            disabled={!tunedKeys.length && !custom.length}
            title={tunedKeys.length || custom.length ? t.exportTitle : t.exportNone}
            onClick={() => saveJson(exportTuning(tuning, rules.name), t.exportFile(fileSlug(rules.name))).catch((e) => setMsg({ ok: false, text: String(e) }))}
          >
            <Download size={14} strokeWidth={1.5} aria-hidden /> {t.export}
          </button>
          {!readOnly && (
            <label className="btn sm" title={t.importTitle}>
              <Upload size={14} strokeWidth={1.5} aria-hidden /> {t.import}
              <input
                type="file"
                accept=".json,application/json"
                hidden
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  try {
                    await replaceAll(parseTuningFile(await file.text(), enc), t.importedSaved);
                  } catch (err) {
                    setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
                  }
                }}
              />
            </label>
          )}
          {!readOnly && tunedKeys.length > 0 && (
            <button className="btn sm" onClick={() => replaceAll({ ...tuning, mechanics: {} }, t.reset)}>
              <RotateCcw size={14} strokeWidth={1.5} aria-hidden /> {t.restore}
            </button>
          )}
          <button className="btn sm" onClick={onClose}>
            {t.close}
          </button>
        </div>
      </header>

      {!noRules && (
      <>
      <section className="level-table-wrap">
        <button className="link small" aria-expanded={tableOpen} onClick={toggleTable}>
          <ChevronDown size={13} strokeWidth={1.75} className={`chev-down ${tableOpen ? 'open' : ''}`} aria-hidden /> {t.table}
        </button>
        {tableOpen && <LevelTable />}
      </section>

      <div className="boss-mechanics-filters">
        <label className="search-field">
          <Search size={14} strokeWidth={1.75} aria-hidden />
          <input className="text-input sm" type="search" value={query} placeholder={t.search} aria-label={t.search} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="chips" role="radiogroup" aria-label={t.search}>
          {(['failed', 'all', 'tuned', 'hidden'] as Filter[]).map((f) => (
            <button key={f} role="radio" aria-checked={active === f} className={active === f ? 'active' : ''} onClick={() => setFilter(f)} disabled={f !== 'all' && counts[f] === 0}>
              {t.filters[f]} <span className="num muted">{counts[f]}</span>
            </button>
          ))}
        </div>
      </div>

      </>
      )}

      {groups.length === 0 && <p className="muted small">{noRules ? t.noRules : t.noMatch}</p>}
      {groups.map((g) => (
        <section key={g.level} className="boss-mechanics-group" aria-label={lv.level[g.level]}>
          <h4 className={`level-chip level-${g.level}`}>
            <LevelIcon level={g.level} /> {lv.level[g.level]} <span className="num muted">{g.items.length}</span>
          </h4>
          <div className="rule-rows" role="list">
            {g.items.sort((a, b) => LEVEL_RANK[levelOfRow(a)] - LEVEL_RANK[levelOfRow(b)] || a.name.localeCompare(b.name)).map((m) => (
              <MechanicRow
                key={m.key}
                pull={pull}
                m={m}
                spellId={mechanicSpellId(pulls, m.key) ?? ruleSpell(m)}
                failed={stats.get(m.key) ?? 0}
                total={pulls.length}
                bossName={rules.name}
                open={open === m.key}
                onToggleOpen={() => setOpen(open === m.key ? null : m.key)}
                onApplied={(text) => {
                  setMsg({ ok: true, text });
                  onReanalyze?.();
                }}
                onError={(text) => setMsg({ ok: false, text })}
              />
            ))}
          </div>
        </section>
      ))}

      {custom.length > 0 && (
        <section className="custom-rules">
          <h4>
            {t.yourRules} <Hint>{t.yourRulesHint}</Hint>
          </h4>
          <ul className="plain">
            {custom.map((c) => (
              <li key={c.key} className="custom-rule">
                <span>
                  <strong>{displayName(enc, c.key, c.name).name}</strong> <span className="muted small">· {kindLabel(c.type)}</span>
                </span>
                {!readOnly && (
                  <button className="link small" onClick={() => replaceAll({ ...tuning, custom: custom.filter((x) => x.key !== c.key) }, t.saved)}>
                    {t.delete}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {!readOnly && pull.enemySpells?.length > 0 && (
        <section className="track-more">
          {!noRules && (
            <button className="btn sm ghost" aria-expanded={tracking} onClick={() => setTracking(!tracking)}>
              <Plus size={14} strokeWidth={1.75} aria-hidden /> {t.track}
            </button>
          )}
          {(tracking || noRules) && (
            <>
              {!noRules && <p className="muted small">{t.trackHint}</p>}
              {/* boss sem regra: o guia da primeira regra, com o nível do tipo (não Só dados) */}
              <EnemySpellsTable pull={pull} onRulesChanged={() => onReanalyze?.()} initialSeverity={noRules ? undefined : 'none'} hideIntro guide={noRules} />
            </>
          )}
        </section>
      )}

      {msg && <p className={`small ${msg.ok ? 'ok-text' : 'bad'}`} role="status">{msg.text}</p>}
    </div>
  );
}

function MechanicRow({
  pull,
  m,
  spellId,
  failed,
  total,
  bossName,
  open,
  onToggleOpen,
  onApplied,
  onError,
}: {
  pull: Pull;
  m: RuleMechanic & { custom?: boolean };
  spellId: number | null;
  failed: number;
  total: number;
  bossName: string;
  open: boolean;
  onToggleOpen: () => void;
  onApplied: (text: string) => void;
  onError: (text: string) => void;
}) {
  const t = useMessages(tuningMsg);
  const lv = useMessages(levelMsg);
  const enc = pull.encounterId;
  const severity = (m.severity ?? 'minor') as MechanicSeverity;
  const level = levelOf(enc, m.key, pull.difficultyId, severity);
  const def = defaultLevel(enc, m.key, pull.difficultyId, severity);
  const view = viewTuning(enc, m.key);
  const ov = tuningOf(enc, bossName).mechanics[m.key];
  const tuned = !!ov && Object.keys(ov).length > 0;
  const focus = !!view?.focus;
  const { name, original } = displayName(enc, m.key, m.name, (m.callout as Loc | undefined) ?? null);
  const set = (patch: Parameters<typeof setMechanicView>[2]) => setMechanicView(enc, m.key, patch, bossName).catch((e) => onError(String(e)));
  const choose = (l: MechanicLevel) => set(l === def ? { severity: undefined, hidden: undefined } : levelPatch(l));
  const resetAll = () => {
    const next = tuningOf(enc, bossName);
    delete next.mechanics[m.key];
    const analysis = ADVANCED.some((f) => ov?.[f] !== undefined);
    saveTuning(next)
      .then(() => analysis && onApplied(t.reset))
      .catch((e) => onError(String(e)));
  };

  return (
    <div className={`rule-row ${level === 'hidden' ? 'off' : ''} ${tuned ? 'tuned' : ''}`} role="listitem">
      <div className="rule-line mech-line">
        <span className="mech-names">
          <SpellIcon spellId={spellId} size={22} />
          <span className="mech-name-stack">
            <AliasInput encounterId={enc} mechKey={m.key} original={original} callout={(m.callout as Loc | undefined) ?? null} bossName={bossName} />
            <span className="muted small mech-original">
              {original !== name ? original : null}
              {original !== name ? ' · ' : ''}
              {kindLabel(m.type)}
              {m.difficulty?.length ? ` · ${(m.difficulty as string[]).join('/')}` : ''}
            </span>
          </span>
        </span>
        <span className="mech-controls">
        {total > 0 && (
          <span className="mech-fail" title={t.failedIn(failed, total)}>
            <span className="mech-fail-bar" aria-hidden>
              <span style={{ width: `${Math.round((failed / total) * 100)}%` }} />
            </span>
            <span className="num small muted">
              {failed}/{total}
            </span>
          </span>
        )}
        <LevelPicker value={level} def={def} onChange={choose} label={lv.level[level]} />
        <button className={`icon-btn sm focus-star ${focus ? 'on' : ''}`} onClick={() => set({ focus: !focus })} aria-pressed={focus} title={t.focus} disabled={readOnly}>
          <Star size={15} strokeWidth={1.75} fill={focus ? 'currentColor' : 'none'} aria-hidden />
        </button>
        {/* sempre no lugar (invisível sem ajuste) para as colunas não pularem */}
        <button className={`icon-btn sm ${tuned && !readOnly ? '' : 'invisible'}`} onClick={resetAll} title={`${t.backToDefault} · ${lv.defaultIs(lv.level[def])}`} tabIndex={tuned ? 0 : -1} aria-hidden={!tuned}>
          <RotateCcw size={14} strokeWidth={1.5} aria-hidden />
        </button>
        <button className="icon-btn sm" onClick={onToggleOpen} aria-expanded={open} title={t.advanced}>
          <ChevronDown size={15} strokeWidth={1.5} className={`chev-down ${open ? 'open' : ''}`} aria-hidden />
        </button>
        </span>
      </div>
      {open && <Advanced pull={pull} m={m} bossName={bossName} onApplied={onApplied} onError={onError} />}
    </div>
  );
}

/** Campos que mudam a análise: rascunho local, "Aplicar e reanalisar". */
function Advanced({ pull, m, bossName, onApplied, onError }: { pull: Pull; m: RuleMechanic; bossName: string; onApplied: (text: string) => void; onError: (text: string) => void }) {
  const t = useMessages(tuningMsg);
  const enc = pull.encounterId;
  const saved = tuningOf(enc, bossName).mechanics[m.key] ?? {};
  const [ov, setOv] = useState<MechanicTuning>(() => Object.fromEntries(ADVANCED.filter((f) => saved[f] !== undefined).map((f) => [f, saved[f]])));
  const [busy, setBusy] = useState(false);
  const change = (patch: MechanicTuning) => setOv((o) => ({ ...o, ...patch }));
  const enabled = ov.enabled !== false;
  const num = (v: string) => (v === '' ? undefined : Math.max(0, Number(v)));
  const roles = effective(m, ov, 'roles') ?? [];
  const toggleRole = (r: string) => {
    const cur = roles.length ? roles : ROLES.map((x) => x.value);
    const next = cur.includes(r) ? cur.filter((x) => x !== r) : [...cur, r];
    change({ roles: next.length === ROLES.length ? [] : next });
  };
  const dirty = ADVANCED.some((f) => JSON.stringify(ov[f] ?? null) !== JSON.stringify(saved[f] ?? null));

  async function apply() {
    setBusy(true);
    try {
      const next = tuningOf(enc, bossName);
      const cur: MechanicTuning = { ...(next.mechanics[m.key] ?? {}) };
      for (const f of ADVANCED) {
        const v = ov[f];
        const same = JSON.stringify(v) === JSON.stringify(m[f]) || ((f === 'tip' || f === 'message') && v === tr(m[f] as never));
        if (v === undefined || v === '' || same || (f === 'enabled' && v === true)) delete cur[f];
        else (cur as Record<string, unknown>)[f] = v;
      }
      if (Object.keys(cur).length) next.mechanics[m.key] = cur;
      else delete next.mechanics[m.key];
      await saveTuning(next);
      onApplied(t.saved);
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rule-detail">
      <p className="muted small">{t.advancedNote}</p>
      <label className="switch-field small">
        <span className="switch">
          <input type="checkbox" checked={enabled} onChange={(e) => change({ enabled: e.target.checked })} disabled={readOnly} />
          <span aria-hidden />
        </span>
        {t.analyze}
      </label>
      {!enabled && <p className="small warn-text">{t.analyzeOff}</p>}
      <div className="rule-fields">
        {PER_HIT.has(m.type) && (
          <label className="field sm">
            {t.tolerance}
            <input className="text-input" type="number" min={0} value={effective(m, ov, 'tolerance') ?? 0} onChange={(e) => change({ tolerance: num(e.target.value) })} />
          </label>
        )}
        {m.type === 'stack_limit' && (
          <>
            <label className="field sm">
              {t.warnStacks}
              <input className="text-input" type="number" min={0} value={effective(m, ov, 'warn_stacks') ?? ''} placeholder={t.noWarning} onChange={(e) => change({ warn_stacks: num(e.target.value) })} />
            </label>
            <label className="field sm">
              {t.lethalStacks}
              <input className="text-input" type="number" min={0} value={effective(m, ov, 'lethal_stacks') ?? ''} onChange={(e) => change({ lethal_stacks: num(e.target.value) })} />
            </label>
          </>
        )}
        {m.type === 'dispel' && (
          <label className="field sm">
            {t.maxDelay}
            <input className="text-input" type="number" min={0} step={0.5} value={effective(m, ov, 'max_delay') ?? ''} onChange={(e) => change({ max_delay: num(e.target.value) })} />
          </label>
        )}
        {m.type === 'phase_duration' && (
          <>
            <label className="field sm">
              {t.targetS}
              <input className="text-input" type="number" min={0} step={0.5} value={effective(m, ov, 'target_s') ?? ''} onChange={(e) => change({ target_s: num(e.target.value) })} />
            </label>
            <label className="field sm">
              {t.maxS}
              <input className="text-input" type="number" min={0} step={0.5} value={effective(m, ov, 'max_s') ?? ''} onChange={(e) => change({ max_s: num(e.target.value) })} />
            </label>
          </>
        )}
        <div className="field sm">
          {t.blame}
          <div className="chips">
            {ROLES.map((r) => {
              const on = roles.length === 0 || roles.includes(r.value);
              return (
                <button key={r.value} className={on ? 'active' : ''} aria-pressed={on} onClick={() => toggleRole(r.value)}>
                  {r.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>
      {m.overrides && Object.values(m.overrides).some((o) => o.severity != null) && (
        <p className="muted small">
          {t.perDifficulty(
            Object.entries(m.overrides)
              .filter(([, o]) => o.severity != null)
              .map(([d, o]) => `${d}: ${messagesOf(levelMsg).level[o.severity as MechanicLevel] ?? o.severity}`)
              .join(', '),
          )}
        </p>
      )}
      <label className="field">
        {t.tip}
        <input className="text-input" value={effective(m, ov, 'tip') ?? ''} onChange={(e) => change({ tip: e.target.value })} />
      </label>
      <label className="field">
        {t.message} <span className="muted small">— {'{player}'} {'{count}'} {'{stacks}'}</span>
        <input className="text-input" value={effective(m, ov, 'message') ?? ''} onChange={(e) => change({ message: e.target.value })} />
      </label>
      <p className="muted small">{t.customTextNote}</p>
      {m.notes && <p className="muted small">{t.ruleNote(tr(m.notes))}</p>}
      {!readOnly && (
        <div className="dialog-actions">
          <span className="topbar-spacer" />
          <button className="btn primary sm" onClick={apply} disabled={busy || !dirty}>
            {busy ? t.saving : t.apply}
          </button>
        </div>
      )}
    </div>
  );
}
