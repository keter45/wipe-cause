import { useMemo } from 'react';
import { ArrowRight, ChevronRight, Clock3 } from 'lucide-react';
import { BURST_SHIFT_MS, lossMoments, lossStretches, type LossMoment, type PerfTarget } from '../../lib/bursts';
import { mmss, num, wholeSecs } from '../../lib/format';
import { isHealer, type Sample } from '../../lib/performance';
import { castDiff, relevantSpells, timelineOf } from '../../lib/solo';
import { useMessages } from '../../i18n';
import { OutputChart } from '../SoloCharts';
import { SpellIcon } from '../SpellIcon';
import { burstsMsg } from './bursts.i18n';

/** Menos parado que isto num trecho não explica a perda. */
const IDLE_MIN_MS = 1_500;

/**
 * "Onde você perdeu dano" da página Você: o dano dos dois ao longo do pull e os três momentos que mais
 * custaram. Cada um abre o Desempenho naquele burst ou trecho.
 */
export function LossMoments({ me, ref_, refName, unit, status, onOpen }: { me: Sample; ref_: Sample | null; refName: string; unit: string; status?: string | null; onOpen?: (t: PerfTarget | null) => void }) {
  const t = useMessages(burstsMsg);
  const moments = useMemo(() => (ref_ ? lossMoments(me, ref_) : []), [me, ref_]);
  const [mine, theirs] = [timelineOf(me.player), ref_ ? timelineOf(ref_.player) : []];
  if (!mine.length || (!theirs.length && !status)) return null;
  return (
    <section className="moments">
      <h4>
        {t.lostTitle(isHealer(me.player))} {ref_ && <span className="muted small">{t.comparing(refName)}</span>}
        {ref_ && onOpen && (
          <button className="link small moments-all" onClick={() => onOpen(null)}>
            {t.openPerf} <ArrowRight size={13} strokeWidth={1.75} aria-hidden />
          </button>
        )}
      </h4>
      {status && (
        <p className="muted small" role="status">
          {status}
        </p>
      )}
      {theirs.length > 0 && <OutputChart mine={mine} ref={theirs} windows={moments} unit={unit} refLabel={refName} idle={me.player.rotation?.idle} />}
      {theirs.length > 0 && moments.length === 0 && <p className="muted small">{t.neverBehind}</p>}
      <div className="moment-list">
        {ref_ && moments.map((m, i) => <Moment key={m.startMs} n={i + 1} m={m} me={me} ref_={ref_} onOpen={onOpen && (() => onOpen(m.target))} />)}
      </div>
    </section>
  );
}

function Moment({ n, m, me, ref_, onOpen }: { n: number; m: LossMoment; me: Sample; ref_: Sample; onOpen?: () => void }) {
  const t = useMessages(burstsMsg);
  const range = `${mmss(m.startMs)}–${mmss(m.endMs)}`;
  const title = m.burst ? t.burst(m.burst.n) : range;
  const lost = num(m.lost);
  const body = (
    <>
      <span className="out-band-n small" aria-hidden>
        {n}
      </span>
      <span className="moment-main">
        <strong>{title}</strong>
        {m.burst && <span className="muted small tabular">{mmss(m.startMs)}</span>}
        <span className="small moment-why">
          <Why m={m} me={me} ref_={ref_} />
        </span>
      </span>
      <strong className="serious tabular">−{lost}</strong>
      {onOpen && <ChevronRight size={16} strokeWidth={1.75} className="muted" aria-hidden />}
    </>
  );
  // na imagem de compartilhar não há o que abrir
  if (!onOpen) return <div className="moment still">{body}</div>;
  return (
    <button type="button" className="moment" onClick={onOpen} aria-label={t.open(title, lost)}>
      {body}
    </button>
  );
}

/** Uma razão só, a que se vê no log: morreu, não usou, usou em outra hora, ficou parado ou castou menos de algo. */
function Why({ m, me, ref_ }: { m: LossMoment; me: Sample; ref_: Sample }) {
  const t = useMessages(burstsMsg);
  const b = m.burst;
  const alive = me.player.aliveMs ?? me.pull.analyzedMs;
  if (alive < m.endMs && me.player.deaths > 0) return <span className="serious">{t.died(mmss(alive))}</span>;
  if (b && !b.mine) return <span className="serious">{t.notUsed}</span>;
  if (b?.shiftMs != null && Math.abs(b.shiftMs) > BURST_SHIFT_MS)
    return (
      <span className="warn">
        <Clock3 size={12} strokeWidth={2} aria-hidden /> {(b.shiftMs > 0 ? t.late : t.early)(wholeSecs(Math.abs(b.shiftMs)))}
      </span>
    );
  const idle = (me.player.rotation?.idle ?? []).reduce((s, [a, z]) => s + Math.max(0, Math.min(z, m.endMs) - Math.max(a, m.startMs)), 0);
  if (idle >= IDLE_MIN_MS) return <span className="warn">{t.idle(wholeSecs(idle))}</span>;
  if (b) return null;
  const w = lossStretches(me, ref_, 6).find((x) => x.startMs === m.startMs);
  const miss = w ? castDiff(w, relevantSpells(me.player, ref_.player)).slice(0, 3) : [];
  return (
    <>
      {miss.map((d) => (
        <span key={d.name} className="moment-miss tabular">
          <SpellIcon spellId={d.spellId} size={16} title={d.name} /> −{d.ref - d.mine}
        </span>
      ))}
    </>
  );
}
