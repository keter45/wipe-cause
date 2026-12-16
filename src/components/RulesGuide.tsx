// Guia da primeira regra (boss de raide sem regra do app nem do usuário): o que falta, três passos e
// as habilidades por onde começar. Ajuda no lugar do conteúdo vazio, não um tour por cima da tela.

import { Check, ListChecks, MousePointerClick, Save, Sparkles, type LucideIcon } from 'lucide-react';
import type { Pull } from '../types';
import { num } from '../lib/format';
import { suggestedSpells, type Suggestion } from '../lib/rulesGuide';
import { useMessages } from '../i18n';
import { rulesGuideMsg } from './RulesGuide.i18n';
import { SpellName } from './SpellIcon';
import { BossIcon } from './Names';

const STEP_ICONS: LucideIcon[] = [MousePointerClick, ListChecks, Save];

/** O número que fez a habilidade ser sugerida. */
export function SuggestionReason({ s }: { s: Suggestion }) {
  const t = useMessages(rulesGuideMsg);
  const n = s.reason === 'interrupt' ? String(s.spell.casts) : s.reason === 'damage' ? num(s.spell.damageToPlayers) : String(s.spell.hitsOnPlayers);
  return <span className="muted small">{t.reason[s.reason](n)}</span>;
}

/**
 * Cartão do guia. `onStart`: leva à lista de habilidades com o guia ligado. `onDismiss`: "Agora não"
 * (some deste boss).
 */
export function RulesGuide({ pull, onStart, onDismiss }: { pull: Pull; onStart: () => void; onDismiss?: () => void }) {
  const t = useMessages(rulesGuideMsg);
  const picks = suggestedSpells(pull);
  return (
    <section className="rules-guide" aria-labelledby={`rules-guide-${pull.id}`}>
      <h3 id={`rules-guide-${pull.id}`} className="rules-guide-title">
        <BossIcon encounterId={pull.encounterId} size={22} /> {t.title(pull.encounterName)}
      </h3>
      <p className="rules-guide-lead">{t.lead}</p>
      <GuideSteps />
      {picks.length > 0 && (
        <div className="rules-guide-picks">
          <span className="muted small">{t.startWith}</span>
          <ul className="plain">
            {picks.map((s) => (
              <li key={s.spell.spellId}>
                <SpellName spellId={s.spell.spellId} name={s.spell.name} size={20} /> <SuggestionReason s={s} />
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="rules-guide-actions">
        <button className="btn primary" onClick={onStart}>
          <Sparkles size={15} strokeWidth={1.75} aria-hidden /> {t.start}
        </button>
        {onDismiss && (
          <button className="btn ghost" onClick={onDismiss} title={t.notNowTitle}>
            {t.notNow}
          </button>
        )}
      </div>
    </section>
  );
}

/** Uma linha só, quando o cartão já está à vista (no veredito). */
export function RulesGuideLine({ onStart }: { onStart: () => void }) {
  const t = useMessages(rulesGuideMsg);
  return (
    <p className="pad rules-guide-line">
      <span className="muted">{t.short}</span>{' '}
      <button className="btn sm primary" onClick={onStart}>
        <Sparkles size={14} strokeWidth={1.75} aria-hidden /> {t.start}
      </button>
    </p>
  );
}

/**
 * Os três passos. Sem `current`: só a explicação (cartão). Com `current` (1–3): o passo da vez em
 * destaque e os anteriores feitos (lista de habilidades com o guia ligado).
 */
export function GuideSteps({ current }: { current?: 1 | 2 | 3 }) {
  const t = useMessages(rulesGuideMsg);
  return (
    <ol className={`guide-steps ${current ? 'live' : ''}`} aria-label={t.stepsAria}>
      {t.steps.map((s, i) => {
        const n = i + 1;
        const state = !current ? '' : n < current ? 'done' : n === current ? 'now' : 'next';
        const Icon = state === 'done' ? Check : STEP_ICONS[i];
        return (
          <li key={n} className={`guide-step ${state}`} aria-current={state === 'now' ? 'step' : undefined}>
            <span className="guide-step-num" aria-hidden>
              <Icon size={15} strokeWidth={2} />
            </span>
            <span className="guide-step-text">
              <span className="sr-only">{t.stepOf(n, t.steps.length)}: </span>
              <strong>{s.title}</strong>
              <span className="muted small">{s.text}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
