import { describe, expect, it } from 'vitest';
import { pendingNights, publicPath, publicReport, pullName, replayPart, roundNumbers, withReplay, type PublishedNight } from './guild';
import type { HistoryEntry } from './api';
import type { LogReport, Pull } from '../types';

const WIN = String.raw`C:\Users\Fulano\Games\World of Warcraft\_retail_\Logs\WoWCombatLog-120726_205613.txt`;
const LOG1 = String.raw`C:\Users\Fulano\Logs\WoWCombatLog-1.txt`;
const LOG2 = String.raw`D:\outro\WoWCombatLog-2.txt`;

describe('o que vai para o site não leva a pasta do PC', () => {
  it('caminho vira só o nome do arquivo; report do WCL fica como está', () => {
    expect(publicPath(WIN)).toBe('WoWCombatLog-120726_205613.txt');
    expect(publicPath('/home/fulano/Logs/WoWCombatLog.txt')).toBe('WoWCombatLog.txt');
    expect(publicPath('wcl:abc123,def456')).toBe('wcl:abc123,def456');
  });

  it('a noite publicada troca o arquivo, os logs locais e o log de cada pull', () => {
    const r = {
      file: LOG1,
      localLogs: [LOG1, LOG2],
      pulls: [
        { logFile: LOG1, logOffset: 10 },
        { logFile: 'wcl:abc', logOffset: 3 },
      ],
    } as unknown as LogReport;
    const p = publicReport(r);
    expect(JSON.stringify(p)).not.toContain('Fulano');
    expect(p.localLogs).toEqual(['WoWCombatLog-1.txt', 'WoWCombatLog-2.txt']);
    expect(p.pulls.map((x) => x.logFile)).toEqual(['WoWCombatLog-1.txt', 'wcl:abc']);
    // o original não muda (a tela continua com a noite do PC)
    expect(r.file).toContain('Fulano');
  });

  it('o nome do replay é o mesmo antes e depois de tirar a pasta', () => {
    // quem publica calcula pelo caminho do PC; quem vê, pelo nome que veio na noite publicada
    expect(pullName(LOG1, 42)).toBe(pullName('WoWCombatLog-1.txt', 42));
    expect(pullName('wcl:abc', 7)).toMatch(/^[0-9a-f]{16}-7$/);
  });
});

describe('noites do histórico que faltam no site', () => {
  const e = (id: string, savedAt: number, raidStartMs: number) => ({ id, savedAt, raidStartMs }) as unknown as HistoryEntry;
  const pub = (id: string, savedAt: number) => ({ id, savedAt }) as unknown as PublishedNight;

  it('nunca publicadas e reanalisadas depois de publicadas, a mais recente primeiro', () => {
    const out = pendingNights([e('a', 10, 100), e('b', 50, 300), e('c', 10, 200)], [pub('a', 10), pub('b', 20)]);
    expect(out.map((n) => [n.id, n.stale])).toEqual([
      ['b', true],
      ['c', false],
    ]);
  });
});

describe('o que vai para o site fica menor', () => {
  it('números com casas demais: 2 casas, e 3 algarismos abaixo de 1; inteiros ficam', () => {
    const out = JSON.parse(JSON.stringify({ pct: 21.902677536010742, scale: 0.0012345678, t: 48194, hp: 100, neg: -3.14159 }, roundNumbers));
    expect(out).toEqual({ pct: 21.9, scale: 0.00123, t: 48194, hp: 100, neg: -3.14 });
  });

  it('o replay não leva o que a análise já tem, e volta inteiro por cima do pull dela', () => {
    const fight = { id: 1, players: [{ guid: 'a' }], deaths: [{ t: 1 }], mechanics: [], enemySpells: [], enemyHits: [], casts: [{ t: 2 }], fight: { events: [] }, tracks: { stepMs: 250 } } as unknown as Pull;
    const part = replayPart(fight);
    expect(Object.keys(part).sort()).toEqual(['casts', 'fight', 'id', 'tracks']);
    const fromReport = { id: 1, players: [{ guid: 'a', name: 'X' }], deaths: [{ t: 1 }], casts: [{ t: 9 }], tracks: { stepMs: 500 } } as unknown as Pull;
    const back = withReplay(fromReport, part);
    expect(back.players).toBe(fromReport.players);
    expect(back.casts).toBe(part.casts);
    expect(back.tracks).toBe(part.tracks);
  });
});
