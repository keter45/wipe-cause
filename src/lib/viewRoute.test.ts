import { describe, expect, it } from 'vitest';
import { historyStep, parseRoute, routeHash, routeUrl, type Route } from './viewRoute';

const PULL = 1796600000000;

describe('endereço da tela', () => {
  it('vai e volta sem perder nada', () => {
    const viewer: Route[] = [
      { page: 'home' },
      { page: 'home', night: '51275c', pull: PULL },
      { page: 'analysis', night: '51275c', pull: PULL },
      { page: 'analysis', night: '51275c', boss: "Ula'tek · Mythic" },
      { page: 'analysis', night: '51275c' },
      { page: 'trends' },
      { page: 'tier' },
    ];
    for (const r of viewer) expect(parseRoute(routeHash(r, true), true)).toEqual(r);
    const editor: Route[] = [{ page: 'browse' }, { page: 'analysis', night: 'x', pull: PULL }, { page: 'settings' }, { page: 'tier' }];
    for (const r of editor) expect(parseRoute(routeHash(r, false), false)).toEqual(r);
  });

  it('a tela de quem abre sem nada não suja o endereço', () => {
    expect(routeHash({ page: 'home' }, true)).toBe('');
    expect(routeHash({ page: 'browse' }, false)).toBe('');
  });

  it('#tier continua abrindo o Tier, também depois da chave da guilda', () => {
    expect(parseRoute('#tier', true)).toEqual({ page: 'tier' });
    expect(parseRoute('#k=abc&tier', true)).toEqual({ page: 'tier' });
    expect(parseRoute('#tier=', true)).toEqual({ page: 'tier' });
  });

  it('o link do início aberto no app completo vai para a análise, e o visitante não cai em tela que não tem', () => {
    expect(parseRoute(`#night=x&pull=${PULL}`, false)).toEqual({ page: 'analysis', night: 'x', pull: PULL });
    expect(parseRoute('#view=settings', true)).toEqual({ page: 'home' });
  });

  it('lixo no endereço = tela inicial', () => {
    expect(parseRoute('#view=xpto&pull=abc', true)).toEqual({ page: 'home' });
    expect(parseRoute('#qualquer', false)).toEqual({ page: 'browse' });
  });

  it('não perde a chave da guilda que ainda não foi lida', () => {
    const loc = { pathname: '/', search: '?g=1', hash: '#k=abc' };
    expect(routeUrl(loc, '#view=trends')).toBe('/?g=1#k=abc&view=trends');
    expect(routeUrl(loc, '')).toBe('/?g=1#k=abc');
    expect(routeUrl({ ...loc, hash: '#tier' }, '')).toBe('/?g=1');
  });
});

describe('o que o voltar desfaz', () => {
  const a: Route = { page: 'analysis', night: 'x', pull: 1 };
  const b: Route = { page: 'analysis', night: 'x', pull: 2 };
  it('escolha da pessoa entra no histórico; seta e ao vivo só atualizam', () => {
    expect(historyStep(a, b, 'user', true)).toBe('push');
    expect(historyStep(a, b, 'step', true)).toBe('replace');
    expect(historyStep(a, b, 'auto', true)).toBe('replace');
    expect(historyStep(a, a, 'user', true)).toBe('none');
  });
  it('a análise nova ganhando o id da noite não vira outra tela', () => {
    expect(historyStep({ page: 'analysis', pull: 1 }, a, 'user', false)).toBe('replace');
    expect(historyStep({ page: 'analysis' }, a, 'user', false)).toBe('push');
  });
});
