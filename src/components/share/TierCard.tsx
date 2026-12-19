// Cartões do Resumo do tier (docs/designs/tier-share.md): um por seção da tela, com os mesmos
// painéis (TierPanels), parados. Cada cartão faz sentido sozinho e vira uma mensagem no Discord.

import type { ReactNode } from 'react';
import { Card, type CardDetail } from './common';
import { messagesOf, useMessages } from '../../i18n';
import { shareMsg } from './share.i18n';
import { tierMsg } from '../TierView.i18n';
import { TierAwards, TierBosses, TierHero, TierNumbers, TierTime, TierTimeline, TierTitles, TierVersus, type BossCardData } from '../TierPanels';
import type { BossProg, CompareGroup, RioRanks, TierAward, TierFacts, TierTitle, TierTimes, TypicalRange, Versus } from '../../lib/tierReview';

/** O que a tela Tier já calculou: os cartões só desenham. */
export interface TierShareData {
  raidName: string;
  /** "Midnight · Temporada 2" (docs/designs/raid-tiers.md) */
  tierName?: string;
  /** tier com várias raides: de qual raide é a colocação */
  ranksOf?: string | null;
  guild: { name: string; realm: string; region: string } | null;
  progress: string;
  lastKill: string | null;
  ranks: RioRanks | null;
  times: TierTimes;
  raidStartMs: number;
  names: Map<number, string>;
  missing: Set<string>;
  progs: BossProg[];
  versus: Versus[];
  best: Versus | null;
  typical: Map<number, TypicalRange>;
  group: CompareGroup;
  peers: number;
  cards: BossCardData[];
  awards: TierAward[];
  /** um título para cada jogador (docs/designs/tier-titles.md) */
  titles: TierTitle[];
  facts: TierFacts | null;
}

export type TierCardKind = 'opening' | 'versus' | 'bosses' | 'awards' | 'awardsGood' | 'awardsBad' | 'titles' | 'numbers';

/** Os cartões de cada versão, na ordem da tela. Resumo: 5. Completo: 7 (os prêmios viram 2). */
export function tierCards(d: TierShareData, detail: CardDetail): TierCardKind[] {
  const out: TierCardKind[] = ['opening'];
  if (d.guild && d.versus.length) out.push('versus');
  if (d.cards.length) out.push('bosses');
  if (d.awards.length) out.push(...(detail === 'full' ? (['awardsGood', 'awardsBad'] as const) : (['awards'] as const)));
  if (d.titles.length) out.push('titles');
  if (detail === 'full' && d.facts) out.push('numbers');
  return out;
}

/** O título do cartão (e da mensagem no Discord), no idioma atual. */
export function tierCardTitle(kind: TierCardKind): string {
  const t = messagesOf(tierMsg);
  switch (kind) {
    case 'opening': return messagesOf(shareMsg).tierOpening;
    case 'versus': return t.versusTitle;
    case 'bosses': return t.bossesTitle;
    case 'awards': return t.awardsTitle;
    case 'awardsGood': return `${t.awardsTitle} · ${t.awardsGood}`;
    case 'awardsBad': return `${t.awardsTitle} · ${t.awardsBad}`;
    case 'titles': return t.titlesTitle;
    case 'numbers': return t.factsTitle;
  }
}

export function TierShareCard({ d, kind, detail = 'summary' }: { d: TierShareData; kind: TierCardKind; detail?: CardDetail }) {
  const t = useMessages(tierMsg);
  const s = useMessages(shareMsg);
  const full = detail === 'full';
  const sub = d.guild ? `${d.guild.name} · ${d.guild.realm} (${d.guild.region.toUpperCase()}) · ${d.raidName}` : d.raidName;
  let body: ReactNode;
  switch (kind) {
    case 'opening':
      body = (
        <>
          <TierHero raidName={d.raidName} tierName={d.tierName} ranksOf={d.ranksOf} guild={d.guild} progress={d.progress} lastKill={d.lastKill} ranks={d.ranks} ranksState={d.ranks ? 'ready' : 'none'} />
          <TierTime times={d.times} raidStartMs={d.raidStartMs} names={d.names} missing={d.missing} calendar={full} />
          <TierTimeline progs={d.progs} versus={d.versus} times={d.times} raidStartMs={d.raidStartMs} groupLabel={t.groupMedian[d.group]} />
        </>
      );
      break;
    case 'versus':
      body = d.guild && (
        <TierVersus realm={d.guild.realm} region={d.guild.region} guild={d.guild.name} group={d.group} peers={d.peers} versus={d.versus} best={d.best} typical={d.typical} names={d.names} state="ready" error={null} />
      );
      break;
    case 'bosses':
      body = <TierBosses cards={d.cards} />;
      break;
    case 'awards':
      body = <TierAwards awards={d.awards} top={1} />;
      break;
    case 'awardsGood':
    case 'awardsBad':
      body = <TierAwards awards={d.awards} side={kind === 'awardsGood'} />;
      break;
    case 'titles':
      body = <TierTitles titles={d.titles} showReason />;
      break;
    case 'numbers':
      body = d.facts && <TierNumbers facts={d.facts} times={d.times} names={d.names} />;
      break;
  }
  return (
    <Card tone={d.times.complete ? 'kill' : 'neutral'} className="tier-share" title={tierCardTitle(kind)} sub={sub} foot={full ? s.fullReport.replace(/^ · /, '') : undefined}>
      <div className="tier tier-share-body">{body}</div>
    </Card>
  );
}
