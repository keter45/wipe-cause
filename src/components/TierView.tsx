import { useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useViewedNights } from '../lib/mechanicView';
import { historyKey, loadNights, nightsKey, useCached, useKept, type Loadable } from '../lib/pageCache';
import { byGroup, tierBoard, type NightInput } from '../lib/trends';
import type { PullAnalysisCache } from '../lib/night';
import { isPtr, tierRaidOf, tierReleaseMs, tierStatus, wholeTier } from '../lib/raids';
import { scopeNights, tierLabel, useTier } from '../lib/tierScope';
import type { WclGuild } from '../lib/wclApi';
import type { GuildReport } from '../lib/guildNights';
import type { HistoryEntry } from '../lib/api';
import {
  bestBoss,
  bossBoards,
  bossProgs,
  memeFor,
  mergePulls,
  missingNights,
  nemesisOf,
  pullsFromNights,
  pullsFromReports,
  starOf,
  tierAwards,
  tierTitles,
  tierBoardOf,
  clearedRaid,
  COMPARE_GROUPS,
  type CompareGroup,
  tierDifficulty,
  tierFacts,
  tierTimes,
  tierWeek,
  type Meme,
  type RioGuild,
  type RioRaid,
  type RioRanks,
  type TypicalRange,
} from '../lib/tierReview';
import { fetchRioGroup, fetchRioRaid, fetchRioRanks, fetchTierZonesReports, fetchTypical, parseTierShared, rioGuildOf, tierShared } from '../lib/tierSources';
import { KEYS, ls } from '../lib/storage';
import { versusRealm } from '../lib/tierReview';
import { withErrorBoundary } from './ErrorBoundary';
import { messagesOf, useMessages } from '../i18n';
import { tierMsg, type MemeArgs } from './TierView.i18n';
import { TierAwards, TierBosses, TierHero, TierUpcoming, TierMissing, TierNumbers, TierTime, TierTimeline, TierTitles, TierVersus, type BossCardData } from './TierPanels';
import { decimals } from '../lib/format';
import { hasBackend, readOnly } from '../lib/api';
import { ShareMenu } from './share/ShareMenu';
import { tierPosts } from '../lib/sharePosts';
import type { TierShareData } from './share/TierCard';

/**
 * Resumo do tier (docs/designs/tier-review.md): a raide inteira numa tela. O tempo e os pulls vêm
 * das noites salvas e, com o login do Warcraft Logs, de todos os reports da guilda na zona; a
 * colocação e a comparação com o realm, do Raider.IO; a faixa típica no mundo, do progstats.io.
 */
interface TierViewProps {
  /** guilda do login do Warcraft Logs (null = só o histórico, sem comparação) */
  guild: WclGuild | null;
  /** noites salvas: quando muda (uma análise nova), a tela relê o histórico */
  history?: HistoryEntry[];
  /** analisa em lote (o mesmo "Analisar todos" da lista de logs); null = não dá para analisar aqui */
  onAnalyzeAll?: ((paths: string[]) => Promise<void>) | null;
  busy?: boolean;
}

const NO_TYPICAL = new Map<number, TypicalRange>();

