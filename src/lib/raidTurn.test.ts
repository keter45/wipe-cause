// A vez de enviar do lado do app (docs/designs/raid-turn.md, entrega B): dois apps de verdade (o módulo
// carregado duas vezes) contra as regras do servidor em memória, com o relógio nas mãos do teste.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryDb, type Db } from '../../functions/lib/stores';
import { turn, type TurnAsk } from '../../functions/lib/turn';
import type { LogReport } from '../types';
import type { HistoryEntry } from './api';
import type { TurnPull } from './raidTurn';

type Turn = typeof import('./raidTurn');
type Live = typeof import('./guildLive');
type Guild = typeof import('./guild');

const T0 = Date.UTC(2026, 11, 2, 23, 30);
const S = 1_000;
const MIN = 60_000;
const at = (n: number) => T0 + n * 10 * MIN;
const pull = (n: number, source: 'log' | 'wcl' = 'log'): TurnPull => ({ pull: at(n), n, roster: ['aaaaaaa1', 'aaaaaaa2'], source });

/** Deixa rodar o que já pode rodar (o hash dos nomes sai fora das microtarefas), sem mexer no relógio. */
const settle = async () => {
  for (let i = 0; i < 30; i++) {
    // na mesma fila do hash: com o PC ocupado, a espera acompanha
    await Promise.all(Array.from({ length: 8 }, () => crypto.subtle.digest('SHA-256', new Uint8Array(1))));
    await new Promise((r) => setImmediate(r));
  }
};
const wait = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
};

let db: Db;
let down = false;
let sent: string[];

interface App {
  t: Turn;
  live: Live;
  guild: Guild;
  name: string;
  /** enfileira pulls; cada mensagem vira "Ana 3" em `sent` */
  post: (...n: number[]) => void;
  errors: unknown[];
}

