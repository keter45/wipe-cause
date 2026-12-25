import { useMemo, useState, type ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { mmss } from '../../lib/format';
import { COOLDOWN_MIN_GAP_MS, burstWindows, compareCooldowns, cooldownReadyIdle, type CooldownInfo, type CooldownRow, type Sample } from '../../lib/performance';
import { pairedWindow } from '../../lib/bursts';
import { SpellName } from '../SpellIcon';
import { useMessages } from '../../i18n';
import { BurstCompare } from './sections';
import { perfPageMsg } from './page.i18n';

/** Cooldown com usos a menos que a referência (recarga curta: dois ou mais, um de diferença é ruído). */
export function fewerUses(r: CooldownRow): number {
  const short = r.gapMs != null && r.gapMs < COOLDOWN_MIN_GAP_MS;
  const d = r.ref.length - r.mine.length;
  return r.core && d >= (short ? 2 : 1) ? d : 0;
}

/**
 * Os cooldowns dos dois numa linha do tempo só, no tempo em que ambos estavam vivos: seus usos em
 * ponto, os da referência em faixa por trás e o tempo em que o cooldown ficou pronto e parado em
 * vermelho. Os que têm usos a menos ficam em cima; os em dia, agrupados embaixo; os de ocasião, atrás
 * de um botão. Clicar num uso abre a sequência dos 20 s seguintes ao lado da referência. Na imagem de
 * compartilhar não há clique: `still` = 'all' mostra todos; 'core', só os principais.
 */
export function CooldownTimeline({ me, ref_, cds, refName, still }: { me: Sample; ref_: Sample; cds: Map<number, CooldownInfo>; refName: string; still?: 'all' | 'core' }) {
  const t = useMessages(perfPageMsg);
  const { windowMs, rows: all } = useMemo(() => compareCooldowns(me, ref_, cds), [me, ref_, cds]);
  const rows = all.filter((r) => r.mine.length + r.ref.length > 0);
  const [occasional, setOccasional] = useState(false);
  const [use, setUse] = useState<{ name: string; t: number } | null>(null);
  const burst = useMemo(() => {
    if (!use) return null;
    const w = burstWindows(me, ref_, cds, new Set([use.name])).find((x) => x.mine?.start === use.t);
    return w ? pairedWindow(me, ref_, w) : null;
  }, [use, me, ref_, cds]);
  const idle = { mine: me.player.rotation?.idle, ref: ref_.player.rotation?.idle };
  if (rows.length === 0) return <p className="muted small">{t.cdNone}</p>;
  const bad = rows.filter((r) => fewerUses(r) > 0);
  const ok = rows.filter((r) => r.core && fewerUses(r) === 0);
  const rare = rows.filter((r) => !r.core);
  const line = (r: CooldownRow) => (
    <TimelineRow
      key={r.spellId}
      r={r}
      windowMs={windowMs}
      refName={refName}
      picked={use?.name === r.name ? use.t : null}
      onPick={still ? undefined : (at) => setUse(use?.name === r.name && use.t === at ? null : { name: r.name, t: at })}
      detail={burst && use?.name === r.name ? <BurstCompare w={burst} me={me} ref_={ref_} refName={refName} idle={idle} /> : null}
    />
  );
  return (
    <div className="cdt">
      <div className="cdt-legend small muted">
        <span>
          <span className="cdt-key me" aria-hidden /> {t.cdLegendYou}
        </span>
        <span>
          <span className="cdt-key ref" aria-hidden /> {t.cdLegendRef(refName)}
        </span>
        <span>
          <span className="cdt-key lost" aria-hidden /> {t.cdReady}
        </span>
        {!still && <span className="cdt-hint">{t.cdClick}</span>}
      </div>
      {bad.map(line)}
      {ok.length > 0 && (
        <>
          <p className="cdt-group small muted">
            <Check size={13} strokeWidth={2} className="good" aria-hidden /> {t.cdOk(ok.length)}
          </p>
          {ok.map(line)}
        </>
      )}
      {rare.length > 0 && still === 'all' && (
        <>
          <p className="cdt-group small muted">{t.occasionalGroup}</p>
          {rare.map(line)}
        </>
      )}
      {rare.length > 0 && !still && (
        <>
          <button className="link small more-toggle" onClick={() => setOccasional(!occasional)} aria-expanded={occasional}>
            <ChevronDown size={14} strokeWidth={1.5} className={`chev-down ${occasional ? 'open' : ''}`} aria-hidden />
            {occasional ? t.onlyMain : t.occasional(rare.length)}
          </button>
          {occasional && rare.map(line)}
        </>
      )}
    </div>
  );
}

function TimelineRow({
  r,
  windowMs,
  refName,
  picked,
  onPick,
  detail,
}: {
  r: CooldownRow;
  windowMs: number;
  refName: string;
  picked: number | null;
  /** sem ele os usos não são botões */
  onPick?: (t: number) => void;
  /** a janela do uso escolhido */
  detail: ReactNode;
}) {
  const t = useMessages(perfPageMsg);
  const at = (ms: number) => `${Math.min(100, Math.max(0, (ms / windowMs) * 100))}%`;
  const lost = cooldownReadyIdle(r.mine, r.gapMs, 0, windowMs);
  const fewer = fewerUses(r);
  return (
    <>
      <div className="cdt-row">
        <SpellName spellId={r.spellId} name={r.name} size={18} />
        <div className="cdt-track" role="group" aria-label={`${r.name}: ${t.cdLegendYou} ${r.mine.map(mmss).join(', ') || '—'}; ${t.cdLegendRef(refName)} ${r.ref.map(mmss).join(', ') || '—'}`}>
          {r.ref.map((x, i) => (
            <span key={`r${i}`} className="cdt-ref" style={{ left: at(x) }} title={`${refName}: ${mmss(x)}`} />
          ))}
          {lost.map(([a, b], i) => (
            <span key={`l${i}`} className="cdt-lost" style={{ left: at(a), width: `calc(${at(b)} - ${at(a)})` }} title={`${t.cdReady}: ${mmss(a)}–${mmss(b)}`} />
          ))}
          {r.mine.map((x, i) =>
            !onPick ? (
              <span key={`m${i}`} className="cdt-me" style={{ left: at(x) }} />
            ) : (
            <button
              key={`m${i}`}
              type="button"
              className={`cdt-me ${picked === x ? 'active' : ''}`}
              style={{ left: at(x) }}
              aria-pressed={picked === x}
              aria-label={t.cdUse(r.name, mmss(x))}
              title={t.cdUse(r.name, mmss(x))}
              onClick={() => onPick(x)}
            />
            ),
          )}
        </div>
        <span className="cdt-res small tabular">
          <span className={fewer ? 'bad' : 'good'}>{r.mine.length}</span> <span className="muted">│ {r.ref.length}</span>
          {fewer > 0 && <span className="bad"> · {t.cdFewer(fewer)}</span>}
        </span>
      </div>
      {detail && <div className="cdt-burst">{detail}</div>}
    </>
  );
}
