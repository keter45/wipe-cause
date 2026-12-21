import { Fragment, useEffect, useMemo, useState } from 'react';
import { Check, Plus, Swords } from 'lucide-react';
import type { MechanicSeverity, Pull } from '../types';
import { num, damageSource } from '../lib/format';
import { rulesGet, type BossRules, type RuleMechanic } from '../lib/rules';
import { displayName, levelOf, levelPatch, loadMechanicViews, setMechanicView, useMechanicViewVersion } from '../lib/mechanicView';
import type { MechanicLevel } from '../lib/mechanicLevels';
import { mechanicSpellId } from '../lib/spells';
import { reportError } from '../lib/errors';
import { SpellName } from './SpellIcon';
import { CreateRule } from './CreateRule';
import { readOnly } from '../lib/api';
import { useMessages, type Loc } from '../i18n';
import { enemySpellsMsg } from './EnemySpellsTable.i18n';
import { suggestedSpells } from '../lib/rulesGuide';
import { rulesGuideMsg } from './RulesGuide.i18n';
import { GuideSteps, SuggestionReason } from './RulesGuide';
import { defaultLevel, LevelsMenu, type LevelMenuItem } from './MechanicLevel';
import { EmptyState } from './ui/EmptyState';

/** Spell que representa a regra (o ícone), quando ela não apareceu no pull. */
function ruleSpell(m: RuleMechanic): number | null {
  const d = (m.detect ?? {}) as Record<string, unknown>;
  for (const k of ['damage_ids', 'aura_id', 'hit_aura_id', 'cast_id', 'fail_ids', 'fail_aura_ids', 'soak_aura_id', 'enrage_aura_id']) {
    const v = d[k];
    if (typeof v === 'number') return v;
    if (Array.isArray(v) && typeof v[0] === 'number') return v[0];
  }
  return null;
}

/** IDs que alguma regra do boss (do app ou do usuário) já usa. */
function coveredIds(mechs: { detect?: Record<string, unknown> }[]): Set<number> {
  const out = new Set<number>();
  for (const m of mechs)
    for (const v of Object.values(m.detect ?? {})) {
      if (typeof v === 'number') out.add(v);
      if (Array.isArray(v)) v.forEach((x) => typeof x === 'number' && out.add(x));
    }
  return out;
}

/**
 * `initialSeverity`: nível inicial da regra criada (Só dados na tela de mecânicas). `hideIntro`: sem o
 * texto de cima. `guide`: guia da primeira regra (passos, sugeridas primeiro e marcadas).
 */
