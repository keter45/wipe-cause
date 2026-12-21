import { describe, expect, it } from 'vitest';
import { pullColor } from './pullColors';

const mark = (key: string, t: number) => ({ key, name: key, t });
const pull = (keys: string[], phaseCount?: number, success = false) => ({ success, phaseCount, phaseMarks: keys.map((k, i) => mark(k, i * 1000)) }) as Parameters<typeof pullColor>[0];

describe('cor do pull', () => {
  it('kill é verde em qualquer boss', () => {
    expect(pullColor(pull(['p1', 'p2', 'p3'], 3, true))).toBe('var(--kill)');
    expect(pullColor(pull([], undefined, true))).toBe('var(--kill)');
  });

  it('a primeira fase, as do meio e a última têm cores próprias', () => {
    expect(pullColor(pull(['p1'], 3))).toBe('var(--accent)');
    expect(pullColor(pull(['p1', 'p2'], 3))).toBe('var(--info)');
    expect(pullColor(pull(['p1', 'p2', 'p3'], 3))).toBe('var(--phase-3)');
    expect(pullColor(pull(['p1', 'int', 'p2'], 4))).toBe('var(--info)');
    expect(pullColor(pull(['p1', 'p2'], 2))).toBe('var(--phase-3)');
  });

  it('boss de uma fase só fica no azul da série', () => {
    expect(pullColor(pull([]))).toBe('var(--viz-series)');
  });
});
