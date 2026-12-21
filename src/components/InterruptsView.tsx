import { Zap } from 'lucide-react';
import { useState } from 'react';
import type { PlayerStats, Pull } from '../types';
import { classColor, mmss, shortName } from '../lib/format';
import { SpellIcon, SpellName } from './SpellIcon';
import { AssignmentsPanel } from './AssignmentsPanel';
import { useMessages } from '../i18n';
import { interruptsMsg } from './InterruptsView.i18n';
import { Hint } from './ui/Hint';
import { RowButton } from './ui/RowButton';
import { EmptyState } from './ui/EmptyState';

/** Casts interrompíveis (cortados ao menos uma vez no log) e quem cortou / quem não. */
export function InterruptsView({ pull, nightPulls, live = false }: { pull: Pull; nightPulls?: Pull[]; live?: boolean }) {
  const t = useMessages(interruptsMsg);
  const [open, setOpen] = useState<string | null>(null);
  const spells = pull.enemySpells.filter((e) => e.interruptible);
  const kickers = [...pull.players]
    .filter((p) => p.canInterrupt || p.interruptAttempts > 0)
    .sort((a, b) => b.interrupts - a.interrupts || a.name.localeCompare(b.name));
  const idle = kickers.filter((p) => p.interrupts === 0);

  if (spells.length === 0 && kickers.every((p) => p.interruptAttempts === 0)) {
    return <EmptyState icon={Zap}>{t.none}</EmptyState>;
  }

  return (
    <div className="interrupts">
      <AssignmentsPanel pull={pull} nightPulls={nightPulls ?? [pull]} live={live} />
      {spells.length > 0 && (
        <table className="spells">
          <thead>
            <tr>
              <th>{t.enemyCast}</th>
              <th className="num">{t.kicked}</th>
              <th className="num">{t.passed}</th>
              <th className="num">{t.kickedPct}</th>
            </tr>
          </thead>
          <tbody>
            {spells.map((s) => {
              const total = s.interrupted + s.casts;
              return (
                <tr key={s.spellId}>
                  <td>
                    <SpellName spellId={s.spellId} name={s.name} /> <span className="muted small">({s.sources.join(', ')})</span>
                  </td>
                  <td className="num">{s.interrupted}</td>
                  <td className={`num ${s.casts ? 'bad' : ''}`}>{s.casts}</td>
                  <td className="num">{total ? Math.round((s.interrupted / total) * 100) : 0}%</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {idle.length > 0 && (
        <p className="recap-note">
          <strong className="bad">{t.idle}</strong> <span className="muted">{t.hadKick}</span>{' '}
          {idle.map((p) => (
            <span key={p.guid} className="chip" style={{ color: classColor(p.class) }}>
              {shortName(p.name)}
              {p.interruptAttempts > 0 ? t.attempts(p.interruptAttempts) : ''}
            </span>
          ))}
        </p>
      )}

      <table className="players">
        <thead>
          <tr>
            <th>{t.player}</th>
            <th className="num">{t.kicks}</th>
            <th className="num">{t.tries}</th>
            <th className="num">
              {t.wasted} <Hint>{t.wastedNote}</Hint>
            </th>
          </tr>
        </thead>
        <tbody>
          {kickers.map((p) => (
            <KickerRow key={p.guid} p={p} open={open === p.guid} onToggle={() => setOpen(open === p.guid ? null : p.guid)} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function KickerRow({ p, open, onToggle }: { p: PlayerStats; open: boolean; onToggle: () => void }) {
  const t = useMessages(interruptsMsg);
  const wasted = p.interruptAttempts - p.interrupts;
  const name = <span style={{ color: classColor(p.class) }}>{shortName(p.name)}</span>;
  // sem kick nenhum não há o que abrir: a linha não promete detalhe
  const hasLog = p.interruptLog.length > 0;
  return (
    <>
      <tr className={hasLog ? 'player-row' : ''} onClick={hasLog ? onToggle : undefined}>
        <td>{hasLog ? <RowButton expanded={open}>{name}</RowButton> : name}</td>
        <td className={`num ${p.interrupts === 0 ? 'bad' : ''}`}>{p.interrupts}</td>
        <td className="num">{p.interruptAttempts}</td>
        <td className="num muted">{wasted || ''}</td>
      </tr>
      {open && hasLog && (
        <tr className="player-detail">
          <td colSpan={4}>
            <ul className="plain small">
              {p.interruptLog.map((u, i) => (
                <li key={i}>
                  <span className="muted">{mmss(u.t)}</span> <SpellIcon spellId={u.spellId} size={16} /> {u.spell} →{' '}
                  {u.targetSpell ? (
                    <SpellName spellId={u.targetSpellId} name={u.targetSpell} size={16} />
                  ) : (
                    <span className="muted">{t.missed}</span>
                  )}
                </li>
              ))}
            </ul>
          </td>
        </tr>
      )}
    </>
  );
}
