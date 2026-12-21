import { describe, expect, it } from 'vitest';
import { nextInGroup } from './groupKeys';

describe('setas em abas e seletores', () => {
  it('vai para a vizinha e dá a volta nas pontas', () => {
    expect(nextInGroup('ArrowRight', 0, 3, true)).toBe(1);
    expect(nextInGroup('ArrowRight', 2, 3, true)).toBe(0);
    expect(nextInGroup('ArrowLeft', 0, 3, true)).toBe(2);
    expect(nextInGroup('Home', 2, 3, true)).toBe(0);
    expect(nextInGroup('End', 0, 3, true)).toBe(2);
  });

  it('para cima e para baixo só nos seletores: nas abas rolam a página', () => {
    expect(nextInGroup('ArrowDown', 0, 3, false)).toBe(1);
    expect(nextInGroup('ArrowDown', 0, 3, true)).toBeNull();
  });

  it('outra tecla ou grupo de uma opção só: nada', () => {
    expect(nextInGroup('a', 0, 3, true)).toBeNull();
    expect(nextInGroup('ArrowRight', 0, 1, true)).toBeNull();
  });
});
