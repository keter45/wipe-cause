import { describe, expect, it } from 'vitest';
import { videoPlan } from './tierVideo';

const total = (plan: { delayMs: number }[]) => plan.reduce((n, s) => n + s.delayMs, 0);

describe('plano do vídeo do tier', () => {
  it('cartão curto: um quadro parado, no meio do quadro', () => {
    const plan = videoPlan([700], 900);
    expect(plan).toEqual([{ card: 0, y: -100, delayMs: 3_500 + 1_500 }]);
  });

  it('cartão alto desce do topo ao fim, sem passar do fim', () => {
    const plan = videoPlan([1300], 900);
    expect(plan[0]).toMatchObject({ card: 0, y: 0, delayMs: 700 });
    expect(plan[plan.length - 1].y).toBe(400);
    const ys = plan.map((s) => s.y);
    expect(ys).toEqual([...ys].sort((a, b) => a - b));
    expect(total(plan)).toBe(3_500 + 1_500);
  });

  it('fusão entre cartões: o próximo aparece aos poucos no começo dele; o último fica mais', () => {
    const plan = videoPlan([1300, 700, 1000], 900);
    const fades = plan.filter((s) => s.next);
    expect(fades).toHaveLength(10);
    expect(fades.slice(0, 5).map((s) => s.next!.alpha)).toEqual([0.2, 0.4, 0.6, 0.8, 1]);
    // o alto sai mostrando o fim; o curto entra centralizado; o alto seguinte entra no topo
    expect(fades[0]).toMatchObject({ card: 0, y: 400, next: { card: 1, y: -100 } });
    expect(fades[5]).toMatchObject({ card: 1, y: -100, next: { card: 2, y: 0 } });
    expect(total(plan)).toBe(3 * 3_500 + 2 * 500 + 1_500);
  });
});
