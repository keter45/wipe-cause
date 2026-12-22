import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { closing, NARROW } from './navDrawer';

describe('gaveta da lateral', () => {
  it('escolher um item fecha a gaveta e segue com os mesmos argumentos', () => {
    const calls: string[] = [];
    const close = vi.fn(() => void calls.push('fechou'));
    const go = closing({ close }, (a: string, b?: number) => {
      calls.push(`${a}:${b}`);
      return 7;
    });
    expect(go('noite', 3)).toBe(7);
    expect(calls).toEqual(['fechou', 'noite:3']);
  });

  it('o corte é o mesmo do CSS da gaveta', () => {
    const css = readFileSync('src/styles.css', 'utf8').replace(/\r\n/g, '\n');
    const rule = css.slice(css.indexOf('.nav-backdrop {'));
    expect(rule.match(/@media (\([^)]*\))/)?.[1]).toBe(NARROW);
  });
});
