import { useMemo, useState } from 'react';
import { Footprints, ShieldAlert, Skull, Target } from 'lucide-react';
import type { PlayerStats, Pull } from '../types';
import { mmss, num, shortName } from '../lib/format';
import { candidates, defaultReference, detectCooldowns, isHealer, outputPerSec, type Sample } from '../lib/performance';
import { fairReference, fineChecks, lateDeath, losses, myDeaths, myMechanicFailures } from '../lib/solo';
import { meIn, setSoloCharacter, useSoloCharacter } from '../lib/mode';
import { useSeek } from '../lib/wcr';
import { specLabel } from '../lib/specs';
import { scoreTone } from '../lib/score';
import { PlayAt } from './VideoPanel';
import { SpellIcon, SpellName } from './SpellIcon';
import { mechanicSpellId } from '../lib/spells';
import { Colored, PlayerName } from './Names';
import { compareHealer } from '../lib/healer';
import { compareWithTops, type BenchView } from '../lib/bench';
import { killParseOf, ownPreviousParses } from '../lib/wclParses';
import { ErrorBoundary } from './ErrorBoundary';
import { ShareMenu } from './share/ShareMenu';
import { playerTitle } from '../lib/discord';
import { SoloShareCard } from './share/SoloCard';
import { messagesOf, tr as trLoc, useMessages } from '../i18n';
import { soloPullMsg } from './SoloPullView.i18n';
import { Stat, StatGrid } from './ui/Stat';
import { ReplayView } from './ReplayView';
import { replayMsg } from './ReplayView.i18n';
import { deathReplayExtras, decodeReplay, playerReplay } from '../lib/replay';
import type { Death } from '../types';
import { Clamp } from './ui/Clamp';
import { RefsGate } from './ui/RefsGate';
import { hasBossRules } from '../lib/rulesGuide';
import { FixList } from './perf/FixList';
import { LossMoments } from './perf/LossMoments';
import { perfViewMsg } from './perf/perf.i18n';
import { perfPageMsg } from './perf/page.i18n';
import { sampleKey, type PerfRequest } from './perf/PerformanceView';
import { useWclTops } from './WclTops';
import { refKey, useTopChoice, useTopSample } from '../lib/refStore';
import type { PerfTarget } from '../lib/bursts';

/** O que a página Você pede ao Desempenho. */
type OpenPerf = (req: Pick<PerfRequest, 'tab' | 'target' | 'raidKey'>) => void;

/** Modo solo: o pull do ponto de vista de um player só, com o que ele pode corrigir. */
export function SoloPullView({ pull, nightPulls, onOpenPerf }: { pull: Pull; nightPulls: Pull[]; onOpenPerf?: OpenPerf }) {
  const chosen = useSoloCharacter();
  const me = meIn(pull, chosen);
  if (!me) return <WhoAreYou pull={pull} />;
  return (
    <ErrorBoundary label={messagesOf(soloPullMsg).errorScope} resetKey={`${pull.id}:${me.guid}`}>
      {/* a escolha da referência vale para os pulls do mesmo boss; trocou de boss, volta ao padrão */}
      <RefsGate specs={[me.specId]}>
        <SoloPull key={`${me.guid}:${pull.encounterId}:${pull.difficultyId}`} me={{ pull, player: me }} nightPulls={nightPulls} onOpenPerf={onOpenPerf} />
      </RefsGate>
    </ErrorBoundary>
  );
}

function CharacterPicker({ pull, current }: { pull: Pull; current: PlayerStats | null }) {
  const t = useMessages(soloPullMsg);
  const players = [...pull.players].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <select
      className="select"
      aria-label={t.yourCharacter}
      value={current?.guid ?? ''}
      onChange={(e) => {
        const p = players.find((x) => x.guid === e.target.value);
        setSoloCharacter(p ? p.name : null);
      }}
    >
      {!current && <option value="">{t.choose}</option>}
      {players.map((p) => (
        <option key={p.guid} value={p.guid}>
          {shortName(p.name)} — {specLabel(p.specId)}
          {p.guid === pull.ownerGuid ? t.recordedLog : ''}
        </option>
      ))}
    </select>
  );
}

