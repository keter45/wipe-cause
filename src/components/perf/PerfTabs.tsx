import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { BenchView } from '../../lib/bench';
import { compareRotation, isHealer, type CooldownInfo, type Sample } from '../../lib/performance';
import { canPairBursts, pairBursts, type PerfTarget } from '../../lib/bursts';
import type { DecisionFinding } from '../../lib/decisions';
import { shortSecs } from '../../lib/format';
import { useMessages } from '../../i18n';
import { SpellName } from '../SpellIcon';
import { HealerPanel } from '../HealerPanel';
import { RotationPanel } from '../RotationPanel';
import { PairBars } from '../ui/CompareBar';
import { Hint } from '../ui/Hint';
import { Advantage, TakenMore, type AdvantageWcl } from './Advantage';
import { CooldownTimeline } from './CooldownTimeline';
import { Bursts, weakBursts } from './Bursts';
import { Character } from './Character';
import { DecisionCards } from './BotParts';
import { causesMsg } from './causes.i18n';
import { perfViewMsg } from './perf.i18n';
import { perfPageMsg } from './page.i18n';

export type PerfTab = 'lost' | 'bursts' | 'cds' | 'opener' | 'casts' | 'character' | 'guide';

const PERF_TABS: PerfTab[] = ['lost', 'bursts', 'cds', 'opener', 'casts', 'character', 'guide'];

/**
 * O detalhe em abas, uma aberta por vez: onde perdeu dano (ou a cura), bursts, cooldowns, casts, personagem
 * e o guia da spec. A abertura fica no burst 1; healer não tem bursts e segue com a aba dela. Contadores só
 * onde há o que corrigir. `ref`: a referência carregada (sem ela, as abas de comparação pedem uma).
 */
export function PerfTabs({
  me,
  ref,
  refName,
  cds,
  bench,
  unit,
  wcl,
  tab,
  onTab,
  missed,
  target,
  decisions = [],
  castsExtra,
}: {
  me: Sample;
  ref: Sample | null;
  refName: string;
  cds: Map<number, CooldownInfo>;
  bench: BenchView | null;
  unit: string;
  wcl?: AdvantageWcl;
  tab: PerfTab;
  onTab: (t: PerfTab) => void;
  /** habilidades com erro no pull (marcadas no guia) */
  missed: Set<number>;
  /** o burst ou o trecho pedido por um link, aberto na aba dele */
  target?: PerfTarget | null;
  /** o que muda com cada proc ativo, contra a referência */
  decisions?: DecisionFinding[];
  /** aba Casts: no lugar dos cartões de `decisions` (o robô tem os dele) */
  castsExtra?: ReactNode;
}) {
  const t = useMessages(perfPageMsg);
  const healer = isHealer(me.player);
  const r = me.player.rotation;
  const paired = !!ref && canPairBursts(me, ref);
  const counts = useMemo(() => tabCounts(me, paired ? ref : null, bench), [me, ref, paired, bench]);
  const hasOpener = !!(r?.opener || bench?.opener);
  const tabs = PERF_TABS.filter((k) => (k === 'opener' ? healer && hasOpener : k === 'bursts' ? !healer : k === 'guide' ? !!r : true));
  const burst = useMemo(() => (target?.kind === 'burst' ? { n: target.n } : null), [target]);
  const stretch = useMemo(() => (target?.kind === 'stretch' ? { startMs: target.startMs } : null), [target]);
  // veio de um link para um trecho: as abas sobem até a vista (o burst rola sozinho até a linha dele)
  const wrap = useRef<HTMLElement>(null);
  const ready = !!ref;
  useEffect(() => {
    if (stretch && ready) wrap.current?.scrollIntoView?.({ block: 'start' });
  }, [stretch, ready]);
  const opener = r && hasOpener && <RotationPanel rotation={r} bench={bench} part="opener" />;
  const label = (k: PerfTab) => (k === 'lost' && healer ? t.tabs.healing : t.tabs[k]);
  const cur = tabs.includes(tab) ? tab : tabs[0];
  return (
    <section className="perf-tabs-wrap" ref={wrap}>
      <div className="solo-tabs perf-tabs" role="tablist" aria-label={t.tabsAria}>
        {tabs.map((k) => (
          <button
            key={k}
            id={`perf-tab-${k}`}
            role="tab"
            aria-selected={cur === k}
            aria-controls={`perf-pane-${k}`}
            tabIndex={cur === k ? 0 : -1}
            className={cur === k ? 'active' : ''}
            onClick={() => onTab(k)}
          >
            {label(k)}
            {counts[k] > 0 && <span className={`tab-count ${k === 'lost' ? 'bad' : 'warn'}`}>{counts[k]}</span>}
          </button>
        ))}
      </div>
      <div className="perf-pane" role="tabpanel" id={`perf-pane-${cur}`} aria-labelledby={`perf-tab-${cur}`}>
        {cur === 'lost' && (
          <>
            {healer && <HealerPanel pull={me.pull} me={me.player} part="healing" />}
            {healer && <h4>{t.lostHealing}</h4>}
            {ref ? (
              <Advantage
                me={me}
                ref_={ref}
                refLabel={refName}
                unit={unit}
                casts
                wcl={wcl}
                pick
                idle={r?.idle}
                stretch={stretch}
                marks={(bench?.windows ?? []).map((w) => ({ t: w.t, label: `${w.name} (${w.k}ª) · ${shortSecs(w.you)} × ${shortSecs(w.tops)}${w.use.length ? ` · ${w.use.map((u) => u.name).join(', ')}` : ''}` }))}
              />
            ) : (
              <p className="muted small">{t.needRef}</p>
            )}
          </>
        )}
        {cur === 'bursts' && (
          <>
            {!ref ? <p className="muted small">{t.needRef}</p> : <Bursts me={me} ref_={ref} refName={refName} wcl={wcl} open={burst} opener={opener} />}
            {!paired && opener}
          </>
        )}
        {cur === 'cds' && (
          <>
            {healer && <HealerPanel pull={me.pull} me={me.player} part="cooldowns" />}
            {ref ? <CooldownTimeline me={me} ref_={ref} cds={cds} refName={refName} /> : r && <RotationPanel rotation={r} bench={bench} part="cooldowns" />}
          </>
        )}
        {cur === 'opener' && opener}
        {cur === 'casts' &&
          (ref ? (
            <>
              <CastsTab me={me} ref_={ref} cds={cds} refName={refName} />
              {castsExtra ?? (decisions.length > 0 && <WithProc items={decisions} who={refName} />)}
              <TakenMore me={me} ref_={ref} />
            </>
          ) : (
            <p className="muted small">{t.needRef}</p>
          ))}
        {cur === 'character' && (ref ? <Character me={me} ref_={ref} /> : <p className="muted small">{t.needRef}</p>)}
        {cur === 'guide' && r && <RotationPanel rotation={r} bench={bench} part="guide" missed={missed} />}
      </div>
    </section>
  );
}

