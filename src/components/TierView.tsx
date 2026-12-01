import { useEffect, useMemo, useState } from 'react';
import { historyTrends } from '../lib/api';
import { byGroup, tierBoard, type NightInput } from '../lib/trends';
import { TIER_RAIDS } from '../lib/raids';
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
import { fetchRioGroup, fetchRioRaid, fetchRioRanks, fetchTierReports, fetchTypical, parseTierShared, rioGuildOf, tierShared } from '../lib/tierSources';
import { KEYS, ls } from '../lib/storage';
import { versusRealm } from '../lib/tierReview';
import { withErrorBoundary } from './ErrorBoundary';
import { messagesOf, useMessages } from '../i18n';
import { tierMsg, type MemeArgs } from './TierView.i18n';
import { TierAwards, TierBosses, TierHero, TierMissing, TierNumbers, TierTime, TierTimeline, TierTitles, TierVersus, type BossCardData } from './TierPanels';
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

type Loadable<T> = { state: 'loading' | 'ready' | 'error'; data: T | null; error: string | null };
const loading = <T,>(): Loadable<T> => ({ state: 'loading', data: null, error: null });

function TierViewInner({ guild: ownGuild, history = [], onAnalyzeAll = null, busy = false }: TierViewProps) {
  const t = useMessages(tierMsg);
  // link de visualização: a guilda e os reports vêm de quem compartilhou (lá não há login do WCL)
  const sharedRaw = readOnly ? ls.get(KEYS.tierShared) : null;
  const shared = useMemo(() => parseTierShared(sharedRaw), [sharedRaw]);
  const guild = readOnly ? (shared?.guild ?? null) : ownGuild;
  const raid = TIER_RAIDS[0];
  const [nights, setNights] = useState<NightInput[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reports, setReports] = useState<Loadable<GuildReport[]>>(loading);
  const [rioRaid, setRioRaid] = useState<RioRaid | null>(null);
  const [ranks, setRanks] = useState<Loadable<RioRanks>>(loading);
  const [realm, setRealm] = useState<Loadable<RioGuild[]>>(loading);
  // com quem comparar: fica lembrado
  const [group, setGroupState] = useState<CompareGroup>(() => {
    const v = ls.get(KEYS.tierCompare) as CompareGroup | null;
    return v && COMPARE_GROUPS.includes(v) ? v : 'realm';
  });
  const setGroup = (g: CompareGroup) => {
    ls.set(KEYS.tierCompare, g);
    setGroupState(g);
  };
  const [typical, setTypical] = useState<Map<number, TypicalRange>>(new Map());

  useEffect(() => {
    historyTrends()
      .then((xs) => setNights(xs.map((x) => ({ id: x.id, title: x.title, raidStartMs: x.raidStartMs, pulls: x.report.pulls }))))
      .catch((e) => setError(String(e)));
  }, [historyKey(history)]);

  useEffect(() => {
    if (readOnly) return setReports({ state: 'ready', data: shared?.reports ?? null, error: null });
    if (!guild || !hasBackend) return setReports({ state: 'ready', data: null, error: null });
    setReports(loading());
    fetchTierReports(guild, raid)
      .then((data) => setReports({ state: 'ready', data, error: null }))
      .catch((e) => setReports({ state: 'error', data: null, error: String(e) }));
  }, [guild, raid, shared]);

  // os reports vão junto para o link de visualização (sharedPrefs), enxutos
  useEffect(() => {
    if (readOnly || !guild || !reports.data) return;
    ls.set(KEYS.tierShared, JSON.stringify(tierShared(guild, -new Date().getTimezoneOffset() / 60, reports.data, raid)));
  }, [guild, reports.data, raid]);

  useEffect(() => {
    fetchRioRaid(raid).then(setRioRaid).catch(() => setRioRaid(null));
  }, [raid]);

  // a Evolução é da raid da guilda: noites com gente aleatória ficam de fora
  const guildNights = useMemo(() => (nights ? byGroup(nights, 'guild').nights : null), [nights]);
  const tz = shared?.tzHours ?? -new Date().getTimezoneOffset() / 60;
  const pulls = useMemo(() => (guildNights ? mergePulls(pullsFromNights(guildNights), reports.data ? pullsFromReports(reports.data, tz) : []) : null), [guildNights, reports.data, tz]);
  const difficulty = useMemo(() => (pulls ? tierDifficulty(pulls, raid) : 0), [pulls, raid]);

  useEffect(() => {
    if (!guild || !difficulty) return;
    setRanks(loading());
    fetchRioRanks(rioGuildOf(guild), raid, difficulty)
      .then((data) => setRanks({ state: 'ready', data, error: null }))
      .catch((e) => setRanks({ state: 'error', data: null, error: String(e) }));
  }, [guild, raid, difficulty]);

  useEffect(() => {
    if (!guild || !difficulty || !rioRaid) return;
    let alive = true;
    setRealm(loading());
    fetchRioGroup(group, rioGuildOf(guild), raid, difficulty, rioRaid.encounters.length)
      .then((data) => alive && setRealm({ state: 'ready', data, error: null }))
      .catch((e) => alive && setRealm({ state: 'error', data: null, error: String(e) }));
    return () => {
      alive = false;
    };
  }, [guild, raid, difficulty, rioRaid, group]);

  const times = useMemo(() => (pulls && difficulty ? tierTimes(pulls, raid, difficulty) : null), [pulls, raid, difficulty]);
  const progs = useMemo(() => (pulls && difficulty ? bossProgs(pulls, raid, difficulty) : []), [pulls, raid, difficulty]);
  const names = useMemo(() => new Map(progs.map((b) => [b.encounterId, b.name])), [progs]);

  useEffect(() => {
    if (!difficulty || !progs.length) return;
    let alive = true;
    // um pedido por vez ao progstats.io (o site é de uma pessoa só)
    void (async () => {
      const out = new Map<number, TypicalRange>();
      for (const b of progs) {
        const r = await fetchTypical(b.encounterId, difficulty).catch(() => null);
        if (!alive) return;
        if (r) out.set(b.encounterId, r);
      }
      setTypical(out);
    })();
    return () => {
      alive = false;
    };
    // só quando muda a lista de bosses
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [difficulty, progs.map((b) => b.encounterId).join(',')]);

  const boards = useMemo(() => (guildNights && difficulty ? bossBoards(guildNights, raid, difficulty) : []), [guildNights, raid, difficulty]);
  // região e mundo: só as guildas que fecharam a raide (a mesma conquista); o realm, todas
  const peers = useMemo(() => (realm.data && rioRaid ? (group === 'realm' ? realm.data : realm.data.filter((g) => clearedRaid(g, rioRaid))) : null), [realm.data, rioRaid, group]);
  const versus = useMemo(() => (guild && rioRaid && peers ? versusRealm(peers, { name: guild.name, realm: guild.serverSlug }, progs, rioRaid) : []), [guild, rioRaid, peers, progs]);
  const best = useMemo(() => bestBoss(versus), [versus]);
  const board = useMemo(() => tierBoardOf(boards), [boards]);
  const awards = useMemo(() => tierAwards(board), [board]);
  // títulos: todo mundo que jogou a prog (placar sem corte), docs/designs/tier-titles.md
  const titles = useMemo(() => (boards.length ? tierTitles(tierBoard(boards.map((b) => b.trends.nights), 0), board.awards.mostWorsened) : []), [boards, board]);
  const facts = useMemo(() => (pulls && times ? tierFacts(pulls, progs, boards, times, difficulty) : null), [pulls, times, progs, boards, difficulty]);

  const raidStartMs = useMemo(() => {
    const iso = guild && rioRaid?.starts[guild.region.toLowerCase()];
    const ms = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(ms) ? ms : (times?.firstPullMs ?? 0);
  }, [guild, rioRaid, times]);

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
  const versusState: 'loading' | 'ready' | 'error' | 'empty' = realm.state === 'error' ? 'error' : realm.state === 'loading' || !rioRaid ? 'loading' : versus.length ? 'ready' : 'empty';
  const progress = times ? (ranks.data?.summary ?? t.progress(times.killed, times.total, t.difficultyLetter(difficulty))) : '';
  const guildInfo = guild ? { name: guild.name, realm: realmName, region: guild.region } : null;

  // o que os cartões de compartilhar desenham (docs/designs/tier-share.md)
  const shareData: TierShareData | null = times
    ? { raidName: rioRaid?.name ?? raid.name, guild: guildInfo, progress, lastKill, ranks: ranks.data, times, raidStartMs, names, missing: missingSet, progs, versus: versusState === 'ready' ? versus : [], best: versusState === 'ready' ? best : null, typical, group, peers: peers?.length ?? 0, cards, awards, titles, facts }
    : null;

  return (
    <div className="night tier">
      {error && <div className="error">{error}</div>}
      {!nights && !error && <p className="muted">{t.reading}</p>}
      {nights && !times && reports.state !== 'loading' && <p className="muted">{t.empty}</p>}
      {nights && !times && reports.state === 'loading' && <p className="muted">{t.reading}</p>}
      {times && (
        <>
          {shareData && (
            <div className="tier-toolbar">
              <ShareMenu posts={(detail) => tierPosts(shareData, detail)} wholeImage />
            </div>
          )}
          <TierHero
            raidName={rioRaid?.name ?? raid.name}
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

/** Muda quando uma análise entra ou sai do histórico. */
const historyKey = (h: HistoryEntry[]) => `${h.length}:${Math.max(0, ...h.map((e) => e.savedAt ?? 0))}`;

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
