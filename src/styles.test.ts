// A escala de texto e de espaço do app: um valor novo solto no CSS falha aqui, com o seletor.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/styles.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim().replace(/\s+/g, ' '), body: m[2] }));
const values = (prop: string) => rules.flatMap((r) => [...r.body.matchAll(new RegExp(`(?<![\\w-])${prop}:\\s*([^;]+);`, 'g'))].map((m) => ({ sel: r.sel, v: m[1].trim() })));

/** Texto dentro do mapa do replay e dos gráficos é SVG: a unidade é a do desenho, não a da página. */
const SVG_TEXT = /posmap|svg-|\.chart|\.replay-(name|kick|credit|dmg|timer-tag|cone-tag|cc-tag|gate-tag|dot-num|dead)/;
const GAPS = new Set([0, 2, 4, 6, 8, 10, 12, 16, 24, 32]);

describe('escalas do styles.css', () => {
  it('tamanho de texto vem de --text-*', () => {
    const loose = values('font-size').filter((x) => /^[\d.]+px$/.test(x.v) && !SVG_TEXT.test(x.sel) && x.sel !== ':root');
    expect(loose).toEqual([]);
  });

  it('gap fica em 0, 2, 4, 6, 8, 10, 12, 16, 24 ou 32 px', () => {
    const loose = ['gap', 'row-gap', 'column-gap'].flatMap(values).filter((x) => x.v.split(' ').some((p) => /px$/.test(p) && !GAPS.has(parseFloat(p))));
    expect(loose).toEqual([]);
  });

  it('todo var(--x) sem reserva existe', () => {
    const defined = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
    // as que o React põe em `style`
    const inline = new Set(['--tk', '--heat', '--class', '--lines']);
    const missing = [...new Set([...css.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]))].filter((v) => !defined.has(v) && !inline.has(v));
    expect(missing).toEqual([]);
  });
});
