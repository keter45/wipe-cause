import { useMemo, useState, type KeyboardEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import type { BenchView } from '../../lib/bench';
import { compareRotation, isHealer, type CooldownInfo, type Sample } from '../../lib/performance';
import { shortSecs } from '../../lib/format';
import { useMessages } from '../../i18n';
import { SpellName } from '../SpellIcon';
import { HealerPanel } from '../HealerPanel';
import { RotationPanel } from '../RotationPanel';
import { PairBars } from '../ui/CompareBar';
import { Advantage, TakenMore, type AdvantageWcl } from './Advantage';
import { CooldownTimeline } from './CooldownTimeline';
import { Potions, SetupView } from './sections';
import { perfViewMsg } from './perf.i18n';
import { perfPageMsg } from './page.i18n';

export type PerfTab = 'lost' | 'cds' | 'opener' | 'casts' | 'guide';

export const PERF_TABS: PerfTab[] = ['lost', 'cds', 'opener', 'casts', 'guide'];

/**
 * O detalhe em abas, uma aberta por vez: onde perdeu dano (ou a cura), cooldowns, abertura, casts e o
 * guia da spec. Contadores só onde há o que corrigir. `ref`: a referência carregada (sem ela, as abas
 * de comparação pedem uma).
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
}) {
  const t = useMessages(perfPageMsg);
  const healer = isHealer(me.player);
  const r = me.player.rotation;
  const counts = tabCounts(me, bench);
  const tabs = PERF_TABS.filter((k) => (k === 'opener' ? !!(r?.opener || bench?.opener) : k === 'guide' ? !!r : true));
  const label = (k: PerfTab) => (k === 'lost' && healer ? t.tabs.healing : t.tabs[k]);
  const onKey = (e: KeyboardEvent) => {
    const i = tabs.indexOf(tab);
    if (e.key === 'ArrowRight') onTab(tabs[(i + 1) % tabs.length]);
    else if (e.key === 'ArrowLeft') onTab(tabs[(i - 1 + tabs.length) % tabs.length]);
    else return;
    e.preventDefault();
  };
  const cur = tabs.includes(tab) ? tab : tabs[0];
  return (
    <section className="perf-tabs-wrap">
      <div className="solo-tabs perf-tabs" role="tablist" aria-label={t.tabsAria} onKeyDown={onKey}>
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
                marks={(bench?.windows ?? []).map((w) => ({ t: w.t, label: `${w.name} (${w.k}ª) · ${shortSecs(w.you)} × ${shortSecs(w.tops)}${w.use.length ? ` · ${w.use.map((u) => u.name).join(', ')}` : ''}` }))}
              />
            ) : (
              <p className="muted small">{t.needRef}</p>
            )}
          </>
        )}
        {cur === 'cds' && (
          <>
            {healer && <HealerPanel pull={me.pull} me={me.player} part="cooldowns" />}
            {ref ? <CooldownTimeline me={me} ref_={ref} cds={cds} refName={refName} /> : r && <RotationPanel rotation={r} bench={bench} part="cooldowns" />}
          </>
        )}
        {cur === 'opener' && r && <RotationPanel rotation={r} bench={bench} part="opener" />}
        {cur === 'casts' && (ref ? <CastsTab me={me} ref_={ref} cds={cds} /> : <p className="muted small">{t.needRef}</p>)}
        {cur === 'guide' && r && <RotationPanel rotation={r} bench={bench} part="guide" missed={missed} />}
      </div>
    </section>
  );
}

/** O que corrigir em cada aba: trechos onde você parou e os tops não, cooldowns parados, abertura. */
export function tabCounts(me: Sample, bench: BenchView | null): Record<PerfTab, number> {
  const r = me.player.rotation;
  const missing = bench?.opener ? (bench.opener.missing?.length ?? 0) : (r?.opener?.missing.length ?? 0);
  return {
    lost: bench?.windows.length ?? 0,
    cds: (r?.cooldowns ?? []).filter((c) => c.casts < c.possible).length,
    opener: missing,
    casts: 0,
    guide: 0,
  };
}

/** A aba que abre: a do erro de maior custo (tempo parado, cooldown, abertura); sem erro, a primeira. */
export function firstTab(kind: string | null, openerMissing: boolean): PerfTab {
  if (kind === 'cooldown') return 'cds';
  if (kind === 'opener' || (kind == null && openerMissing)) return 'opener';
  return 'lost';
}

/** Casts por minuto, você e a referência em barras; começa só nas diferenças. Embaixo, recolhidos: poções, dano tomado a mais e setup. */
function CastsTab({ me, ref_, cds }: { me: Sample; ref_: Sample; cds: Map<number, CooldownInfo> }) {
  const t = useMessages(perfPageMsg);
  const v = useMessages(perfViewMsg);
  const rows = useMemo(() => compareRotation(me, ref_, cds), [me, ref_, cds]);
  const [all, setAll] = useState(false);
  const [more, setMore] = useState(false);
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
          <span className="cdt-key me" aria-hidden /> {v.you} <span className="cdt-key refbar" aria-hidden /> {v.reference}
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
      <button className="link small more-toggle" onClick={() => setMore(!more)} aria-expanded={more}>
        <ChevronDown size={14} strokeWidth={1.5} className={`chev-down ${more ? 'open' : ''}`} aria-hidden />
        {t.more2}
      </button>
      {more && (
        <>
          <Potions me={me} ref_={ref_} />
          <TakenMore me={me} ref_={ref_} />
          <SetupView me={me.player} ref_={ref_.player} />
        </>
      )}
    </>
  );
}

