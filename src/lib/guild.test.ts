import { describe, expect, it } from 'vitest';
import { publicPath, publicReport, pullName } from './guild';
import type { LogReport } from '../types';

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
