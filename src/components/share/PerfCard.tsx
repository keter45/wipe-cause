import { mmss, num } from '../../lib/format';
import { splitCauses } from '../../lib/causes';
import { canPairBursts } from '../../lib/bursts';
import { detectCooldowns, isHealer, outputPerSec, outputUnit, perfInsights, totalCpm, type Sample } from '../../lib/performance';
import { BossName, Colored, PlayerName } from '../Names';
import { specLabel } from '../../lib/specs';
import { SpellIcon } from '../SpellIcon';
import type { PerfLink } from '../WclTops';
import { wclTopsMsg } from '../WclTops.i18n';
import { Advantage } from '../perf/Advantage';
import { CooldownTimeline } from '../perf/CooldownTimeline';
import { LossMoments } from '../perf/LossMoments';
import { perfPageMsg } from '../perf/page.i18n';
import { Brand, type CardDetail } from './common';

import { Stat, Rotation } from '../perf/sections';
import { Bursts } from '../perf/Bursts';
import { CauseCards, CauseFacts } from '../perf/CauseCards';
import { Character } from '../perf/Character';
import { messagesOf } from '../../i18n';
import { perfViewMsg } from '../perf/perf.i18n';

const SUMMARY_INSIGHTS = 5;

/**
 * Desempenho de um jogador contra a referência, para mandar a quem não tem o app (PNG, HTML ou
 * PDF). Resumo: as causas da diferença, os pontos, onde perdeu dano e os cooldowns principais. Completo: tudo o que
 * a aba mostra, aberto, com os links do fight (clicáveis no PDF e no HTML).
 */
export function PerfShareCard({
  me,
  ref_,
  refName,
  refShort = refName,
  cds,
  links = [],
  detail = 'full',
}: {
  me: Sample;
  ref_: Sample;
  /** a referência por extenso, no título; `refShort` (só o nome) nos gráficos */
  refName: string;
  refShort?: string;
  cds: ReturnType<typeof detectCooldowns>;
  links?: PerfLink[];
  detail?: CardDetail;
}) {
  const full = detail === 'full';
  const t = messagesOf(perfViewMsg);
  const p = messagesOf(perfPageMsg);
  const healer = isHealer(me.player);
  const [mo, ro] = [outputPerSec(me), outputPerSec(ref_)];
  const diff = ro > 0 ? ((mo - ro) / ro) * 100 : 0;
  const allInsights = perfInsights(me, ref_, cds);
  const insights = full ? allInsights : allInsights.slice(0, SUMMARY_INSIGHTS);
  const split = splitCauses(me, ref_);
  return (
    <div className={`share-card perf-card ${full ? '' : 'perf-card-summary'}`}>
      <header className="share-head">
        <div>
          <div className="share-title">
            <PlayerName name={me.player.name} cls={me.player.class} /> · {specLabel(me.player.specId)}
          </div>
          <div className="share-sub">
            <BossName encounterId={me.pull.encounterId} name={`${me.pull.encounterName} ${me.pull.difficultyName}`} size={16} /> ·{' '}
            {t.pullInfo(me.pull.pullNumber, me.pull.success, mmss(me.pull.durationMs))} · {t.comparedWith(refName)}
          </div>
        </div>
        {/* com as causas, a diferença e os números já estão nos cartões */}
        {!split && <div className={`share-big ${diff < -3 ? 'warn' : ''}`}>{ro > 0 ? `${diff >= 0 ? '+' : ''}${diff.toFixed(0)}%` : ''}</div>}
      </header>

      {!split && (
        <div className="kpis">
          <Stat label={t.perSecondAlive(healer)} mine={num(mo)} ref={num(ro)} />
          <Stat label={t.timeAlive} mine={mmss(me.player.aliveMs ?? 0)} ref={mmss(ref_.player.aliveMs ?? 0)} />
          <Stat label={t.cpm} mine={totalCpm(me).toFixed(1)} ref={totalCpm(ref_).toFixed(1)} />
          <Stat label={t.itemLevel} mine={me.player.setup?.itemLevel.toFixed(1) ?? '—'} ref={ref_.player.setup?.itemLevel.toFixed(1) ?? '—'} />
        </div>
      )}

      {split && <CauseCards split={split} />}
      {split && full && <div className="why-all">{split.causes.map((c) => <CauseFacts key={c.key} cause={c} />)}</div>}

      {full && links.length > 0 && (
        <p className="perf-card-links small">
          {links.map((l) => (
            <a key={l.url} href={l.url} target="_blank" rel="noopener noreferrer">
              {messagesOf(wclTopsMsg).who[l.who]}: {l.label}
            </a>
          ))}
        </p>
      )}

      {insights.length > 0 && (
        <section className="perf-section">
          <h4>{t.keyPoints}</h4>
          <ul className="perf-insights">
            {insights.map((i, k) => (
              <li key={k} className={`tone-${i.tone}`}>
                {i.spellId != null && <SpellIcon spellId={i.spellId} size={16} />}
                <Colored text={i.text} plainStart={i.spellId != null} />
              </li>
            ))}
            {!full && allInsights.length > insights.length && <li className="share-more">{t.moreInFull(allInsights.length - insights.length)}</li>}
          </ul>
        </section>
      )}

      {full ? (
        <section className="perf-section">
          <h4>{healer ? p.lostHealing : p.tabs.lost}</h4>
          <Advantage me={me} ref_={ref_} refLabel={refShort} unit={outputUnit(me.player)} casts still idle={me.player.rotation?.idle} />
        </section>
      ) : (
        <LossMoments me={me} ref_={ref_} refName={refShort} unit={outputUnit(me.player)} />
      )}

      {full && canPairBursts(me, ref_) && (
        <section className="perf-section">
          <h4>{t.bursts}</h4>
          <Bursts me={me} ref_={ref_} refName={refShort} expanded />
        </section>
      )}

      <section className="perf-section">
        <h4>{t.cooldowns}</h4>
        <CooldownTimeline me={me} ref_={ref_} cds={cds} refName={refShort} still={full ? 'all' : 'core'} />
      </section>
      {full && (
        <>
          <Rotation me={me} ref_={ref_} cds={cds} expanded />
          <Character me={me} ref_={ref_} expanded />
        </>
      )}

      <footer className="share-foot">
        <span className="share-muted">
          {t.cardFoot}
          {full ? t.cardFull : ''}
        </span>
        <Brand />
      </footer>
    </div>
  );
}

