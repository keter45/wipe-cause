import { useEffect, useMemo, useState } from 'react';
import type { Pull } from '../types';
import { groupByBoss, summarizeNight } from '../lib/night';
import { dungeonsOnly, raidOnly } from '../lib/content';
import { BossName } from './Names';
import { ShareMenu } from './share/ShareMenu';
import { BossMetrics } from './BossMetrics';
import { bossPosts, nightPosts } from '../lib/sharePosts';
import { withErrorBoundary } from './ErrorBoundary';
import { bossPayload } from '../lib/discord';
import { messagesOf, useLocale, useMessages } from '../i18n';
import { nightMsg } from './NightSummary.i18n';
import { bossSections, nightSections } from './SummaryPanels';
import { PickContext, ShareSlot, usePagePick } from './share/ShareSlot';
import { PagePicker } from './share/PagePicker';
import type { PageSection } from '../lib/pageShare';
import { BOSS_METRICS_EVENT } from '../lib/bossMetrics';
import { BossMechanics } from './BossMechanics';
import { readOnly } from '../lib/api';
import { SlidersHorizontal, Swords } from 'lucide-react';
import { EmptyState } from './ui/EmptyState';

interface Props {
  pulls: Pull[];
  onSelectPull: (id: number) => void;
  /** o relatório está ao vivo (versão nova da note de CDs começa no pull seguinte) */
  live?: boolean;
}

/** Um cartão da tela, com a caixinha do Compartilhar no modo de escolher. */
function slotOf(sections: PageSection[]) {
  const byId = new Map(sections.map((s) => [s.id, s]));
  return function Slot(id: string) {
    const s = byId.get(id);
    return s ? <ShareSlot key={id} id={id}>{s.render()}</ShareSlot> : null;
  };
}

/** Visão geral da noite: tempo e downtime da raid inteira e um card por boss. */
function NightOverviewInner({ pulls: allPulls, onSelectPull, onSelectBoss }: Props & { onSelectBoss: (key: string) => void }) {
  // o foco é raid: masmorras (M+) não entram no tempo de raid nem nos cards
  const pulls = useMemo(() => raidOnly(allPulls), [allPulls]);
  const dungeonBosses = useMemo(() => groupByBoss(dungeonsOnly(allPulls)).length, [allPulls]);
  const s = useMemo(() => summarizeNight(pulls), [pulls]);
  const bosses = useMemo(() => groupByBoss(pulls).length, [pulls]);
  const locale = useLocale();
  const sections = useMemo(() => nightSections(allPulls, { onSelectPull, onSelectBoss }), [allPulls, onSelectPull, onSelectBoss, locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = usePagePick('night', sections);
  const t = useMessages(nightMsg);

  if (!pulls.length) return <EmptyState icon={Swords}>{dungeonBosses ? t.onlyDungeons(dungeonBosses) : t.noPulls}</EmptyState>;
  const slot = slotOf(sections);

  return (
    <PickContext.Provider value={pick}>
      <div className={`night ${pick.active ? 'picking' : ''}`}>
        <header className="night-head">
          <h2>{t.nightTitle}</h2>
          <span className="head-actions">
            <span className="muted small">{t.nightCounts(bosses, s.pulls.length, s.kills)}</span>
            <ShareMenu posts={(detail) => nightPosts(allPulls, detail)} page={{ marked: pick.marked.length, onChoose: () => pick.setActive(true) }} />
          </span>
        </header>

        {slot('night.time')}
        {slot('night.bosses')}

        {dungeonBosses > 0 && <p className="muted small">{t.alsoDungeons(dungeonBosses)}</p>}

        {slot('night.timeline')}
        {slot('night.deaths')}
        <PagePicker state={pick} posts={() => nightPosts(allPulls, 'summary')} />
      </div>
    </PickContext.Provider>
  );
}

/** Resumo de um boss: stats, maior causa, progresso, vilões/mocinhos, downtime e placar. `onRulesChanged`: o Avançado das mecânicas mudou a análise. */
function BossSummaryInner({ title, pulls, onSelectPull, live, onRulesChanged }: Props & { title: string; onRulesChanged?: () => void }) {
  const [mechanics, setMechanics] = useState(false);
  const s = useMemo(() => summarizeNight(pulls), [pulls]);
  const locale = useLocale();
  // a escolha de métricas muda as seções: o painel avisa e a lista é refeita
  const [metricsVersion, setMetricsVersion] = useState(0);
  useEffect(() => {
    const bump = () => setMetricsVersion((v) => v + 1);
    window.addEventListener(BOSS_METRICS_EVENT, bump);
    return () => window.removeEventListener(BOSS_METRICS_EVENT, bump);
  }, []);
  const sections = useMemo(() => bossSections(pulls, { onSelectPull, live }), [pulls, onSelectPull, live, locale, metricsVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = usePagePick('boss', sections);
  const t = useMessages(nightMsg);

  if (!pulls.length) return <EmptyState icon={Swords}>{t.noBossPulls(title)}</EmptyState>;
  const slot = slotOf(sections);
  if (mechanics) return <BossMechanics pulls={pulls} onReanalyze={onRulesChanged} onClose={() => setMechanics(false)} />;

  return (
    <PickContext.Provider value={pick}>
      <div className={`night ${pick.active ? 'picking' : ''}`}>
        <header className="night-head">
          <h2>
            <BossName encounterId={pulls[0]?.encounterId} name={title} size={26} />
          </h2>
          <span className="head-actions">
            {!readOnly && (
              <button className="btn sm" onClick={() => setMechanics(true)} title={t.mechanicsTitle}>
                <SlidersHorizontal size={14} strokeWidth={1.5} aria-hidden /> {t.mechanics}
              </button>
            )}
            <ShareMenu discord={() => bossPayload(title, s)} posts={(detail) => bossPosts(title, pulls, detail)} page={{ marked: pick.marked.length, onChoose: () => pick.setActive(true) }} />
          </span>
        </header>

        {slot('boss.stats')}
        {slot('boss.topCause')}
        {slot('boss.progress')}

        {/* cada cartão de métrica é um ShareSlot (metricSectionId) dentro do painel */}
        <BossMetrics pulls={s.pulls} onSelectPull={onSelectPull} />
        {slot('boss.phases')}
        {slot('boss.stacks')}

        <div className="two-col">
          {slot('boss.causes')}
          {slot('boss.timeline')}
        </div>

        <div className="two-col">
          {slot('boss.villains')}
          {slot('boss.heroes')}
        </div>

        {slot('boss.bot')}
        {slot('boss.scoreboard')}
        {slot('boss.healNote')}
        <PagePicker state={pick} posts={() => bossPosts(title, pulls, 'summary')} />
      </div>
    </PickContext.Provider>
  );
}

export const NightOverview = withErrorBoundary(NightOverviewInner, () => messagesOf(nightMsg).errorNight);
export const BossSummary = withErrorBoundary(BossSummaryInner, () => messagesOf(nightMsg).errorBoss);