function WhoAreYou({ pull }: { pull: Pull }) {
  const t = useMessages(soloPullMsg);
  return (
    <div className="panel solo-who">
      <Target size={20} strokeWidth={1.5} className="muted" aria-hidden />
      <div>
        <h3>{t.whoTitle}</h3>
        <p className="muted small">{t.whoText}</p>
      </div>
      <CharacterPicker pull={pull} current={null} />
    </div>
  );
}

// ---- referência do resumo

const pullLabel = (p: Pull) => messagesOf(soloPullMsg).pullLabel(p.pullNumber, p.success);

/** "Fulano", "Fulano · pull 6 (kill)", "Você no pull 6 (kill)" */
function sampleLabel(me: Sample, s: Sample): string {
  if (s.player.guid === me.player.guid) return messagesOf(soloPullMsg).youIn(pullLabel(s.pull));
  return s.pull.id === me.pull.id ? shortName(s.player.name) : `${shortName(s.player.name)} · ${pullLabel(s.pull)}`;
}

function SoloPull({ me, nightPulls, onOpenPerf }: { me: Sample; nightPulls: Pull[]; onOpenPerf?: OpenPerf }) {
  const t = useMessages(soloPullMsg);
  const seek = useSeek();
  const healer = isHealer(me.player);
  const out = outputPerSec(me);

  // a referência é a mesma do Desempenho: o top escolhido lá (o primeiro, se ninguém escolheu). Sem a conta do
  // Warcraft Logs, ou enquanto ele baixa, o melhor da mesma spec na noite (ou você num pull melhor)
  const wcl = useWclTops(me, !healer);
  const { tops, top } = useTopChoice(refKey(me));
  const wanted = healer ? null : top;
  const { sample: topSample, error: topError } = useTopSample(wanted, me, wanted ? tops?.indexOf(wanted) : 0);
  const list = useMemo(() => candidates(me, nightPulls), [me, nightPulls]);
  const fair = useMemo(() => list.filter((s) => fairReference(me, s)), [me, list]);
  const nightRef: Sample | null =
    defaultReference(
      me,
      fair.filter((s) => s.player.guid !== me.player.guid),
    ) ??
    fair.find((s) => s.player.guid === me.player.guid && outputPerSec(s) > out) ??
    null;
  const ref = topSample ?? nightRef;
  const refLabel = topSample ? topSample.source.name : ref ? sampleLabel(me, ref) : t.reference;
  const status = topSample || topError || healer ? null : wanted ? messagesOf(perfViewMsg).downloadingTop(wanted.name) : wcl.busy ? messagesOf(perfPageMsg).searching : null;
  const openPerf = onOpenPerf && ((target: PerfTarget | null) => onOpenPerf({ tab: target?.kind === 'burst' ? 'bursts' : 'lost', target: target ?? undefined, raidKey: topSample ? null : ref ? sampleKey(ref) : undefined }));
  const refOut = ref ? outputPerSec(ref) : 0;
  const diff = refOut > 0 ? ((out - refOut) / refOut) * 100 : null;
  const cds = useMemo(() => detectCooldowns([me, ...list]), [me, list]);
  const bench = useMemo(() => compareWithTops(me.pull, me.player), [me]);
  const ls = useMemo(() => losses(me, bench), [me, bench]);
  // kill: o parse do Warcraft Logs (salvo) e o dele nos kills anteriores deste boss
  const parse = killParseOf(me.pull, me.player);
  const own = ownPreviousParses(me.pull, me.player.name);

  const deaths = myDeaths(me);
  const mechs = myMechanicFailures(me);
  const late = lateDeath(me);
  const mechCount = mechs.reduce((n, m) => n + m.mistakes, 0);
  const r = me.player.rotation;
  const healerCmp = useMemo(() => (healer ? compareHealer(me.pull, me.player) : null), [healer, me]);
  const healerRef = healerCmp?.context.hps ?? null;
  return (
    <div className="solo">
      <div className="solo-head">
        <span className="solo-you">
          <span className="muted small">{t.you}</span>
          <PlayerName name={me.player.name} cls={me.player.class} />
          <span className="muted small">{specLabel(me.player.specId)}</span>
        </span>
        <CharacterPicker pull={me.pull} current={me.player} />
        <ShareMenu
          posts={(detail) => [{ title: playerTitle(me.player.name, me.pull), view: { kind: 'pull', at: me.pull.startMs }, card: <SoloShareCard me={me} ref_={ref} refLabel={refLabel} cds={cds} detail={detail} /> }]}
        />
      </div>

      <StatGrid>
        <Stat
          tone={healer ? 'neutral' : diff == null ? 'neutral' : diff <= -15 ? 'bad' : diff < -3 ? 'warn' : 'good'}
          // healer: o mesmo HPS da luta que a referência usa (cura efetiva no tempo analisado)
          label={healer && healerCmp ? t.hpsEffective : t.perSecondAlive(healer)}
          value={num(healer && healerCmp ? healerCmp.context.you.hps : out)}
          delta={!healer && diff != null ? `${diff >= 0 ? '+' : ''}${diff.toFixed(0)}%` : undefined}
          sub={
            // healer: a referência é a dos logs de fora (nunca um colega da raid); o HPS não é nota
            healer
              ? healerRef
                ? t.refMedian(num(healerRef.median))
                : t.noReference
              : ref
                ? `${refLabel}: ${num(refOut)}`
                : t.noReference
          }
          extra={parse != null ? t.parseLine(parse) + (own.previous ? t.parseVsOwn(own.previous.percent, own.avg ?? own.previous.percent, own.kills) : '') : undefined}
        />
        <Stat
          tone={r ? ({ good: 'good', mid: 'warn', bad: 'bad' } as const)[scoreTone(r.score)] : 'neutral'}
          label={t.rotation}
          value={r ? String(r.score) : t.underConstruction}
          sub={r ? t.idle(mmss(r.downtimeMs)) : specLabel(me.player.specId)}
          onClick={r && onOpenPerf ? () => onOpenPerf({ tab: 'lost' }) : undefined}
        />
        <Stat
          tone={deaths.length ? 'bad' : late ? 'neutral' : 'good'}
          label={t.survival}
          value={deaths.length ? t.diedAt(mmss(deaths[0].death.t)) : late ? t.diedAt(mmss(late.t)) : t.aliveToEnd}
          sub={!deaths.length && late ? t.afterCutoff : t.resultIn(me.pull.success, mmss(me.pull.durationMs))}
        />
        <Stat
          tone={!hasBossRules(me.pull) ? 'neutral' : mechCount === 0 ? 'good' : mechCount <= 2 ? 'warn' : 'bad'}
          label={t.mechErrors}
          value={String(mechCount)}
          sub={hasBossRules(me.pull) ? t.onlyYours : t.noRules}
        />
      </StatGrid>

      {!healer && <LossMoments me={me} ref_={ref} refName={refLabel} unit="DPS" status={status} onOpen={openPerf} />}

      <FixList losses={ls} healer={healer} who="tops" fine={fineChecks(r, ls)} seek={seek} />

      <Mechanics me={me} bench={bench} seek={seek} />
    </div>
  );
}