function WithProc({ items, who }: { items: DecisionFinding[]; who: string }) {
  const t = useMessages(causesMsg);
  return (
    <section className="perf-section">
      <h4>
        {t.withProc} <Hint>{t.withProcHint}</Hint>
      </h4>
      <DecisionCards items={items} who={who} />
    </section>
  );
}

/** O que corrigir em cada aba: trechos onde você parou e os tops não, bursts fracos, cooldowns parados, abertura. */
function tabCounts(me: Sample, ref: Sample | null, bench: BenchView | null): Record<PerfTab, number> {
  const r = me.player.rotation;
  const missing = bench?.opener ? (bench.opener.missing?.length ?? 0) : (r?.opener?.missing.length ?? 0);
  return {
    lost: bench?.windows.length ?? 0,
    bursts: ref ? weakBursts(pairBursts(me, ref)) : 0,
    cds: (r?.cooldowns ?? []).filter((c) => c.casts < c.possible).length,
    opener: missing,
    casts: 0,
    character: 0,
    guide: 0,
  };
}

/** A aba que abre: a do erro de maior custo (tempo parado, cooldown, abertura); sem erro, a primeira. */
export function firstTab(kind: string | null, openerMissing: boolean, healer: boolean): PerfTab {
  if (kind === 'cooldown') return 'cds';
  if (kind === 'opener' || (kind == null && openerMissing)) return healer ? 'opener' : 'bursts';
  return 'lost';
}

/** Casts por minuto, você e a referência em barras; começa só nas diferenças. */
function CastsTab({ me, ref_, cds, refName }: { me: Sample; ref_: Sample; cds: Map<number, CooldownInfo>; refName: string }) {
  const t = useMessages(perfPageMsg);
  const v = useMessages(perfViewMsg);
  const rows = useMemo(() => compareRotation(me, ref_, cds), [me, ref_, cds]);
  const [all, setAll] = useState(false);
  const healer = isHealer(me.player);
  const shown = all ? rows : rows.filter((r) => r.flag != null);
  const max = Math.max(1e-9, ...shown.map((r) => Math.max(r.mineCpm, r.refCpm)));
  return (
    <>
      <div className="casts-bar">
        <span className="segmented sm" role="radiogroup" aria-label={t.onlyDiff}>
          <button role="radio" aria-checked={!all} className={!all ? 'active' : ''} onClick={() => setAll(false)}>
            {t.onlyDiff}
          </button>
          <button role="radio" aria-checked={all} className={all ? 'active' : ''} onClick={() => setAll(true)}>
            {t.all}
          </button>
        </span>
        <span className="muted small">
          <span className="cdt-key me" aria-hidden /> {v.you} <span className="cdt-key refbar" aria-hidden /> {refName}
        </span>
      </div>
      {shown.length === 0 ? (
        <p className="muted small">{t.noDiff}</p>
      ) : (
        <div className="table-scroll">
          <table className="perf-table casts-table">
            <thead>
              <tr>
                <th>{v.ability}</th>
                <th>{t.perMin}</th>
                <th className="num">{t.share(healer)}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.spellId}>
                  <td>
                    <SpellName spellId={r.spellId} name={r.name} size={16} />
                  </td>
                  <td>
                    <span className="casts-cell">
                      <PairBars you={r.mineCpm} other={r.refCpm} max={max} label={`${v.you}: ${r.mineCpm.toFixed(1)}. ${v.reference}: ${r.refCpm.toFixed(1)}.`} />
                      <span className="small tabular">
                        {r.mineCpm.toFixed(1)} <span className="muted">│ {r.refCpm.toFixed(1)}</span>
                      </span>
                    </span>
                  </td>
                  <td className="num small tabular">
                    {r.mineShare != null ? `${r.mineShare.toFixed(1)}%` : '—'} <span className="muted">│ {r.refShare != null ? `${r.refShare.toFixed(1)}%` : '—'}</span>
                  </td>
                  <td>{r.flag && <span className={`chip ${r.flag === 'missing' || r.flag === 'low' ? 'warn-chip' : ''}`}>{v.flags[r.flag]}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

