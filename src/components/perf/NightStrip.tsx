import type { NightPoint } from '../../lib/bursts';
import { fraction } from '../../lib/format';
import { useMessages } from '../../i18n';
import { causesMsg } from './causes.i18n';

/** A noite contra a mesma referência: uma barra por pull (% dela no mesmo tempo de luta); clicar abre o pull. */
export function NightStrip({ points, current, who, onPull }: { points: NightPoint[]; current: number; who: string; onPull?: (id: number) => void }) {
  const t = useMessages(causesMsg);
  if (points.filter((p) => p.share != null).length < 2) return null;
  const max = Math.max(1.1, ...points.map((p) => p.share ?? 0));
  return (
    <section className="night-strip" aria-label={t.nightAria(who)}>
      <span className="small muted">{t.night}</span>
      <div className="night-bars" style={{ maxWidth: points.length * 56 }}>
        <span className="night-line" style={{ bottom: `calc(18px + (100% - 18px) * ${1 / max})` }} aria-hidden />
        {points.map(({ pull, share }) => {
          const label = share != null ? t.nightPull(pull.pullNumber, fraction(share), who) : t.nightNone(pull.pullNumber);
          return (
            <button key={pull.id} type="button" className="night-bar" aria-current={pull.id === current ? 'true' : undefined} aria-label={label} title={label} disabled={!onPull || share == null} onClick={() => onPull?.(pull.id)}>
              <span className="night-fill-track">{share != null && <span className="night-fill" style={{ height: `${(share / max) * 100}%` }} />}</span>
              <span className="night-n tabular">{pull.pullNumber}</span>
            </button>
          );
        })}
      </div>
      <span className="small muted">{t.nightLine(who)}</span>
    </section>
  );
}
