import { describe, expect, it } from 'vitest';
import { loadAllRefs, loadRefs, refFileCount, refsReady, specBench, specHealRefs } from './refs';

describe('referências por spec, sob demanda', () => {
  it('nada na memória até alguém pedir; a spec pedida vem sozinha', async () => {
    expect(refsReady(253)).toBe(false);
    expect(specBench(253)).toBeUndefined();
    await loadRefs([253, null]);
    expect(refsReady(253)).toBe(true);
    expect(specBench(253)!.name).toBe('Beast Mastery Hunter');
    expect(refsReady(251)).toBe(false);
  });

  it('spec sem referência e jogador sem spec não esperam nada', () => {
    expect(refsReady(null)).toBe(true);
    expect(refsReady(73)).toBe(true); // Protection Warrior: tank, sem tops
  });

  it('todo arquivo de referência é achado pelo id da spec', async () => {
    const all = await loadAllRefs();
    expect(all.benches).toHaveLength(refFileCount.benches);
    expect(all.heals).toHaveLength(refFileCount.heals);
    for (const b of all.benches) expect(specBench(b.spec)).toBe(b);
    for (const h of all.heals) expect(specHealRefs(h.spec)).toBe(h);
  });
});
