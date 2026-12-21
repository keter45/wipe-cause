// Blocos do try no início do link de visualização, no mesmo desenho da página (ícone + nome ·
// barra · número): as métricas do grupo que quem compartilha escolheu e os CDs da note de cura (quem
// não usou ou usou fora de hora).

import { useMemo } from 'react';
import { CheckCircle2, Play, ShieldOff, Skull, Swords, User } from 'lucide-react';
import type { Pull } from '../../types';
import { metricNight, savedBossMetrics } from '../../lib/bossMetrics';
import { classColor, mmss, num, shortName } from '../../lib/format';
import { lateDeath, myDeaths, myMechanicFailures } from '../../lib/solo';
import { PlayerName } from '../Names';
import { SpellName } from '../SpellIcon';
import { useMessages } from '../../i18n';
import { viewerHomeMsg } from './ViewerHome.i18n';
import { bossMetricsMsg } from '../BossMetrics.i18n';

/** ▶ que leva o replay do card de baixo até o momento. */
export function PlayAt({ onPlay, stop = false }: { onPlay: () => void; stop?: boolean }) {
  const t = useMessages(viewerHomeMsg);
  return (
    <button
      className="icon-btn sm vh-play"
      onClick={(e) => {
        // dentro de uma linha clicável: um clique só
        if (stop) e.stopPropagation();
        onPlay();
      }}
      title={t.playHere}
      aria-label={t.playHere}
    >
      <Play size={13} strokeWidth={2} aria-hidden />
    </button>
  );
}

// ---------------------------------------------------------------- métricas do grupo

interface TryMetric {
  key: string;
  name: string;
  spellId: number | null;
  yd: boolean;
  /** dano em alvo numa janela (mais é melhor) */
  dmg: boolean;
  /** neste try (null = a mecânica não foi avaliada nele) */
  count: number | null;
  /** o pior try da noite, para a barra dizer se este foi bom ou ruim */
  worst: number;
  people: { guid: string; name: string; class: string | null; count: number }[];
}

/**
 * As métricas escolhidas no resumo do boss, só do try visto: quantas vezes neste try (barra na
 * escala do pior try da noite) e quem errou nele.
 */
