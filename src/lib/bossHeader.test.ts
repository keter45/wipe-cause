import { describe, expect, it } from 'vitest';
import type { BossState } from '../types';
import { bossHeader } from './bossHeader';
import { pull } from './test-fixtures';

const b = (name: string, maxHp: number, hpPct: number | null, guid = `${name}-${maxHp}-${hpPct}`): BossState => ({ guid, name, npcId: 1, maxHp, hpPct, hpPctAtCutoff: null });

describe('cabeçalho do pull: vida dos alvos', () => {
  it('Coiled Altar: Malacrass vivo é o principal, Zul\'jan morto fica menor e as 3 Manifestation viram um add', () => {
    const p = pull(1, 0, 345_000, {
      bosses: [b("Zul'jan", 900, 0), b('Hex Lord Malacrass', 800, 40.4), b('Manifestation of Dread', 500, 100, 'm1'), b('Manifestation of Dread', 500, 100, 'm2'), b('Manifestation of Dread', 500, 100, 'm3')],
    });
    const h = bossHeader(p);
    expect(h.main).toEqual({ name: 'Hex Lord Malacrass', hp: 40.4 });
    expect(h.others).toEqual([{ name: "Zul'jan", hp: 0 }]);
    expect(h.adds).toEqual([{ name: 'Manifestation of Dread', count: 3, hp: 100 }]);
  });

  it('o mesmo boss em outra unidade (P3) fica um só, com a vida da unidade viva', () => {
    const p = pull(1, 0, 400_000, { bosses: [b("Zul'jan", 900, 0), b("Zul'jan", 1200, 62), b('Hex Lord Malacrass', 800, 70)] });
    const h = bossHeader(p);
    expect(h.main).toEqual({ name: "Zul'jan", hp: 62 });
    expect(h.others).toEqual([{ name: 'Hex Lord Malacrass', hp: 70 }]);
    expect(h.adds).toEqual([]);
  });

  it('kill: o primeiro da lista é o principal; com corte, vale a vida no corte', () => {
    expect(bossHeader(pull(1, 0, 1, { success: true, bosses: [b('A', 2, 0), b('B', 1, 0)] })).main?.name).toBe('A');
    const cut = pull(1, 0, 1, { cutoffT: 100, bosses: [{ ...b('A', 2, 10), hpPctAtCutoff: 35 }] });
    expect(bossHeader(cut).main).toEqual({ name: 'A', hp: 35 });
  });

  it('sem boss na lista: nada em destaque', () => {
    expect(bossHeader(pull(1, 0, 1, { bosses: [] })).main).toBeNull();
  });
});
