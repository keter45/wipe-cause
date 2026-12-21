import { ChartNoAxesColumn, RotateCw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { Pull } from '../../types';
import { mmss, num, shortName } from '../../lib/format';
import { candidates, defaultReference, detectCooldowns, isHealer, outputPerSec, type Sample, outputUnit } from '../../lib/performance';
import { ShareMenu } from '../share/ShareMenu';
import { ErrorBoundary } from '../ErrorBoundary';
import { RefsGate } from '../ui/RefsGate';
import { specLabel } from '../../lib/specs';
import { WclMenu, RefPicker, type RefOption } from './PerfHeader';
import { WclTopsActions, WclTopsCta, perfLinks, useWclFight, useWclTops } from '../WclTops';
import { loadTop, type CompCandidate, type TopRanking, type TopSample } from '../../lib/wclApi';
import { PerfShareCard } from '../share/PerfCard';
import { compareWithTops } from '../../lib/bench';
import { compareWithLog, povOf } from '../../lib/decisions';
import { decisionRefFor } from '../../lib/bench';
import { losses, mergeLosses, missedCooldowns, referenceLosses } from '../../lib/solo';
import { messagesOf, tr, useMessages } from '../../i18n';
import { perfViewMsg } from './perf.i18n';
import { perfPageMsg } from './page.i18n';
import { wclTopsMsg } from '../WclTops.i18n';
import { Hint } from '../ui/Hint';
import { PlayerPicker } from './PlayerPicker';
import { BotComparison } from './BotComparison';
import { botMsg } from './bot.i18n';
import { KEYS, ls } from '../../lib/storage';
import { useSeek } from '../../lib/wcr';
import { PerfScore } from './PerfScore';
import { FixList } from './FixList';
import { PerfTabs, firstTab, type PerfTab } from './PerfTabs';
import { EmptyState } from '../ui/EmptyState';

const rememberedPlayer = () => ls.get(KEYS.perfPlayer);
const rememberPlayer = (name: string) => ls.set(KEYS.perfPlayer, name);

const ROLE_ORDER = { tank: 0, healer: 1, dps: 2 } as const;
const sampleKey = (s: Sample) => `${s.pull.id}:${s.player.guid}`;

/** "Fulano · pull 14" / "você no pull 14" */
function refLabel(me: Sample, s: Sample): string {
  const t = messagesOf(perfViewMsg);
  const who = s.player.guid === me.player.guid ? t.you : shortName(s.player.name);
  const where = s.pull.id === me.pull.id ? t.thisPull : t.pullN(s.pull.pullNumber, s.pull.success);
  return `${who} · ${where}`;
}

/**
 * O desempenho de um player em três níveis (docs/designs/performance-redesign.md): o placar contra
 * a referência, "Para o próximo pull" (uma lista só, pelo custo) e o detalhe em abas. A referência é um
 * top do Warcraft Logs, alguém da mesma spec na noite ou o robô. No modo solo o player é o escolhido
 * em Você (`solo`); `initialTab` abre uma aba (vinda do placar da página Você).
 */
export function PerformanceView({
  pull,
  nightPulls,
  wclCode,
  defaultGuid,
  solo = false,
  initialTab,
}: {
  pull: Pull;
  nightPulls: Pull[];
  wclCode?: string;
  defaultGuid?: string;
  solo?: boolean;
  initialTab?: { tab: PerfTab; n: number };
}) {
  const players = useMemo(
    () =>
      [...pull.players]
        .filter((p) => p.specId != null)
        .sort((a, b) => ROLE_ORDER[a.role ?? 'dps'] - ROLE_ORDER[b.role ?? 'dps'] || a.name.localeCompare(b.name)),
    [pull],
  );
  const t = useMessages(perfViewMsg);
  const [guid, setGuid] = useState<string | null>(null);
  // a aba e o modo da referência ficam ao trocar de jogador (comparar os jogadores de uma spec)
  const [tab, setTab] = useState<PerfTab | null>(initialTab?.tab ?? null);
  useEffect(() => {
    if (initialTab) setTab(initialTab.tab);
  }, [initialTab?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const [mode, setMode] = useState<Mode>('tops');
  const player =
    players.find((p) => p.guid === guid) ?? players.find((p) => p.guid === defaultGuid) ?? players.find((p) => p.name === rememberedPlayer()) ?? players.find((p) => p.role === 'dps') ?? players[0];

  if (!player) return <EmptyState icon={ChartNoAxesColumn}>{t.noSpecs}</EmptyState>;
  if (!player.casts) return <EmptyState icon={RotateCw}>{t.oldAnalysis}</EmptyState>;

  return (
    <div className="perf">
      {!solo && (
        <PlayerPicker
          players={players}
          value={player.guid}
          onPick={(p) => {
            setGuid(p.guid);
            rememberPlayer(p.name);
          }}
        />
      )}
      {!player.rotation && (
        <p className="rot-wip small">
          <span className="chip">{t.wipChip}</span> {t.wipText(specLabel(player.specId))}
        </p>
      )}
      {/* erro na comparação de um jogador não some com o seletor: dá para escolher outro */}
      <ErrorBoundary label={t.errorComparison(shortName(player.name))} resetKey={player.guid}>
        <RefsGate specs={[player.specId]}>
          <Comparison
            key={`${player.guid}:${pull.encounterId}:${pull.difficultyId}`}
            me={{ pull, player }}
            nightPulls={nightPulls}
            wclCode={wclCode}
            tab={tab}
            onTab={setTab}
            mode={mode}
            onMode={setMode}
          />
        </RefsGate>
      </ErrorBoundary>
    </div>
  );
}

const topKey = (t: Pick<TopRanking, 'code' | 'fightId'>) => `top:${t.code}:${t.fightId}`;

type Mode = 'tops' | 'raid' | 'bot';

function Comparison({
  me,
  nightPulls,
  wclCode,
  tab,
  onTab,
  mode: modeChoice,
  onMode,
}: {
  me: Sample;
  nightPulls: Pull[];
  wclCode?: string;
  tab: PerfTab | null;
  onTab: (t: PerfTab) => void;
  mode: Mode;
  onMode: (m: Mode) => void;
}) {
  const seek = useSeek();
  const list = useMemo(() => candidates(me, nightPulls), [me, nightPulls]);
  // healer: só logs de outras guildas com composição parecida; ninguém da nossa raid vira referência
  const healer = isHealer(me.player);
  const mode: Mode = healer ? 'tops' : modeChoice;
  const [raidKey, setRaidKey] = useState<string | null>(null);
  const [topSel, setTopSel] = useState<string | null>(null);
  const [tops, setTops] = useState<TopRanking[] | null>(null);
  const [loaded, setLoaded] = useState<Map<string, TopSample>>(new Map());
  const [topError, setTopError] = useState<string | null>(null);
  const wclTops = useWclTops(me, setTops);
  const wantTop = mode === 'tops' ? tops?.find((t) => topKey(t) === topSel) ?? tops?.[0] ?? null : null;
  const topSample = wantTop ? loaded.get(topKey(wantTop)) ?? null : null;
  const raidRef = list.find((s) => sampleKey(s) === raidKey) ?? defaultReference(me, list);
  const ref: Sample | null = mode === 'tops' ? topSample : mode === 'raid' ? raidRef : null;
  const cds = useMemo(() => detectCooldowns([me, ...list, ...loaded.values()]), [me, list, loaded]);
  const bench = useMemo(() => compareWithTops(me.pull, me.player), [me]);

  // top escolhido e ainda não baixado: busca o fight dele
  useEffect(() => {
    if (!wantTop || loaded.has(topKey(wantTop))) return;
    let alive = true;
    setTopError(null);
    loadTop(wantTop, me, tops?.indexOf(wantTop) ?? 0)
      .then((s) => alive && setLoaded((m) => new Map(m).set(topKey(wantTop), s)))
      .catch((e) => alive && setTopError(String(e)));
    return () => {
      alive = false;
    };
  }, [wantTop, loaded, me, tops]);

  // o fight de cada um no Warcraft Logs: o seu e o da referência (top, ou alguém da raid no report da noite)
  const wclType = healer ? 'healing' : 'damage-done';
  const mineWcl = useWclFight(me.pull, me.player.name, wclCode);
  const raidWcl = useWclFight(raidRef?.pull ?? me.pull, raidRef?.player.name ?? '', mode === 'raid' ? wclCode : undefined);
  const refWcl = mode === 'tops' ? (topSample?.source ?? null) : mode === 'raid' ? raidWcl : null;
  const top = mode === 'tops' ? (topSample?.source ?? null) : null;
  const links = perfLinks(mineWcl, refWcl, wclType, top && { name: top.name, server: top.server, region: top.region });
  const unit = outputUnit(me.player);
  const m = messagesOf(perfViewMsg);
  const p = useMessages(perfPageMsg);
  const bm = messagesOf(botMsg);

  // nomes da referência: curto nas barras, longo no cartão de compartilhar
  const refShort = mode === 'tops' ? (topSample?.source.name ?? wantTop?.name ?? 'tops') : mode === 'raid' && raidRef ? (raidRef.player.guid === me.player.guid ? m.pullN(raidRef.pull.pullNumber, raidRef.pull.success) : shortName(raidRef.player.name)) : 'tops';
  const refName = mode === 'tops' && topSample ? m.topName(topSample.source.name, num(topSample.source.amount), unit) : ref ? refLabel(me, ref) : refShort;

  // a lista única: os erros do pull e o que a referência mostra, sem repetir
  const mine = useMemo(() => povOf(me.pull, me.player), [me]);
  const theirs = useMemo(
    () => (mode === 'tops' && topSample ? povOf(topSample.pull, topSample.player, me.player.rotation, topSample.buffs) : ref ? povOf(ref.pull, ref.player) : null),
    [mode, topSample, ref, me.player.rotation],
  );
  const decisions = useMemo(() => (mine && theirs ? compareWithLog(mine, theirs, decisionRefFor(me.player)) : []), [mine, theirs, me.player]);
  const fixes = useMemo(
    () => mergeLosses(losses(me, bench), referenceLosses(me, ref, cds, [...decisions, ...(bench?.decisions ?? [])], bench, refShort), missedCooldowns(me)),
    [me, bench, ref, cds, decisions, refShort],
  );
  const fine = (me.player.rotation?.findings ?? []).filter((f) => f.count === 0 && f.id !== 'cooldowns').map((f) => tr(f.title));
  const missed = useMemo(() => new Set([...fixes.flatMap((l) => (l.spellId != null ? [l.spellId] : [])), ...missedCooldowns(me)]), [fixes, me]);
  const openerMissing = (bench?.opener ? bench.opener.missing?.length : me.player.rotation?.opener?.missing.length) ?? 0;
  const curTab = tab ?? firstTab(fixes[0]?.kind ?? null, openerMissing > 0);

  // as opções da pílula da referência
  const options: RefOption[] =
    mode === 'tops'
      ? (tops ?? []).map((t, i) => ({
          key: topKey(t),
          rank: i + 1,
          name: t.name,
          cls: me.player.class,
          amount: `${num(t.amount)} ${unit}`,
          meta: [t.itemLevel ? `ilvl ${t.itemLevel.toFixed(0)}` : null, mmss(t.durationMs)].filter(Boolean).join(' · '),
          chip: 'similarity' in t ? m.compChip(Math.round((t as CompCandidate).similarity * 100)) : undefined,
        }))
      : list.map((s) => ({ key: sampleKey(s), name: s.player.name, cls: s.player.class, amount: `${num(outputPerSec(s))} ${unit}`, meta: refLabel(me, s), tag: s.pull.id === me.pull.id ? undefined : m.pullN(s.pull.pullNumber, s.pull.success) }));
  const selKey = mode === 'tops' ? (wantTop ? topKey(wantTop) : null) : raidRef ? sampleKey(raidRef) : null;
  const tm = messagesOf(wclTopsMsg);
  const emptyRef = mode === 'tops' && wclTops.busy ? p.searching : p.noRef;
  const refNote = mode === 'tops' ? (wclTops.state === 'appOnly' ? tm.appOnly : undefined) : m.nobodyElse(specLabel(me.player.specId));

  return (
    <>
      <div className="perf-head">
        <span className="muted small">{p.compareWith}</span>
        {healer ? (
          <span className="chip" title={m.healerCompTitle}>
            {p.healerComp}
          </span>
        ) : (
          <div className="segmented" role="radiogroup" aria-label={p.compareWith}>
            <button role="radio" aria-checked={mode === 'tops'} className={mode === 'tops' ? 'active' : ''} onClick={() => onMode('tops')} title={m.topsTitle}>
              {p.tops}
            </button>
            <button role="radio" aria-checked={mode === 'raid'} className={mode === 'raid' ? 'active' : ''} onClick={() => onMode('raid')}>
              {p.raid}
            </button>
            <button role="radio" aria-checked={mode === 'bot'} className={mode === 'bot' ? 'active' : ''} onClick={() => onMode('bot')} title={bm.modeTitle}>
              {bm.mode}
            </button>
          </div>
        )}
        {mode !== 'bot' && (
          <RefPicker
            options={options}
            value={selKey}
            onPick={(k) => (mode === 'tops' ? setTopSel(k) : setRaidKey(k))}
            empty={emptyRef}
            note={refNote}
            footer={mode === 'tops' && wclTops.state === 'ready' ? <WclTopsActions tops={wclTops} /> : undefined}
          />
        )}
        <Hint>{m.noteRest}</Hint>
        <span className="perf-head-end">
          <WclMenu links={links} />
          {ref && (
            <ShareMenu
              posts={(detail) => [{ title: `${shortName(me.player.name)} - ${me.pull.encounterName} ${me.pull.difficultyName} - pull ${me.pull.pullNumber}`, card: <PerfShareCard me={me} ref_={ref} refName={refName} cds={cds} links={links} detail={detail} /> }]}
            />
          )}
        </span>
      </div>
      {mode === 'tops' && wclTops.state === 'unconfigured' && <WclTopsCta onOpen={wclTops.openSettings} />}
      {mode === 'tops' && (wclTops.info || wclTops.msg || (wantTop && !topSample)) && (
        <p className={`small ${wclTops.msg || topError ? 'bad' : 'muted'}`}>{wclTops.msg ?? topError ?? (wantTop && !topSample ? m.downloadingTop(wantTop.name) : wclTops.info)}</p>
      )}

      <PerfScore me={me} ref={ref} refName={refShort} bench={bench} healer={healer} onOpen={onTab} />
      <FixList losses={fixes} healer={healer} who={refShort} fine={fine} seek={seek} />

      {mode === 'bot' ? (
        <BotComparison me={me} nightPulls={nightPulls} />
      ) : (
        <PerfTabs me={me} ref={ref} refName={refShort} cds={cds} bench={bench} unit={unit} wcl={{ mine: mineWcl, ref: refWcl, type: wclType }} tab={curTab} onTab={onTab} missed={missed} />
      )}
    </>
  );
}