function TierViewInner({ guild: ownGuild, history = [], onAnalyzeAll = null, busy = false }: TierViewProps) {
  const t = useMessages(tierMsg);
  // link de visualização: a guilda e os reports vêm de quem compartilhou (lá não há login do WCL)
  const sharedRaw = readOnly ? ls.get(KEYS.tierShared) : null;
  const shared = useMemo(() => parseTierShared(sharedRaw), [sharedRaw]);
  const guild = readOnly ? (shared?.guild ?? null) : ownGuild;
  // o tier do escopo (docs/designs/raid-tiers.md): todas as raides dele juntas
  const tier = useTier(history);
  const zones = [...new Set(tier.raids.map((r) => r.wclZone).filter((z) => z != null))].join(',');
  // tudo o que a tela lê ou baixa fica guardado (src/lib/pageCache.ts): voltar para o Tier não refaz
  // nada; relê quando o histórico muda ou no Atualizar
  const [refresh, setRefresh] = useState(0);
  const loadedNights = useCached<NightInput[]>(nightsKey(history), loadNights, refresh);
  const nights = useViewedNights(loadedNights.data);
  const error = loadedNights.error;
  // com quem comparar: fica lembrado
  const [group, setGroupState] = useState<CompareGroup>(() => {
    const v = ls.get(KEYS.tierCompare) as CompareGroup | null;
    return v && COMPARE_GROUPS.includes(v) ? v : 'realm';
  });
  const setGroup = (g: CompareGroup) => {
    ls.set(KEYS.tierCompare, g);
    setGroupState(g);
  };

  // reports da guilda na zona (com o login do WCL); no link de visualização, os de quem compartilhou
  const ownReports = useCached<GuildReport[]>(
    !readOnly && guild && hasBackend && zones ? `tier-reports:${guild.id}:${zones}:${historyKey(history)}` : null,
    () => fetchTierZonesReports(guild!, tier.raids.map((r) => ({ zoneId: r.wclZone }))),
    refresh,
  );
  const reports: Loadable<GuildReport[]> = readOnly ? { state: 'ready', data: shared?.reports ?? null, error: null } : ownReports;

  // os reports vão junto para o link de visualização (sharedPrefs), enxutos
  useEffect(() => {
    if (readOnly || !guild || !reports.data) return;
    ls.set(KEYS.tierShared, JSON.stringify(tierShared(guild, -new Date().getTimezoneOffset() / 60, reports.data, wholeTier(tier))));
  }, [guild, reports.data, tier]);

  // a Evolução é da raid da guilda: noites com gente aleatória ficam de fora; só os pulls do tier, sem os
  // de PTR (o tier em PTR mostra o estado vazio)
  const guildNights = useKept('tier:guild', [nights, tier], () => (nights ? scopeNights(byGroup(nights, 'guild').nights, tier) : null));
  const tz = shared?.tzHours ?? -new Date().getTimezoneOffset() / 60;
  const pulls = useKept('tier:pulls', [guildNights, reports.data, tz], () =>
    guildNights ? mergePulls(pullsFromNights(guildNights), reports.data ? pullsFromReports(reports.data, tz) : []).filter((p) => !isPtr(p.encounterId, p.startMs)) : null,
  );
  const difficulty = useMemo(() => (pulls ? tierDifficulty(pulls, wholeTier(tier)) : 0), [pulls, tier]);
  // as raides do tier que a guilda jogou na dificuldade do tier (a raide de um boss que ninguém puxou não
  // conta no 9/10); sem nenhuma, todas
  const activeIds = useMemo(() => {
    const played = tier.raids.filter((r) => pulls?.some((p) => p.difficulty === difficulty && r.encounters.includes(p.encounterId)));
    return (played.length ? played : tier.raids).map((r) => r.id).join(',');
  }, [tier, pulls, difficulty]);
  const active = useMemo(() => tier.raids.filter((r) => activeIds.split(',').includes(r.id)), [tier, activeIds]);
  const raid = useMemo(() => wholeTier(tier, active), [tier, active]);
  const rioRaidsOf = useMemo(() => active.map((r) => tierRaidOf(tier, r)), [tier, active]);
  const main = rioRaidsOf[0];
  const slugs = rioRaidsOf.map((r) => r.rioSlug ?? '-').join(',');

  // Raider.IO: uma raide de cada vez (ele ranqueia cada raide à parte); o cabeçalho usa a principal
  const rioRaids = useCached<(RioRaid | null)[]>(`rio-raids:${slugs}`, () => Promise.all(rioRaidsOf.map((r) => fetchRioRaid(r).catch(() => null))), refresh).data ?? null;
  const rioRaid = rioRaids?.[0] ?? null;

  const rioKey = guild ? JSON.stringify(rioGuildOf(guild)) : '';
  const ranks = useCached<RioRanks | null>(guild && difficulty && main ? `rio-ranks:${rioKey}:${main.rioSlug}:${difficulty}` : null, () => fetchRioRanks(rioGuildOf(guild!), main, difficulty), refresh);
  const realm = useCached<RioGuild[][]>(
    guild && difficulty && rioRaids ? `rio-group:${group}:${rioKey}:${slugs}:${difficulty}` : null,
    () => Promise.all(rioRaidsOf.map((r, i) => (rioRaids![i] ? fetchRioGroup(group, rioGuildOf(guild!), r, difficulty, rioRaids![i]!.encounters.length) : Promise.resolve([])))),
    refresh,
  );

  const times = useKept('tier:times', [pulls, raid, difficulty], () => (pulls && difficulty ? tierTimes(pulls, raid, difficulty) : null));
  const progs = useKept('tier:progs', [pulls, raid, difficulty], () => (pulls && difficulty ? bossProgs(pulls, raid, difficulty) : []));
  const names = useMemo(() => new Map(progs.map((b) => [b.encounterId, b.name])), [progs]);

  // um pedido por vez ao progstats.io (o site é de uma pessoa só); só quando muda a lista de bosses
  const progIds = progs.map((b) => b.encounterId).join(',');
  const typical =
    useCached<Map<number, TypicalRange>>(
      difficulty && progs.length ? `typical:${difficulty}:${progIds}` : null,
      async () => {
        const out = new Map<number, TypicalRange>();
        for (const b of progs) {
          const r = await fetchTypical(b.encounterId, difficulty).catch(() => null);
          if (r) out.set(b.encounterId, r);
        }
        return out;
      },
      refresh,
    ).data ?? NO_TYPICAL;

  // um único cache por cálculo compartilha analyzePull/scorePull entre boards, board do tier e títulos
  const { boards, awards, titles } = useKept('tier:boards', [guildNights, raid, difficulty], () => {
    const cache: PullAnalysisCache = new Map();
    const bs = guildNights && difficulty ? bossBoards(guildNights, raid, difficulty, cache) : [];
    const b = tierBoardOf(bs, cache);
    const aw = tierAwards(b);
    // títulos: todo mundo que jogou a prog (placar sem corte), docs/designs/tier-titles.md
    const ti = bs.length ? tierTitles(tierBoard(bs.map((x) => x.trends.nights), 0, cache), b.awards.mostWorsened) : [];
    return { boards: bs, awards: aw, titles: ti };
  });
  // região e mundo: só as guildas que fecharam a raide (a mesma conquista); o realm, todas. Uma lista por
  // raide do tier; a contagem de guildas é a da raide principal
  const peerLists = useMemo(
    () => (realm.data && rioRaids ? realm.data.map((list, i) => { const rr = rioRaids[i]; return !rr ? [] : group === 'realm' ? list : list.filter((g) => clearedRaid(g, rr)); }) : null),
    [realm.data, rioRaids, group],
  );
  const peers = peerLists?.[0] ?? null;
  const versus = useMemo(
    () => (guild && rioRaids && peerLists ? peerLists.flatMap((list, i) => { const rr = rioRaids[i]; return rr ? versusRealm(list, { name: guild.name, realm: guild.serverSlug }, progs, rr) : []; }) : []),
    [guild, rioRaids, peerLists, progs],
  );
  const best = useMemo(() => bestBoss(versus), [versus]);
  const facts = useKept('tier:facts', [pulls, times, progs, boards, difficulty], () => (pulls && times ? tierFacts(pulls, progs, boards, times, difficulty) : null));

  const raidStartMs = useMemo(() => {
    const iso = guild && rioRaid?.starts[guild.region.toLowerCase()];
    const ms = iso ? Date.parse(iso) : tierReleaseMs(tier);
    return Number.isFinite(ms) ? ms : (times?.firstPullMs ?? 0);
  }, [guild, rioRaid, times, tier]);

  // na ordem das kills (sem kill, depois, pelo primeiro pull)
  const cards: BossCardData[] = useMemo(
    () =>
      [...progs].sort((a, b) => (a.killMs ?? Infinity) - (b.killMs ?? Infinity) || a.firstPullMs - b.firstPullMs).map((prog) => {
        const v = versus.find((x) => x.encounterId === prog.encounterId) ?? null;
        const board = boards.find((b) => b.encounterId === prog.encounterId);
        const analyzed = !!board?.trends.progression;
        const facts = { prog, versus: v, isBest: best?.encounterId === prog.encounterId, week: prog.killMs != null ? tierWeek(prog.killMs, raidStartMs) : null, nemesis: analyzed ? nemesisOf(board, prog.pulls) : null };
        const meme = memeFor(facts);
        return { facts, meme, memeArgs: { ...memeArgs(meme, t.date), group: t.groupOf[group], groupIn: t.groupIn[group] }, star: analyzed && board ? starOf(board) : null, analyzed };
      }),
    [progs, versus, boards, best, raidStartMs, t, group],
  );

  const lastKill = useMemo(() => {
    const killed = progs.filter((b) => b.killMs != null).sort((a, b) => b.killMs! - a.killMs!)[0];
    return killed && times?.complete ? t.lastKill(killed.name, killed.killNight!, tierWeek(killed.killMs!, raidStartMs)) : null;
  }, [progs, times, raidStartMs, t]);

  // noites da prog que estão no WCL e não no histórico (o log saiu do PC ou nunca foi analisado)
  const missing = useMemo(
    () => (reports.data && guildNights && times ? missingNights(reports.data, pullsFromNights(guildNights), raid, difficulty, times.endMs, tz) : []),
    [reports.data, guildNights, times, raid, difficulty, tz],
  );
  const missingSet = useMemo(() => new Set(missing.map((m) => m.night)), [missing]);

  const historyFirst = guildNights && !reports.data ? (pullsFromNights(guildNights).filter((p) => raid.encounters.includes(p.encounterId))[0]?.night ?? null) : null;
  const realmName = guild?.serverName ?? '';
  const versusState: 'loading' | 'ready' | 'error' | 'empty' = realm.state === 'error' ? 'error' : realm.state === 'loading' || !rioRaids ? 'loading' : versus.length ? 'ready' : 'empty';
  // várias raides: a conta é do tier inteiro (o resumo do Raider.IO é de uma raide só)
  const progress = times ? ((active.length === 1 ? ranks.data?.summary : null) ?? t.progress(times.killed, times.total, t.difficultyLetter(difficulty))) : '';
  const guildInfo = guild ? { name: guild.name, realm: realmName, region: guild.region } : null;
  // uma raide: o nome do Raider.IO; várias: as raides jogadas, juntas
  const raidName = active.length === 1 ? (rioRaid?.name ?? raid.name) : raid.name;
  const tierName = tierLabel(tier);
  const ranksOf = active.length > 1 && main ? main.name : null;

  // o que os cartões de compartilhar desenham (docs/designs/tier-share.md)
  const shareData: TierShareData | null = times
    ? { raidName, tierName, ranksOf, guild: guildInfo, progress, lastKill, ranks: ranks.data, times, raidStartMs, names, missing: missingSet, progs, versus: versusState === 'ready' ? versus : [], best: versusState === 'ready' ? best : null, typical, group, peers: peers?.length ?? 0, cards, awards, titles, facts }
    : null;

  const busyLoading = loadedNights.state === 'loading' || reports.state === 'loading' || ranks.state === 'loading' || realm.state === 'loading';

  // tier que ainda não saiu: o que vem, sem contas (os testes do PTR não são a prog)
  if (tierStatus(tier) === 'ptr') return (
    <div className="night tier">
      <TierUpcoming tier={tier} />
    </div>
  );

  return (
    <div className="night tier">
      {error && <div className="error">{error}</div>}
      {!nights && !error && <p className="muted">{t.reading}</p>}
      {nights && !times && reports.state !== 'loading' && <p className="muted">{t.empty}</p>}
      {nights && !times && reports.state === 'loading' && <p className="muted">{t.reading}</p>}
      {times && (
        <>
          <div className="tier-toolbar">
            <button className="icon-btn" onClick={() => setRefresh((n) => n + 1)} disabled={busyLoading} title={t.refreshTitle} aria-label={t.refresh}>
              <RefreshCw size={16} strokeWidth={1.5} aria-hidden className={busyLoading ? 'spin' : undefined} />
            </button>
            {shareData && <ShareMenu posts={(detail) => tierPosts(shareData, detail)} wholeImage />}
          </div>
          <TierHero
            raidName={raidName}
            tierName={tierName}
            ranksOf={ranksOf}
            guild={guildInfo}
            progress={progress}
            lastKill={lastKill}
            ranks={ranks.data}
            ranksState={ranks.state === 'loading' ? 'loading' : ranks.data ? 'ready' : 'none'}
          />
          {!guild && <p className="tier-note small muted">{t.noGuild}</p>}
          {guild && reports.state === 'error' && <p className="tier-note small muted">{t.reportsError(reports.error ?? '')}</p>}
          {historyFirst && <p className="tier-note small muted">{t.coverageHistory(historyFirst)}</p>}
          <TierMissing nights={missing} busy={busy} onAnalyze={onAnalyzeAll ? (paths) => void onAnalyzeAll(paths) : null} />
          <TierTime times={times} raidStartMs={raidStartMs} names={names} missing={missingSet} />
          <TierTimeline progs={progs} versus={versus} times={times} raidStartMs={raidStartMs} groupLabel={t.groupMedian[group]} />
          {guild && (
            <TierVersus
              realm={realmName}
              region={guild.region}
              guild={guild.name}
              group={group}
              onGroup={setGroup}
              peers={peers?.length ?? 0}
              versus={versus}
              best={best}
              typical={typical}
              names={names}
              state={versusState}
              error={realm.error}
            />
          )}
          <TierBosses cards={cards} />
          <TierAwards awards={awards} />
          <TierTitles titles={titles} />
          {facts && <TierNumbers facts={facts} times={times} names={names} />}
          <footer className="tier-sources small muted">{t.sources}</footer>
        </>
      )}
    </div>
  );
}

/** Os números da frase, formatados (porcentagem, data, inteiros). */
function memeArgs(m: Meme, date: (night: string) => string): MemeArgs {
  const out: MemeArgs = {};
  for (const [k, v] of Object.entries(m.n)) {
    if (k === 'pct') out[k] = `${decimals(Number(v), Number(v) < 1 ? 2 : 0)}%`;
    else if (k === 'night') out[k] = date(String(v));
    else if (typeof v === 'number') out[k] = decimals(v, 0);
    else out[k] = v;
  }
  return out;
}

export const TierView = withErrorBoundary(TierViewInner, () => messagesOf(tierMsg).errorScope);