async function openApp(name: string, u: number): Promise<App> {
  vi.resetModules();
  const t = await import('./raidTurn');
  const live = await import('./guildLive');
  const guild = await import('./guild');
  t.setTurnDeps({
    guild: async () => ({ id: 7 }),
    channel: async () => '0123456789abcdef',
    call: async <T,>(g: number, body: object) => {
      if (down) throw new guild.GuildError('offline', 'sem rede');
      return (await turn(db, g, { u, n: name }, { ...body, device: String(u).padStart(16, '0') } as TurnAsk)) as T;
    },
  });
  const errors: unknown[] = [];
  const post = (...ns: number[]) =>
    void t.queuePosts(ns.map((n) => ({ pull: pull(n), send: async (confirm) => void ((await confirm()) && sent.push(`${name} ${n}`)), onError: (e) => errors.push(e) })));
  return { t, live, guild, name, post, errors };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: at(1) + 5 * MIN });
  const m = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v), removeItem: (k: string) => m.delete(k) });
  db = memoryDb();
  down = false;
  sent = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Discord: uma mensagem por pull', () => {
  it('dois apps, três pulls: sai um de cada, na ordem, da mesma pessoa', async () => {
    const [a, b] = [await openApp('Ana', 1), await openApp('Bia', 2)];
    a.post(1);
    await settle();
    b.post(1);
    await settle();
    await wait(10 * MIN);
    // a Bia analisa antes e espera a Ana
    b.post(2, 3);
    await settle();
    expect(sent).toEqual(['Ana 1']);
    expect(b.t.turnState().discord).toMatchObject({ role: 'reserve', by: 'Ana', waiting: true });
    a.post(2, 3);
    await settle();
    await wait(2 * MIN);
    expect(sent).toEqual(['Ana 1', 'Ana 2', 'Ana 3']);
    expect(a.t.turnState().discord).toMatchObject({ role: 'holder', reserves: 1 });
  });

  it('o responsável some: o reserva manda o que faltou, na ordem, e avisa', async () => {
    const [a, b] = [await openApp('Ana', 1), await openApp('Bia', 2)];
    a.post(1);
    await settle();
    await wait(10 * MIN);
    b.post(2);
    await settle();
    await wait(60 * S);
    b.post(3);
    await settle();
    expect(sent).toEqual(['Ana 1']);
    await wait(30 * S);
    expect(sent).toEqual(['Ana 1', 'Bia 2', 'Bia 3']);
    expect(b.t.turnState().notice).toEqual({ kind: 'took', from: 'Ana', why: 'silent', n: 2 });
    // a Ana volta: o pull já saiu, e ela fica sabendo
    a.post(2);
    await settle();
    expect(sent).toHaveLength(3);
    expect(a.t.turnState()).toMatchObject({ discord: { role: 'reserve', by: 'Bia' }, notice: { kind: 'lost', by: 'Bia' } });
  });

  it('assumiram enquanto a imagem era desenhada: não manda dobrado', async () => {
    const [a, b] = [await openApp('Ana', 1), await openApp('Bia', 2)];
    let draw!: () => void;
    const drawn = new Promise<void>((r) => (draw = r));
    void a.t.queuePosts([{ pull: pull(1), send: async (confirm) => void (await drawn, (await confirm()) && sent.push('Ana 1')) }]);
    await settle();
    b.post(1);
    await settle();
    await b.t.claimTurn('discord');
    await settle();
    // enquanto a Ana não responde, a Bia não sabe se saiu
    expect(sent).toEqual([]);
    draw();
    await wait(5 * S);
    expect(sent).toEqual(['Bia 1']);
    expect(b.t.turnState().notice).toBeNull();
  });

  it('o envio falhou: mostra o erro, e o reserva manda depois', async () => {
    const [a, b] = [await openApp('Ana', 1), await openApp('Bia', 2)];
    const onError = vi.fn();
    let fail!: (e: Error) => void;
    const broken = new Promise<void>((_, no) => (fail = no));
    void a.t.queuePosts([{ pull: pull(1), send: () => broken, onError }]);
    await settle();
    b.post(1);
    await settle();
    fail(new Error('webhook apagado'));
    await settle();
    expect(onError).toHaveBeenCalledOnce();
    expect(sent).toEqual([]);
    // mesmo com a Ana seguindo para o próximo
    a.post(2);
    await settle();
    await wait(45 * S);
    expect(sent).toEqual(['Ana 2', 'Bia 1']);
  });

  it('assumir com o outro já enviando: a mensagem não sai dobrada', async () => {
    const [a, b] = [await openApp('Ana', 1), await openApp('Bia', 2)];
    let finish!: () => void;
    const sending = new Promise<void>((r) => (finish = r));
    void a.t.queuePosts([{ pull: pull(1), send: async (confirm) => void ((await confirm()) && (await sending, sent.push('Ana 1'))) }]);
    await settle();
    b.post(1);
    await settle();
    await b.t.claimTurn('discord');
    await wait(20 * S);
    finish();
    await settle();
    await wait(10 * S);
    expect(sent).toEqual(['Ana 1']);
  });

  it('servidor fora do ar, ou que não responde: envia como antes', async () => {
    const a = await openApp('Ana', 1);
    down = true;
    a.post(1);
    await settle();
    expect(sent).toEqual(['Ana 1']);
    a.t.setTurnDeps({ guild: () => new Promise(() => {}) });
    a.post(2);
    await wait(4 * S);
    expect(sent).toHaveLength(1);
    await wait(20 * S);
    expect(sent).toEqual(['Ana 1', 'Ana 2']);
    expect(a.t.turnState().discord.role).toBe('none');
  });

  it('sem login, ou sem conseguir ler o canal: envia', async () => {
    const a = await openApp('Ana', 1);
    a.t.setTurnDeps({ guild: async () => null });
    a.post(1);
    await settle();
    a.t.setTurnDeps({ guild: async () => ({ id: 7 }), channel: async () => null });
    a.post(2);
    await settle();
    expect(sent).toEqual(['Ana 1', 'Ana 2']);
  });
});

describe('sair do ao vivo e o resumo da noite', () => {
  it('quem sai antes passa a vez; o último manda o resumo, uma vez', async () => {
    const [a, b] = [await openApp('Ana', 1), await openApp('Bia', 2)];
    a.post(1);
    await settle();
    b.post(1);
    await settle();
    expect(await a.t.leaveDiscord(pull(1))).toBe(true);
    // sem espera: a vez está livre
    b.post(2);
    await settle();
    expect(sent).toEqual(['Ana 1', 'Bia 2']);
    expect(await b.t.leaveDiscord(pull(2))).toBe(false);
    expect(await b.t.mayRecap(pull(2))).toBe(true);
    expect(await a.t.mayRecap(pull(1))).toBe(false);
  });

  it('desligar no meio de um envio termina o envio antes', async () => {
    const a = await openApp('Ana', 1);
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    void a.t.queuePosts([{ pull: pull(1), send: async (confirm) => void (await gate, (await confirm()) && sent.push('Ana 1')) }]);
    await settle();
    const left = a.t.leaveDiscord();
    go();
    expect(await left).toBe(false);
    expect(sent).toEqual(['Ana 1']);
  });

  it('com wipes e kills desligados, quem sai ainda sabe que ficou alguém enviando', async () => {
    const [a, b] = [await openApp('Ana', 1), await openApp('Bia', 2)];
    a.post(1);
    await settle();
    expect(await b.t.leaveDiscord(pull(1))).toBe(true);
    expect(a.t.turnState().discord.role).toBe('holder');
  });
});

