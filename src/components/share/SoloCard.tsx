import { mmss, num } from '../../lib/format';
import { isHealer, outputPerSec, type CooldownInfo, type Sample, outputUnit } from '../../lib/performance';
import { costLabel as costTierLabel, lateDeath, losses, myDeaths, myMechanicFailures, takenMoreThan, type Loss } from '../../lib/solo';
import { specLabel } from '../../lib/specs';
import { scoreTone } from '../../lib/score';
import { SpellIcon, SpellName } from '../SpellIcon';
import { BossName, Colored, PlayerName } from '../Names';
import { canPairBursts } from '../../lib/bursts';
import { Bursts } from '../perf/Bursts';
import { CooldownTimeline } from '../perf/CooldownTimeline';
import { LossMoments } from '../perf/LossMoments';
import { Card, Section, type CardDetail } from './common';
import { messagesOf, useMessages } from '../../i18n';
import { shareMsg } from './share.i18n';

const SUMMARY_LOSSES = 3;

const costLabel = (l: Loss, unit: string) => {
  const t = messagesOf(shareMsg);
  return l.lost != null ? t.cost(num(l.lost), unit === 'HPS') : costTierLabel(l);
};

/**
 * Modo solo: o pull de um jogador, para mandar a ele (ou guardar). Resumo: os números contra a
 * referência, onde perdeu dano (o gráfico e os 3 momentos), os 3 erros que mais custaram e as
 * mortes/mecânicas. Completo: todos os erros, os bursts, os cooldowns e o dano tomado a mais.
 */
export function SoloShareCard({
  me,
  ref_,
  refLabel,
  cds,
  detail = 'summary',
}: {
  me: Sample;
  ref_: Sample | null;
  refLabel: string;
  cds: Map<number, CooldownInfo>;
  detail?: CardDetail;
}) {
  const t = useMessages(shareMsg);
  const full = detail === 'full';
  const unit = outputUnit(me.player);
  const out = outputPerSec(me);
  const refOut = ref_ ? outputPerSec(ref_) : 0;
  const diff = refOut > 0 ? ((out - refOut) / refOut) * 100 : null;
  const ls = losses(me);
  const shown = full ? ls : ls.slice(0, SUMMARY_LOSSES);
  const deaths = myDeaths(me);
  const late = lateDeath(me);
  const mechs = myMechanicFailures(me);
  const r = me.player.rotation;
  const sameSpec = ref_ != null && ref_.player.specId === me.player.specId;
  const p = me.pull;

  return (
    <Card
      tone={p.success ? 'kill' : 'wipe'}
      wide={full}
      title={
        <>
          <PlayerName name={me.player.name} cls={me.player.class} /> · {specLabel(me.player.specId)}
        </>
      }
      sub={
        <>
          <BossName encounterId={p.encounterId} name={`${p.encounterName} ${p.difficultyName}`} size={16} /> · pull {p.pullNumber} ({p.success ? 'kill' : 'wipe'},{' '}
          {mmss(p.durationMs)}){ref_ ? t.comparedWith(refLabel) : ''}
        </>
      }
      big={diff != null ? `${diff >= 0 ? '+' : ''}${diff.toFixed(0)}%` : undefined}
      bigTone={diff != null && diff < -3 ? 'warn' : ''}
      foot={t.perAliveSecond(unit) + (full ? t.fullReport : '')}
    >
      <div className="share-stats">
        <div>
          <span className="share-muted small">{t.outputLabel(unit === 'HPS')}</span>
          <strong>{num(out)}</strong>
          {ref_ && <span className="share-muted small">{t.reference(num(refOut))}</span>}
        </div>
        <div>
          <span className="share-muted small">{t.rotation}</span>
          <strong>{r ? <span className={`score-pill ${scoreTone(r.score)}`}>{r.score}</span> : '—'}</strong>
          {r && <span className="share-muted small">{t.idle(mmss(r.downtimeMs))}</span>}
        </div>
        <div>
          <span className="share-muted small">{t.survival}</span>
          <strong className={deaths.length ? 'share-bad' : ''}>{deaths.length ? t.diedAt(mmss(deaths[0].death.t)) : late ? t.diedAt(mmss(late.t)) : t.aliveToEnd}</strong>
          {!deaths.length && late && <span className="share-muted small">{t.afterCutoff}</span>}
        </div>
        <div>
          <span className="share-muted small">{t.mechErrors}</span>
          <strong>{mechs.reduce((n, m) => n + m.mistakes, 0)}</strong>
        </div>
      </div>

      {ref_ && !isHealer(me.player) && <LossMoments me={me} ref_={ref_} refName={refLabel} unit={unit} />}

      <Section title={t.nextPull} aside={t.nextPullAside}>
        {shown.length ? (
          <ol className="share-losses">
            {shown.map((l) => (
              <li key={l.key}>
                {l.spellId != null && <SpellIcon spellId={l.spellId} size={16} />} <strong><Colored text={l.title} plainStart={l.spellId != null} /></strong> <span className="share-muted">· {costLabel(l, unit)}</span>
                {l.tip && <div className="share-muted small">{l.tip}</div>}
              </li>
            ))}
            {!full && ls.length > shown.length && <li className="share-more">{t.more(ls.length - shown.length)}</li>}
          </ol>
        ) : (
          <p className="share-muted">{t.nothingSerious}</p>
        )}
      </Section>

      {full && ref_ && <SoloDetails me={me} ref_={ref_} refLabel={refLabel} unit={unit} cds={cds} sameSpec={sameSpec} />}
    </Card>
  );
}

function SoloDetails({ me, ref_, refLabel, unit, cds, sameSpec }: { me: Sample; ref_: Sample; refLabel: string; unit: string; cds: Map<number, CooldownInfo>; sameSpec: boolean }) {
  const t = useMessages(shareMsg);
  const healer = isHealer(me.player);
  const taken = takenMoreThan(me, ref_);
  return (
    <>
      {healer && <LossMoments me={me} ref_={ref_} refName={refLabel} unit={unit} />}
      {sameSpec && canPairBursts(me, ref_) && (
        <section className="perf-section">
          <h4>{t.bursts}</h4>
          <Bursts me={me} ref_={ref_} refName={refLabel} expanded />
        </section>
      )}
      {sameSpec && (
        <section className="perf-section">
          <h4>{t.cooldowns}</h4>
          <CooldownTimeline me={me} ref_={ref_} cds={cds} refName={refLabel} still="all" />
        </section>
      )}
      {taken.length > 0 && (
        <Section title={t.takenMore(refLabel)} aside={t.perAliveMinute}>
          <table className="share-table">
            <thead>
              <tr>
                <th>{t.ability}</th>
                <th className="num">{t.you}</th>
                <th className="num">{t.referenceCol}</th>
                <th className="num">{t.shareOfTaken}</th>
              </tr>
            </thead>
            <tbody>
              {taken.slice(0, 8).map((row) => (
                <tr key={row.name}>
                  <td>
                    <SpellName spellId={row.spellId} name={row.name} size={14} />
                  </td>
                  <td className="num">{num(row.minePerMin)}</td>
                  <td className="num">{num(row.refPerMin)}</td>
                  <td className="num">{(row.share * 100).toFixed(0)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
    </>
  );
}
