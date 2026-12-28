import { ChartNoAxesColumn, RotateCw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { Pull } from '../../types';
import { mmss, num, shortName } from '../../lib/format';
import { candidates, defaultReference, detectCooldowns, isHealer, outputPerSec, type Sample, outputUnit } from '../../lib/performance';
import { ShareMenu } from '../share/ShareMenu';
import { playerTitle } from '../../lib/discord';
import { ErrorBoundary } from '../ErrorBoundary';
import { RefsGate } from '../ui/RefsGate';
import { specLabel } from '../../lib/specs';
import { WclMenu, RefPicker, type RefOption } from './PerfHeader';
import { WclTopsActions, WclTopsCta, perfLinks, useWclFight, useWclTops } from '../WclTops';
import type { CompCandidate } from '../../lib/wclApi';
import { pickTop, refKey, topKey, useTopChoice, useTopSample } from '../../lib/refStore';
import { PerfShareCard } from '../share/PerfCard';
import { compareWithTops } from '../../lib/bench';
import { compareWithLog, povOf } from '../../lib/decisions';
import { decisionRefFor } from '../../lib/bench';
import { fairReference, fineChecks, losses, mergeLosses, missedCooldowns, referenceLosses } from '../../lib/solo';
import { messagesOf, useMessages } from '../../i18n';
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
import { Why } from './CauseCards';
import { NightStrip } from './NightStrip';
import { causesMsg } from './causes.i18n';
import { AUGMENTATION, hasCrits, splitCauses } from '../../lib/causes';
import { nightAgainst, type PerfTarget } from '../../lib/bursts';
import { EmptyState } from '../ui/EmptyState';

const rememberedPlayer = () => ls.get(KEYS.perfPlayer);
const rememberPlayer = (name: string) => ls.set(KEYS.perfPlayer, name);

const ROLE_ORDER = { tank: 0, healer: 1, dps: 2 } as const;
/** O que um link pede ao Desempenho: a aba e, vindo da página Você, o burst ou o trecho contra a mesma referência. */
export interface PerfRequest {
  tab: PerfTab;
  n: number;
  /** o pull do link: em outro, o burst ou o trecho não vale */
  pullId?: number;
  target?: PerfTarget;
  /** a referência de quem pediu: alguém da noite (`sampleKey`) ou, com null, o top escolhido */
  raidKey?: string | null;
}

export const sampleKey = (s: Sample) => `${s.pull.id}:${s.player.guid}`;

/** "Fulano · pull 14" / "você no pull 14" */
function refLabel(me: Sample, s: Sample): string {
  const t = messagesOf(perfViewMsg);
  const who = s.player.guid === me.player.guid ? t.you : shortName(s.player.name);
  const where = s.pull.id === me.pull.id ? t.thisPull : t.pullN(s.pull.pullNumber, s.pull.success);
  return `${who} · ${where}`;
}

/**
 * O desempenho de um player em três níveis (docs/designs/performance-redesign.md e burst-comparison.md): as
 * causas da diferença para a referência (sem ela, o placar), "Para o próximo pull" (uma lista só, pelo
 * custo) e o detalhe em abas. A referência é um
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
  onSelectPull,
  onReanalyze,
}: {
  pull: Pull;
  nightPulls: Pull[];
  wclCode?: string;
  defaultGuid?: string;
  solo?: boolean;
  initialTab?: PerfRequest;
  /** a faixa da noite abre outro pull */
  onSelectPull?: (id: number) => void;
  /** análise antiga: ler o log de novo */
  onReanalyze?: () => void;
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
  const target = (initialTab?.pullId === pull.id && initialTab.target) || null;
  const [mode, setMode] = useState<Mode>(initialTab?.raidKey ? 'raid' : 'tops');
  const [raidKey, setRaidKey] = useState<string | null>(initialTab?.raidKey ?? null);
  useEffect(() => {
    if (!initialTab) return;
    setTab(initialTab.tab);
    if (initialTab.raidKey === undefined) return;
    setMode(initialTab.raidKey ? 'raid' : 'tops');
    setRaidKey(initialTab.raidKey ?? null);
  }, [initialTab?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const player =
    players.find((p) => p.guid === guid) ?? players.find((p) => p.guid === defaultGuid) ?? players.find((p) => p.name === rememberedPlayer()) ?? players.find((p) => p.role === 'dps') ?? players[0];
  const me = useMemo(() => (player ? { pull, player } : null), [pull, player]);

  if (!player || !me) return <EmptyState icon={ChartNoAxesColumn}>{t.noSpecs}</EmptyState>;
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
            me={me}
            nightPulls={nightPulls}
            wclCode={wclCode}
            tab={tab}
            onTab={setTab}
            target={target}
            mode={mode}
            onMode={setMode}
            raidKey={raidKey}
            onRaidKey={setRaidKey}
            onSelectPull={onSelectPull}
            onReanalyze={onReanalyze}
          />
        </RefsGate>
      </ErrorBoundary>
    </div>
  );
}

type Mode = 'tops' | 'raid' | 'bot';

/** Você no pull do boss em que ficou vivo por mais tempo. */
function longestMe(me: Sample, nightPulls: Pull[]): Sample {
  let best = me;
  for (const pull of nightPulls) {
    if (pull.encounterId !== me.pull.encounterId || pull.difficultyId !== me.pull.difficultyId) continue;
    const player = pull.players.find((p) => p.guid === me.player.guid && p.specId === me.player.specId);
    if (player && (player.aliveMs ?? 0) > (best.player.aliveMs ?? 0)) best = { pull, player };
  }
  return best;
}

function Comparison({
  me,
  nightPulls,
  wclCode,
  tab,
  onTab,
  target,
  mode: modeChoice,
  onMode,
  raidKey,
  onRaidKey,
  onSelectPull,
  onReanalyze,
}: {
  me: Sample;
  nightPulls: Pull[];
  wclCode?: string;
  tab: PerfTab | null;
  onTab: (t: PerfTab) => void;
  mode: Mode;
  onMode: (m: Mode) => void;
  target: PerfTarget | null;
  raidKey: string | null;
  onRaidKey: (k: string) => void;
  onSelectPull?: (id: number) => void;
  onReanalyze?: () => void;
}) {
  const seek = useSeek();
  const list = useMemo(() => candidates(me, nightPulls), [me, nightPulls]);
  // healer: só logs de outras guildas com composição parecida; ninguém da nossa raid vira referência
  const healer = isHealer(me.player);
  const mode: Mode = healer ? 'tops' : modeChoice;
  // o top escolhido vale para todos os pulls do boss e fica na memória até fechar o app
  const wclTops = useWclTops(me);
  const { tops, top: chosenTop } = useTopChoice(refKey(me));
  const wantTop = mode === 'tops' ? chosenTop : null;
  const { sample: topSample, error: topError } = useTopSample(wantTop, me, wantTop ? tops?.indexOf(wantTop) : 0);
  const raidRef = list.find((s) => sampleKey(s) === raidKey) ?? defaultReference(me, list.filter((s) => fairReference(me, s))) ?? defaultReference(me, list);
  const ref: Sample | null = mode === 'tops' ? topSample : mode === 'raid' ? raidRef : null;
  const cds = useMemo(() => detectCooldowns([me, ...list, ...(topSample ? [topSample] : [])]), [me, list, topSample]);
  const split = useMemo(() => (ref ? splitCauses(me, ref) : null), [me, ref]);
  // a noite contra a mesma referência: a linha do tempo dela cortada no seu pull mais longo cobre todos
  const longest = useMemo(() => longestMe(me, nightPulls), [me, nightPulls]);
  const { sample: longTop } = useTopSample(healer ? null : wantTop, longest);
  const nightRef = healer ? null : mode === 'tops' ? longTop : ref;
  const night = useMemo(() => (nightRef ? nightAgainst(me, nightRef, nightPulls) : []), [me, nightRef, nightPulls]);
  const bench = useMemo(() => compareWithTops(me.pull, me.player), [me]);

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
  const c = useMessages(causesMsg);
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
  const fine = fineChecks(me.player.rotation, fixes);
  const missed = useMemo(() => new Set([...fixes.flatMap((l) => (l.spellId != null ? [l.spellId] : [])), ...missedCooldowns(me)]), [fixes, me]);
  const openerMissing = (bench?.opener ? bench.opener.missing?.length : me.player.rotation?.opener?.missing.length) ?? 0;
  const curTab = tab ?? firstTab(fixes[0]?.kind ?? null, openerMissing > 0, healer);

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

  const score = <PerfScore me={me} ref={ref} refName={refShort} bench={bench} healer={healer} onOpen={onTab} />;
  const fixList = <FixList losses={fixes} healer={healer} who={refShort} fine={fine} seek={seek} />;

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
            onPick={(k) => (mode === 'tops' ? pickTop(refKey(me), k) : onRaidKey(k))}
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
              posts={(detail) => [{ title: playerTitle(me.player.name, me.pull), view: { kind: 'pull', at: me.pull.startMs }, card: <PerfShareCard me={me} ref_={ref} refName={refName} refShort={refShort} cds={cds} links={links} detail={detail} /> }]}
            />
          )}
        </span>
      </div>
      {mode === 'tops' && wclTops.state === 'unconfigured' && <WclTopsCta onOpen={wclTops.openSettings} />}
      {mode === 'tops' && (wclTops.info || wclTops.msg || (wantTop && !topSample)) && (
        <p className={`small ${wclTops.msg || topError ? 'bad' : 'muted'}`}>{wclTops.msg ?? topError ?? (wantTop && !topSample ? m.downloadingTop(wantTop.name) : wclTops.info)}</p>
      )}

      {!healer && !hasCrits(me.player) && (
        <p className="small muted perf-old">
          {c.oldNight}
          {onReanalyze && (
            <button className="btn sm" onClick={onReanalyze}>
              <RotateCw size={13} strokeWidth={1.5} aria-hidden /> {c.reanalyze}
            </button>
          )}
        </p>
      )}
      {me.player.specId === AUGMENTATION && <p className="small muted">{c.augmentation}</p>}
      {mode !== 'bot' && <NightStrip points={night} current={me.pull.id} who={refShort} onPull={onSelectPull} />}

      {mode === 'bot' ? (
        <BotComparison me={me} nightPulls={nightPulls} tab={curTab} onTab={onTab}>
          {score}
          {fixList}
        </BotComparison>
      ) : split ? (
        <Why split={split}>{fixList}</Why>
      ) : (
        <>
          {score}
          {fixList}
        </>
      )}
      {mode !== 'bot' && (
        <PerfTabs me={me} ref={ref} refName={refShort} cds={cds} bench={bench} unit={unit} wcl={{ mine: mineWcl, ref: refWcl, type: wclType }} tab={curTab} onTab={onTab} missed={missed} target={target} decisions={decisions} />
      )}
    </>
  );
}