export function EnemySpellsTable({
  pull,
  onRulesChanged,
  initialSeverity,
  hideIntro = false,
  guide = false,
}: {
  pull: Pull;
  onRulesChanged?: () => void;
  initialSeverity?: MechanicSeverity;
  hideIntro?: boolean;
  guide?: boolean;
}) {
  const t = useMessages(enemySpellsMsg);
  const g = useMessages(rulesGuideMsg);
  const mv = useMechanicViewVersion();
  const [rules, setRules] = useState<BossRules | null>(null);
  const [covered, setCovered] = useState<Set<number>>(new Set());
  const [creating, setCreating] = useState<number | null>(null);
  const [created, setCreated] = useState(0);
  const suggested = useMemo(() => (guide ? suggestedSpells(pull, covered) : []), [guide, pull, covered]);
  // no guia, as sugeridas vêm primeiro (na ordem da sugestão)
  const spells = useMemo(() => {
    if (!suggested.length) return pull.enemySpells;
    const first = suggested.map((s) => s.spell);
    return [...first, ...pull.enemySpells.filter((s) => !first.includes(s))];
  }, [pull.enemySpells, suggested]);
  const step: 1 | 2 | 3 = creating != null ? 2 : created > 0 ? 3 : 1;

  useEffect(() => {
    let alive = true;
    Promise.all([rulesGet(pull), loadMechanicViews()])
      .then(([r]) => {
        if (!alive) return;
        setRules(r);
        setCovered(coveredIds([...r.mechanics, ...(r.tuning?.custom ?? [])]));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [pull, created]);

  const levelItems = useMemo<LevelMenuItem[]>(() => {
    if (!rules || readOnly || hideIntro) return [];
    const list = [...rules.mechanics, ...(rules.tuning?.custom ?? [])];
    return list.map((m) => {
      const sev = (m.severity ?? 'minor') as MechanicSeverity;
      return {
        key: m.key,
        name: displayName(pull.encounterId, m.key, m.name, m.callout as Loc | undefined).name,
        spellId: mechanicSpellId(pull, m.key) ?? ruleSpell(m),
        level: levelOf(pull.encounterId, m.key, pull.difficultyId, sev),
        defaultLevel: defaultLevel(pull.encounterId, m.key, pull.difficultyId, sev),
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rules, pull, hideIntro, mv]);

  const setLevel = (key: string, level: MechanicLevel | null) => {
    setMechanicView(pull.encounterId, key, level == null ? { severity: undefined, hidden: undefined } : levelPatch(level), pull.encounterName).catch((e) => reportError(e));
  };

  if (spells.length === 0) return <EmptyState icon={Swords}>{t.none}</EmptyState>;
  return (
    <>
      {guide ? (
        <div className="guide-live">
          <div className="spells-head">
            <GuideSteps current={step} />
            {levelItems.length > 0 && <LevelsMenu items={levelItems} onSet={setLevel} openDown />}
          </div>
          <p className={step === 3 ? 'ok-text small' : 'small'} role="status">
            {g.now[step - 1]} {step === 3 && <span className="muted">{g.another}</span>}
          </p>
        </div>
      ) : (
        !hideIntro && (
          <div className="spells-head">
            <p className="muted small">{t.intro()}</p>
            {levelItems.length > 0 && <LevelsMenu items={levelItems} onSet={setLevel} openDown />}
          </div>
        )
      )}
      <div className="table-scroll">
      <table className="spells">
        <thead>
          <tr>
            <th>{t.ability}</th>
            <th>ID</th>
            <th>{t.source}</th>
            <th className="num">Casts</th>
            <th className="num">{t.hits}</th>
            <th className="num">{t.damage}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {spells.map((s) => {
            const pick = suggested.find((x) => x.spell === s);
            return (
            <Fragment key={s.spellId}>
              <tr className={pick ? 'suggested' : undefined}>
                <td>
                  <SpellName spellId={s.spellId} name={s.name} />
                  {pick && (
                    <span className="suggested-tag" title={g.suggestedTitle}>
                      {g.suggested} · <SuggestionReason s={pick} />
                    </span>
                  )}
                </td>
                <td className="muted mono">{s.spellId}</td>
                <td className="muted">{s.sources.map(damageSource).join(', ')}</td>
                <td className="num">{s.casts || ''}</td>
                <td className="num">{s.hitsOnPlayers || ''}</td>
                <td className="num">{s.damageToPlayers ? num(s.damageToPlayers) : ''}</td>
                <td className="num">
                  {covered.has(s.spellId) ? (
                    <span className="muted small rule-covered" title={t.coveredTitle}>
                      <Check size={13} strokeWidth={2} aria-hidden /> {t.covered}
                    </span>
                  ) : readOnly ? null : (
                    <button className="link small" onClick={() => setCreating(creating === s.spellId ? null : s.spellId)} aria-expanded={creating === s.spellId}>
                      <Plus size={13} strokeWidth={2} aria-hidden /> {t.create}
                    </button>
                  )}
                </td>
              </tr>
              {creating === s.spellId && (
                <tr className="create-rule-row">
                  <td colSpan={7}>
                    <CreateRule
                      pull={pull}
                      spell={s}
                      initialSeverity={initialSeverity}
                      onCancel={() => setCreating(null)}
                      onSaved={() => {
                        setCreating(null);
                        setCovered((c) => new Set(c).add(s.spellId));
                        setCreated((n) => n + 1);
                        onRulesChanged?.();
                      }}
                    />
                  </td>
                </tr>
              )}
            </Fragment>
            );
          })}
        </tbody>
      </table>
      </div>
    </>
  );
}