/**
 * Um número do resumo com a cor do que ele significa: verde bom, amarelo atenção, vermelho ruim,
 * cinza só contexto (o HPS do healer não é nota).
 */
/** Momento do pull: o horário sempre, e o ▶ quando o pull tem vídeo. */
function At({ t, seek }: { t: number; seek: ((t: number) => void) | null }) {
  return (
    <span className="solo-at small tabular">
      {mmss(t)}
      <PlayAt t={t} seek={seek} />
    </span>
  );
}

// ---- sobrevivência e mecânicas

/** Mortes, erros nas mecânicas cadastradas e os defensivos que os tops da spec usam nas mecânicas do boss. */
function Mechanics({ me, bench, seek }: { me: Sample; bench: BenchView | null; seek: ((t: number) => void) | null }) {
  const t = useMessages(soloPullMsg);
  const rt = useMessages(replayMsg);
  const fails = myMechanicFailures(me);
  const deaths = myDeaths(me);
  const defs = bench?.defensives ?? [];
  // replay aberto: "death:<t>" ou "mech:<chave>"
  const [open, setOpen] = useState<string | null>(null);
  const data = useMemo(() => decodeReplay(me.pull), [me.pull]);
  const classes = useMemo(() => new Map(me.pull.players.map((x) => [x.guid, x.class] as const)), [me.pull]);
  const hasData = data.units.size > 0;
  const toggle = (k: string) => (
    <button className={`link small replay-link ${open === k ? 'active' : ''}`} onClick={() => setOpen(open === k ? null : k)} aria-expanded={open === k}>
      <Footprints size={13} strokeWidth={1.75} aria-hidden /> {rt.open(open === k)}
    </button>
  );
  return (
    <section className="perf-section">
      <h4>
        <ShieldAlert size={16} strokeWidth={1.5} className="inline-icon" aria-hidden /> {t.mechanics}
      </h4>
      {fails.length === 0 && deaths.length === 0 && <p className="muted small">{!hasBossRules(me.pull) ? t.bossNoRules : lateDeath(me) ? t.noMistakesLate : t.noMistakes}</p>}
      {deaths.map(({ death: d }) => (
        <div key={d.t} className="solo-mech">
          <Skull size={16} strokeWidth={1.5} className="bad" aria-hidden />
          <div>
            <strong>{t.deathAt(mmss(d.t))}</strong>
            <span className="muted small">
              {' '}
              {d.killingBlow ? (
                <>
                  <SpellName spellId={d.killingBlow.spellId} name={d.killingBlow.spellName} size={14} /> ({d.killingBlow.source})
                </>
              ) : (
                t.unknownKillingBlow
              )}
              {d.causedBy && <Colored text={t.after(d.causedBy.name)} spells={[{ name: d.causedBy.name, spellId: mechanicSpellId(me.pull, d.causedBy.key) }]} />}
            </span>
            <p className="muted small">
              {d.defensivesAvailable.length ? <Colored text={t.availableThen(d.defensivesAvailable.map((x) => x.name).join(', '))} spells={d.defensivesAvailable} /> : t.noDefensive}
              {!d.usedHealthPotion && t.noPotion}
              {d.healthstoneKnown && !d.usedHealthstone && t.noHealthstone}
            </p>
            {hasData && d.replay && toggle(`death:${d.t}`)}
            {open === `death:${d.t}` && d.replay && <DeathReplay death={d} data={data} classes={classes} />}
          </div>
          <At t={d.t} seek={seek} />
        </div>
      ))}
      {fails.map(({ mechanic: m, player: p, mistakes, hits, times }) => {
        const rp = playerReplay(m, me.player.guid);
        const k = `mech:${m.key}`;
        return (
        <div key={m.key} className="solo-mech">
          {m.spellId != null ? <SpellIcon spellId={m.spellId} size={18} /> : <ShieldAlert size={16} strokeWidth={1.5} aria-hidden />}
          <div>
            <strong>{m.name}</strong> <span className="muted small">{hits != null ? t.errorsHits(mistakes, hits) : trLoc(p.message) || t.errors(mistakes)}</span>
            {trLoc(m.tip) && (
              <p className="muted small">
                <Clamp>
                  <Colored text={trLoc(m.tip)} />
                </Clamp>
              </p>
            )}
            {rp && (hasData || rp.data) && toggle(k)}
            {open === k && rp && <ReplayView key={k} data={rp.data ?? data} replay={rp.replay} classes={classes} moment={rp.moment} />}
          </div>
          {(times[0] ?? p.firstT) != null && <At t={(times[0] ?? p.firstT)!} seek={seek} />}
        </div>
        );
      })}
      {defs.length > 0 && (
        <>
          <h5 className="muted small">{t.defensives}</h5>
          <ul className="plain bench-list small">
            {defs.map((d) => (
              <li key={d.spellId}>
                <Colored text={`${t.defensive(d.name, Math.round(d.share * 100))} (${d.spells.map((x) => x.name).join(', ')}).`} />{' '}
                <span className={d.used < d.of / 2 ? 'warn' : 'muted'}>{t.defYou(d.used, d.of)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** Replay da morte do player (golpes tomados e vida ao longo dele). */
function DeathReplay({ death, data, classes }: { death: Death; data: ReturnType<typeof decodeReplay>; classes: Map<string, string | null> }) {
  const { hits, hp } = useMemo(() => deathReplayExtras(death), [death]);
  return <ReplayView data={data} replay={death.replay!} classes={classes} moment="death" hp={hp} dies={death.guid} hits={hits} />;
}