export function TryMetrics({ pulls, pull }: { pulls: Pull[]; pull: Pull }) {
  const t = useMessages(viewerHomeMsg);
  const bm = useMessages(bossMetricsMsg);
  const encounterId = pull.encounterId;
  const rows = useMemo((): TryMetric[] => {
    if (encounterId == null) return [];
    return savedBossMetrics(encounterId).flatMap((key) => {
      const night = metricNight(pulls, key);
      if (!night) return [];
      const here = metricNight([pull], key);
      const who = here ? (here.collective ? here.helpers : here.players) : [];
      return [
        {
          key,
          name: night.name,
          spellId: night.spellId,
          yd: night.unit === 'yd',
          dmg: night.unit === 'dmg',
          count: here ? here.total : null,
          worst: Math.max(1, ...night.perPull.map((x) => x.failures)),
          people: who.slice(0, 4).map((p) => ({ guid: p.guid, name: p.name, class: p.class, count: p.count })),
        },
      ];
    });
  }, [pulls, pull, encounterId]);
  if (!rows.length) return null;
  // os mesmos números dos cartões de métrica
  const fmt = (m: TryMetric, n: number) => (m.dmg ? num(n) : m.yd ? bm.yards(Math.round(n)) : bm.times(n));
  return (
    <div className="vh-mistakes">
      <span className="muted small">{t.metrics}</span>
      <ul>
        {rows.map((m) => (
          <li key={m.key} className="vh-metric-row">
            <div className="vh-row">
              {m.dmg ? (
                <span className="vh-metric-name">
                  <Swords size={18} strokeWidth={1.75} aria-hidden /> {m.name}
                </span>
              ) : m.spellId != null ? (
                <SpellName spellId={m.spellId} name={m.name} size={22} />
              ) : (
                // métrica sem habilidade (mortes sem pot/defensivo): ícone de escudo no lugar
                <span className="vh-metric-name">
                  <ShieldOff size={20} strokeWidth={1.5} aria-hidden /> {m.name}
                </span>
              )}
              <span className={`vh-row-bar ${m.dmg ? 'ok' : ''}`} aria-hidden>
                <span style={{ width: `${((m.count ?? 0) / m.worst) * 100}%` }} />
              </span>
              <span className={`tabular vh-row-n ${m.count || m.dmg ? '' : 'ok-text'}`}>{m.count == null ? '—' : fmt(m, m.count)}</span>
            </div>
            {m.people.length > 0 && (
              <div className="vh-metric-people">
                {m.people.map((p) => (
                  <span key={p.guid} className="who-chip" style={{ color: classColor(p.class) }}>
                    {shortName(p.name)} <span className="muted">{fmt(m, p.count)}</span>
                  </span>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- "Você nesta try"

/**
 * Resumo pessoal do personagem escolhido em "Quem sou eu" para o try visto: sobrevivência, erros
 * de mecânica próprios, defensivos livres ao morrer, nota da rotação e atalho direto para a aba
 * "Você" (modo solo). Sempre oferece volta em 1 clique para "Todos (visão total)".
 */
export function MyTryCard({
  pull,
  meName,
  onPick,
  onClear,
  onOpenSolo,
  onPlay,
}: {
  pull: Pull;
  meName: string | null;
  onPick: () => void;
  onClear: () => void;
  onOpenSolo: (playerName: string) => void;
  onPlay?: (t: number, guid?: string) => void;
}) {
  const t = useMessages(viewerHomeMsg);
  const player = useMemo(() => (meName ? pull.players.find((p) => p.name === meName) ?? null : null), [pull, meName]);

  if (!meName) {
    return (
      <div className="vh-me vh-me-empty">
        <span className="muted small">{t.whoPrompt}</span>
        <button className="btn sm" onClick={onPick}>
          <User size={14} strokeWidth={1.75} aria-hidden />
          {t.pickCharacter}
        </button>
      </div>
    );
  }

  if (!player) {
    return (
      <div className="vh-me vh-me-empty">
        <span className="muted small">{t.notInTry(shortName(meName))}</span>
        <span className="vh-me-actions">
          <button className="btn sm ghost" onClick={onPick}>
            {t.pickCharacter}
          </button>
          <button className="btn sm ghost" onClick={onClear}>
            {t.allShort}
          </button>
        </span>
      </div>
    );
  }

  const deaths = myDeaths({ pull, player });
  const firstDeath = deaths[0]?.death ?? null;
  const unusedDefs = firstDeath ? firstDeath.defensivesAvailable.filter((d) => d.kind === 'personal').length : 0;
  const mechFails = myMechanicFailures({ pull, player });
  const totalMistakes = mechFails.reduce((n, m) => n + m.mistakes, 0);
  const late = lateDeath({ pull, player });
  const rotScore = player.rotation?.score;

  return (
    <div className="vh-me" aria-label={t.sections.me}>
      <div className="vh-me-head">
        <span className="vh-me-who">
          <span className="muted small">{t.sections.me}</span>
          <PlayerName name={player.name} guid={player.guid} cls={player.class} />
        </span>
        <span className="vh-me-actions">
          <button className="vh-link small" onClick={() => onOpenSolo(player.name)}>
            {t.seeMyPerf} →
          </button>
          <button className="btn sm ghost" onClick={onClear}>
            {t.allShort}
          </button>
        </span>
      </div>

      <div className="vh-me-chips">
        {deaths.length === 0 && late ? (
          <span className="vh-me-chip neutral tabular" title={t.diedLateHint}>
            <Skull size={14} strokeWidth={2} aria-hidden />
            {t.diedLate(mmss(late.t))}
          </span>
        ) : deaths.length === 0 ? (
          <span className="vh-me-chip ok">
            <CheckCircle2 size={14} strokeWidth={2} aria-hidden />
            {t.survived}
          </span>
        ) : (
          <span className="vh-me-chip bad">
            <Skull size={14} strokeWidth={2} aria-hidden />
            <span>{t.myDeaths(deaths.length)}</span>
            {firstDeath?.killingBlow && (
              <>
                <span className="muted">·</span>
                <SpellName spellId={firstDeath.killingBlow.spellId} name={firstDeath.killingBlow.spellName} size={18} />
                <span className="muted tabular">{mmss(firstDeath.t)}</span>
              </>
            )}
            {onPlay && firstDeath && <PlayAt onPlay={() => onPlay(firstDeath.t, player.guid)} />}
          </span>
        )}

        {unusedDefs > 0 && (
          <span className="vh-me-chip warn">
            <ShieldOff size={14} strokeWidth={1.75} aria-hidden />
            {t.unusedDef(unusedDefs)}
          </span>
        )}

        {totalMistakes === 0 ? (
          <span className="vh-me-chip ok">
            <CheckCircle2 size={14} strokeWidth={2} aria-hidden />
            {t.noPersonalMistakes}
          </span>
        ) : (
          <span className="vh-me-chip warn">
            <span>{t.personalMistakes(totalMistakes)}</span>
            {mechFails.slice(0, 2).map((f) => (
              <span key={f.mechanic.key} className="vh-me-mech">
                <SpellName spellId={f.mechanic.spellId} name={f.mechanic.name} size={18} />
                <span className="tabular muted">{f.mistakes}×</span>
                {onPlay && f.times[0] != null && <PlayAt onPlay={() => onPlay(f.times[0], player.guid)} />}
              </span>
            ))}
          </span>
        )}

        {rotScore != null && <span className="vh-me-chip neutral tabular">{t.rotationScore(rotScore)}</span>}
      </div>
    </div>
  );
}
