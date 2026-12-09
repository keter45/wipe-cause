// Blocos do try no início do link de visualização, no mesmo desenho da página (ícone + nome ·
// barra · número): as métricas do grupo que quem compartilha escolheu e os CDs da note de cura (quem
// não usou ou usou fora de hora).

import { useMemo } from 'react';
import { Play, ShieldOff, Swords } from 'lucide-react';
import type { Pull } from '../../types';
import { metricNight, savedBossMetrics } from '../../lib/bossMetrics';
import { classColor, num, shortName } from '../../lib/format';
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
