import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LiveStatus } from '../lib/api';
import type { LogReport } from '../types';
import { webListen } from './events';
import { currentSession, liveStart, liveStatus, liveStop, scanLines, tick } from './live';

const T = '12/9/2026 21:00:00.000-3  ';
const START = `${T}ENCOUNTER_START,3492,"Ula'tek",16,20,2939\n`;
const END = `${T}ENCOUNTER_END,3492,"Ula'tek",16,20,0,182000\n`;

describe('linhas do log ao vivo', () => {
  it('acha início e fim de encontro e guarda a linha pela metade', () => {
    const a = scanLines(`${T}COMBAT_LOG_VERSION,22\n${START}${T}SPELL_DAMAGE,x\n${T}ENCOUNTER_EN`);
    expect(a.events).toEqual([{ kind: 'start', name: "Ula'tek" }]);
    expect(a.carry).toBe(`${T}ENCOUNTER_EN`);
    const b = scanLines(a.carry + `D,3492,"Ula'tek",16,20,0,182000\n`);
    expect(b.events).toEqual([{ kind: 'end' }]);
    expect(b.carry).toBe('');
  });

  it('nome de habilidade com ENCOUNTER_ no meio da linha não conta', () => {
    const line = `${T}SPELL_AURA_APPLIED,Player-1,"Fulano",0x512,0x0,Creature-0,"Boss",0xa48,0x0,1,"Weird ENCOUNTER_END aura",0x1,DEBUFF\n`;
    expect(scanLines(line).events).toEqual([]);
  });
});

/** Log que cresce: cada `write` acrescenta texto e avança a data do arquivo. */
function growingLog(name: string) {
  let text = `${T}COMBAT_LOG_VERSION,22\n`;
  let modified = 1000;
  return {
    name,
    write: (s: string) => {
      text += s;
      modified += 1;
    },
    file: () => new File([text], name, { lastModified: modified }),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('ao vivo no site', () => {
  afterEach(() => liveStop());

  it('mostra o que já aconteceu, acompanha o pull e reanalisa no fim', async () => {
    const log = growingLog('WoWCombatLog-120926_203000.txt');
    const analyze = vi.fn(async (name: string) => ({ file: name, pulls: [] }) as unknown as LogReport);
    const reports: LogReport[] = [];
    const states: LiveStatus[] = [];
    const offR = await webListen<LogReport>('live-report', (e) => reports.push(e.payload));
    const offS = await webListen<LiveStatus>('live-status', (e) => states.push(e.payload));

    const st = await liveStart(null, 3, analyze, { newest: async () => log.file(), file: async () => log.file(), sleep: async () => {} });
    expect(st).toMatchObject({ active: true, state: 'analyzing', file: log.name });
    await flush();
    // a análise do começo (a raid pode já estar em andamento)
    expect(analyze).toHaveBeenCalledWith(log.name, 3);
    expect(reports).toHaveLength(1);
    expect(liveStatus().analyzed).toBe(0);

    // linha do início pela metade: nada; completa: em combate
    log.write(START.slice(0, 40));
    await tick(currentSession()!);
    expect(liveStatus().state).toBe('watching');
    log.write(START.slice(40));
    await tick(currentSession()!);
    expect(liveStatus()).toMatchObject({ state: 'in_combat', encounter: "Ula'tek" });

    // fim do pull: reanalisa o log inteiro e conta o pull
    log.write(`${T}SPELL_DAMAGE,x\n${END}`);
    await tick(currentSession()!);
    expect(analyze).toHaveBeenCalledTimes(2);
    expect(reports).toHaveLength(2);
    expect(liveStatus()).toMatchObject({ state: 'watching', encounter: null, analyzed: 1 });

    // nada novo: não reanalisa
    await tick(currentSession()!);
    expect(analyze).toHaveBeenCalledTimes(2);

    liveStop();
    expect(states.at(-1)).toMatchObject({ active: false, state: 'stopped' });
    offR();
    offS();
  });

  it('troca para o log novo quando o WoW abre outro arquivo', async () => {
    const first = growingLog('WoWCombatLog-1.txt');
    const second = growingLog('WoWCombatLog-2.txt');
    let newest = first;
    const analyze = vi.fn(async (name: string) => ({ file: name, pulls: [] }) as unknown as LogReport);
    const files: Record<string, typeof first> = { [first.name]: first, [second.name]: second };
    await liveStart(null, 0, analyze, { newest: async () => newest.file(), file: async (n) => files[n]?.file() ?? null, sleep: async () => {} });
    await flush();

    second.write(''); // mais novo que o primeiro
    second.write('');
    newest = second;
    await tick(currentSession()!);
    expect(liveStatus().file).toBe(second.name);
    second.write(START + END);
    await tick(currentSession()!);
    expect(analyze).toHaveBeenLastCalledWith(second.name, 0);
  });

  it('o pull que termina durante a análise entra na olhada seguinte', async () => {
    const log = growingLog('WoWCombatLog-4.txt');
    // o que o WoW escreve enquanto cada análise roda
    const during = [START + END, '', END.slice(30), ''];
    const analyze = vi.fn(async (name: string) => {
      log.write(during.shift() ?? '');
      return { file: name, pulls: [] } as unknown as LogReport;
    });
    await liveStart(null, 0, analyze, { newest: async () => log.file(), file: async () => log.file(), sleep: async () => {} });
    await flush();
    expect(analyze).toHaveBeenCalledTimes(1);
    await tick(currentSession()!); // terminou durante a análise do começo
    expect(analyze).toHaveBeenCalledTimes(2);

    // a análise começa com a linha seguinte pela metade, que se completa durante ela
    log.write(START + END + END.slice(0, 30));
    await tick(currentSession()!);
    expect(analyze).toHaveBeenCalledTimes(3);
    await tick(currentSession()!);
    expect(analyze).toHaveBeenCalledTimes(4);
    await tick(currentSession()!); // nada novo: não reanalisa
    expect(analyze).toHaveBeenCalledTimes(4);
  });

  it('o que chega durante a espera já está na análise: não reanalisa', async () => {
    const log = growingLog('WoWCombatLog-5.txt');
    const analyze = vi.fn(async (name: string) => ({ file: name, pulls: [] }) as unknown as LogReport);
    await liveStart(null, 0, analyze, { newest: async () => log.file(), file: async () => log.file(), sleep: async () => log.write(START + END) });
    await flush();
    log.write(START + END);
    await tick(currentSession()!);
    await tick(currentSession()!);
    expect(analyze).toHaveBeenCalledTimes(2);
  });

  it('sem log na pasta: avisa e não liga', async () => {
    await expect(liveStart(null, 0, vi.fn(), { newest: async () => null })).rejects.toMatch(/WoWCombatLog/);
    expect(liveStatus().active).toBe(false);
  });

  it('desligado no meio da análise: não mostra o resultado', async () => {
    const log = growingLog('WoWCombatLog-3.txt');
    let release: () => void = () => {};
    const analyze = vi.fn(() => new Promise<LogReport>((r) => (release = () => r({ file: log.name, pulls: [] } as unknown as LogReport))));
    const reports: LogReport[] = [];
    const off = await webListen<LogReport>('live-report', (e) => reports.push(e.payload));
    await liveStart(null, 0, analyze, { newest: async () => log.file(), file: async () => log.file(), sleep: async () => {} });
    liveStop();
    release();
    await flush();
    expect(reports).toHaveLength(0);
    off();
  });
});