describe('site: só um app publica', () => {
  const entry = { id: 'n1', logPath: 'C:/Logs/WoWCombatLog-1.txt' } as HistoryEntry;
  const report = (n: number) =>
    ({
      file: 'C:/Logs/WoWCombatLog-1.txt',
      pulls: Array.from({ length: n }, (_, i) => ({ encounterId: 3421, difficulty: 16, startMs: at(i + 1), pullNumber: i + 1, players: [{ name: 'Ana-Azralon' }, { name: 'Bia-Azralon' }] })),
    }) as unknown as LogReport;
  const published: string[] = [];
  beforeEach(() => void (published.length = 0));
  const useLive = (a: App, publish?: (n: number) => Promise<void>) =>
    a.live.setLiveDeps({
      list: async () => [entry],
      guild: async () => ({ id: 7 }) as never,
      publish: async (_e, _g, _s, opts) => {
        await publish?.(published.length);
        published.push(a.name);
        // o que o `commit` faz no servidor
        if (opts?.turn) await db.doneTurn({ guild_id: 7, job: 'site', ...opts.turn.proof } as never, opts.turn.proof.pull, Date.now(), 20 * S);
        return { key: 'k', failedReplays: 0, onSite: [] };
      },
    });

  it('o reserva espera, e publica se o responsável não aparece', async () => {
    const [a, b] = [await openApp('Ana', 1), await openApp('Bia', 2)];
    useLive(a);
    useLive(b);
    await a.live.publishLive(report(1));
    await b.live.publishLive(report(1));
    expect(published).toEqual(['Ana']);
    expect(b.t.turnState().site).toMatchObject({ role: 'reserve', by: 'Ana', waiting: false });
    await wait(10 * MIN);
    await b.live.publishLive(report(2));
    await wait(80 * S);
    expect(published).toEqual(['Ana']);
    await wait(10 * S);
    expect(published).toEqual(['Ana', 'Bia']);
  });

  it('assumir publica já o que estava esperando', async () => {
    const [a, b] = [await openApp('Ana', 1), await openApp('Bia', 2)];
    useLive(a);
    useLive(b);
    await a.live.publishLive(report(1));
    await b.live.publishLive(report(2));
    expect(published).toEqual(['Ana']);
    await b.t.claimTurn('site');
    await settle();
    expect(published).toEqual(['Ana', 'Bia']);
  });

  it('análise nova chega enquanto pergunta: é a nova que fica esperando, e sair não deixa nada agendado', async () => {
    const [a, b] = [await openApp('Ana', 1), await openApp('Bia', 2)];
    useLive(a);
    const pulls: number[] = [];
    useLive(b);
    b.live.setLiveDeps({ list: async () => [entry], guild: async () => ({ id: 7 }) as never, publish: async (_e, _g, _s, o) => (pulls.push(o!.turn!.proof.pull), { key: 'k', failedReplays: 0, onSite: [] }) });
    await a.live.publishLive(report(1));
    await wait(20 * MIN);
    const first = b.live.publishLive(report(2));
    void b.live.publishLive(report(3));
    await first;
    await settle();
    await wait(95 * S);
    expect(pulls).toEqual([at(3)]);
    await a.live.publishLive(report(4));
    await b.live.leaveLive();
    await wait(10 * MIN);
    expect(pulls).toHaveLength(1);
  });

  it('perdeu a vez no meio (409 turn): vira reserva, sem erro na tela', async () => {
    const [a, b] = [await openApp('Ana', 1), await openApp('Bia', 2)];
    useLive(b);
    useLive(a, async () => {
      await b.live.publishLive(report(1));
      await b.t.claimTurn('site');
      await settle();
      throw new a.guild.GuildError('turn', 'x');
    });
    await a.live.publishLive(report(1));
    await settle();
    expect(published).toEqual(['Bia']);
    expect(a.t.turnState().site).toMatchObject({ role: 'reserve', by: 'Bia' });
  });

  it('servidor sem a rota (versão antiga): publica como antes; fora do ar: não publica', async () => {
    const a = await openApp('Ana', 1);
    useLive(a);
    down = true;
    await a.live.publishLive(report(1));
    expect(published).toEqual([]);
    a.t.setTurnDeps({ guild: async () => ({ id: 7 }), call: () => Promise.reject(new a.guild.GuildError('route', 'x')) });
    await a.live.publishLive(report(1));
    expect(published).toEqual(['Ana']);
  });
});
