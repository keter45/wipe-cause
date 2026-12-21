import type { Pull } from '../../types';
import { phaseCountOf, pullProgress } from '../../lib/phases';
import { pullColor } from '../../lib/pullColors';

/**
 * Até onde o pull foi na luta toda, igual em todas as telas: quanto mais cheia, mais perto do kill;
 * os cortes separam as fases e a cor é a da fase em que acabou (lib/pullColors). O número ao lado
 * diz a fase e a vida que restou; a barra é só o desenho dele, por isso fica fora do leitor de tela.
 */
export function PullProgress({ pull, among = [], large = false }: { pull: Pull; /** os outros pulls: análise antiga não diz quantas fases o boss tem, e o pull que foi mais longe conta */ among?: Pull[]; large?: boolean }) {
  const phases = phaseCountOf([pull, ...among.filter((p) => p.encounterId === pull.encounterId)]);
  return (
    <span className={large ? 'pull-progress large' : 'pull-progress'} aria-hidden>
      <span className="pull-progress-fill" style={{ background: pullColor(pull), transform: `scaleX(${pullProgress(pull, phases)})` }} />
      {Array.from({ length: Math.max(0, phases - 1) }, (_, i) => (
        <span key={i} className="pull-progress-tick" style={{ left: `${((i + 1) / phases) * 100}%` }} />
      ))}
    </span>
  );
}
