import { useEffect, useMemo, useState } from 'react';
import { historyTrends } from '../lib/api';
import { byGroup, type NightInput } from '../lib/trends';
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
import { fetchRioRaid, fetchRioRanks, fetchRioRealm, fetchTierReports, fetchTypical, rioGuildOf } from '../lib/tierSources';
import { versusRealm } from '../lib/tierReview';
import { withErrorBoundary } from './ErrorBoundary';
import { messagesOf, useMessages } from '../i18n';
import { tierMsg, type MemeArgs } from './TierView.i18n';
import { TierAwards, TierBosses, TierHero, TierMissing, TierNumbers, TierTime, TierTimeline, TierVersus, type BossCardData } from './TierPanels';
import { decimals } from '../lib/format';
import { hasBackend } from '../lib/api';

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

function TierViewInner({ guild, history = [], onAnalyzeAll = null, busy = false }: TierViewProps) {
  const t = useMessages(tierMsg);
  const raid = TIER_RAIDS[0];
  const [nights, setNights] = useState<NightInput[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reports, setReports] = useState<Loadable<GuildReport[]>>(loading);
  const [rioRaid, setRioRaid] = useState<RioRaid | null>(null);
  const [ranks, setRanks] = useState<Loadable<RioRanks>>(loading);
  const [realm, setRealm] = useState<Loadable<RioGuild[]>>(loading);
  const [typical, setTypical] = useState<Map<number, TypicalRange>>(new Map());

  useEffect(() => {
    historyTrends()
      .then((xs) => setNights(xs.map((x) => ({ id: x.id, title: x.title, raidStartMs: x.raidStartMs, pulls: x.report.pulls }))))
      .catch((e) => setError(String(e)));
  }, [historyKey(history)]);

  useEffect(() => {
    if (!guild || !hasBackend) return setReports({ state: 'ready', data: null, error: null });
    setReports(loading());
    fetchTierReports(guild, raid)
      .then((data) => setReports({ state: 'ready', data, error: null }))
      .catch((e) => setReports({ state: 'error', data: null, error: String(e) }));
  }, [guild, raid]);

  useEffect(() => {
    fetchRioRaid(raid).then(setRioRaid).catch(() => setRioRaid(null));
  }, [raid]);

  // a Evolução é da raid da guilda: noites com gente aleatória ficam de fora
  const guildNights = useMemo(() => (nights ? byGroup(nights, 'guild').nights : null), [nights]);
  const tz = -new Date().getTimezoneOffset() / 60;
  const pulls = useMemo(() => (guildNights ? mergePulls(pullsFromNights(guildNights), reports.data ? pullsFromReports(reports.data, tz) : []) : null), [guildNights, reports.data, tz]);
  const difficulty = useMemo(() => (pulls ? tierDifficulty(pulls, raid) : 0), [pulls, raid]);

  useEffect(() => {
    if (!guild || !difficulty) return;
    const g = rioGuildOf(guild);
    setRanks(loading());
    setRealm(loading());
    fetchRioRanks(g, raid, difficulty)
      .then((data) => setRanks({ state: 'ready', data, error: null }))
      .catch((e) => setRanks({ state: 'error', data: null, error: String(e) }));
    fetchRioRealm(g, raid, difficulty)
      .then((data) => setRealm({ state: 'ready', data, error: null }))
      .catch((e) => setRealm({ state: 'error', data: null, error: String(e) }));
  }, [guild, raid, difficulty]);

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
  const versus = useMemo(() => (guild && rioRaid && realm.data ? versusRealm(realm.data, guild.name, progs, rioRaid) : []), [guild, rioRaid, realm.data, progs]);
  const best = useMemo(() => bestBoss(versus), [versus]);
  const awards = useMemo(() => tierAwards(boards), [boards]);
  const facts = useMemo(() => (pulls && times ? tierFacts(pulls, progs, boards, times, difficulty) : null), [pulls, times, progs, boards, difficulty]);

  const raidStartMs = useMemo(() => {
    const iso = guild && rioRaid?.starts[guild.region.toLowerCase()];
    const ms = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(ms) ? ms : (times?.firstPullMs ?? 0);
  }, [guild, rioRaid, times]);

  const cards: BossCardData[] = useMemo(
    () =>
      progs.map((prog) => {
        const v = versus.find((x) => x.encounterId === prog.encounterId) ?? null;
        const board = boards.find((b) => b.encounterId === prog.encounterId);
        const analyzed = !!board?.trends.progression;
        const facts = { prog, versus: v, isBest: best?.encounterId === prog.encounterId, week: prog.killMs != null ? tierWeek(prog.killMs, raidStartMs) : null, nemesis: analyzed ? nemesisOf(board, prog.pulls) : null };
        const meme = memeFor(facts);
        return { facts, meme, memeArgs: memeArgs(meme, t.date), star: analyzed && board ? starOf(board) : null, analyzed };
      }),
    [progs, versus, boards, best, raidStartMs, t],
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

  return (
    <div className="night tier">
      {error && <div className="error">{error}</div>}
      {!nights && !error && <p className="muted">{t.reading}</p>}
      {nights && !times && reports.state !== 'loading' && <p className="muted">{t.empty}</p>}
      {nights && !times && reports.state === 'loading' && <p className="muted">{t.reading}</p>}
      {times && (
        <>
          <TierHero
            raidName={rioRaid?.name ?? raid.name}
            guild={guild ? { name: guild.name, realm: realmName, region: guild.region } : null}
            progress={ranks.data?.summary ?? t.progress(times.killed, times.total, t.difficultyLetter(difficulty))}
            lastKill={lastKill}
            ranks={ranks.data}
            ranksState={ranks.state === 'loading' ? 'loading' : ranks.data ? 'ready' : 'none'}
          />
          {!guild && <p className="tier-note small muted">{t.noGuild}</p>}
          {guild && reports.state === 'error' && <p className="tier-note small muted">{t.reportsError(reports.error ?? '')}</p>}
          {historyFirst && <p className="tier-note small muted">{t.coverageHistory(historyFirst)}</p>}
          <TierMissing nights={missing} busy={busy} onAnalyze={onAnalyzeAll ? (paths) => void onAnalyzeAll(paths) : null} />
          <TierTime times={times} raidStartMs={raidStartMs} names={names} missing={missingSet} />
          <TierTimeline progs={progs} versus={versus} times={times} raidStartMs={raidStartMs} />
          {guild && <TierVersus realm={realmName} guild={guild.name} versus={versus} best={best} typical={typical} names={names} state={versusState} error={realm.error} />}
          <TierBosses cards={cards} />
          <TierAwards awards={awards} analyzed={boards.filter((b) => b.trends.progression).length} names={names} />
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
