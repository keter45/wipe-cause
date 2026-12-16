import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MechanicResult } from '../types';
import { MemoryStorage } from './sharedPrefs';
import { death, pull } from './test-fixtures';
import { analyzePull } from './verdict';
import { scorePull } from './score';
import { summarizeNight } from './night';
import { KEYS } from './storage';
import { metricOptions } from './bossMetrics';
import { mechanicLanes } from './fight';
import { weighLanes } from './timelineMoments';

// gravar o ajuste pode falhar (teste da migração)
const saveFails = { on: false };
vi.mock('./rules', async (orig) => {
  const real = await orig<typeof import('./rules')>();
  return { ...real, rulesSaveTuning: async (t: Parameters<typeof real.rulesSaveTuning>[0]) => {
    if (saveFails.on) throw new Error('sem disco');
    return real.rulesSaveTuning(t);
  } };
});

// a camada guarda a cópia de tela no localStorage (é o que vai para o link de visualização)
(globalThis as { localStorage?: Storage }).localStorage = new MemoryStorage();
const mv = await import('./mechanicView');

const ENC = 3429;
const mech = (key: string, over: Partial<MechanicResult> = {}): MechanicResult => ({
  key,
  name: key,
  spellId: null,
  kind: 'failure_event',
  severity: 'major',
  tip: '',
  evaluated: true,
  failures: 1,
  summary: '',
  players: [{ guid: 'A', name: 'A-Realm', count: 1, amount: 0, firstT: 0, credit: false, message: '' }],
  events: [{ t: 1000, guid: 'A' } as never],
  ...over,
});

const base = [
  {
    encounterId: ENC,
    mechanics: [
      { key: 'ghosts', name: 'Malevolent Resonance', callout: { pt: 'Fantasmas se encostando', en: 'Ghosts touching' }, severity: 'wipe' as const },
      { key: 'pulse', name: 'Coalesced Venom', severity: 'major' as const },
      { key: 'waves', name: 'Caustic Waves', severity: 'minor' as const, bySeverity: { mythic: 'major' as const } },
    ],
  },
];

const night = (difficultyId = 16) =>
  pull(1, 0, 60_000, {
    encounterId: ENC,
    difficultyId,
    mechanics: [
      // nome guardado numa análise antiga, antes do `callout`
      mech('ghosts', { name: 'Malevolent Resonance (ghosts touching)', severity: 'wipe', spellId: 77 }),
      mech('pulse', { name: 'Coalesced Venom (pulse)' }),
      mech('waves', { name: 'Caustic Waves', severity: 'major' }),
    ],
    deaths: [death('A', 2000, { killingBlowMechanic: 'Malevolent Resonance (ghosts touching)', killingBlow: { spellId: 77, spellName: 'Malevolent Resonance' } as never })],
    trigger: { key: 'ghosts', name: 'Malevolent Resonance (ghosts touching)', t: 1000, deaths: 1 },
  });

describe('mechanicView', () => {
  beforeEach(() => {
    localStorage.clear();
    mv.__setMechanicViewState(base, []);
  });

  it('nome: apelido do boss por cima do nome guardado, com o nome do jogo ao lado', () => {
    const p = mv.viewPull(night());
    const g = p.mechanics.find((m) => m.key === 'ghosts')!;
    expect([g.name, g.originalName]).toEqual(['Fantasmas se encostando', 'Malevolent Resonance']);
    // sem apelido: o nome da regra de hoje (sem o parêntese antigo)
    expect(p.mechanics.find((m) => m.key === 'pulse')!.name).toBe('Coalesced Venom');
    // golpe fatal e gatilho seguem o apelido
    expect(p.deaths[0].killingBlowMechanic).toBe('Fantasmas se encostando');
    expect(p.trigger?.name).toBe('Fantasmas se encostando');
  });

  it('o apelido do usuário vence o do boss', () => {
    mv.__setMechanicViewState(base, [{ encounter_id: ENC, mechanics: { ghosts: { alias: 'Fantasmas' } }, custom: [] }]);
    expect(mv.viewPull(night()).mechanics.find((m) => m.key === 'ghosts')!.name).toBe('Fantasmas');
  });

  it('gravidade: a do usuário vale em todas as dificuldades; sem ajuste, a da regra na dificuldade', () => {
    expect(mv.viewPull(night(15)).mechanics.find((m) => m.key === 'waves')!.severity).toBe('minor');
    expect(mv.viewPull(night(16)).mechanics.find((m) => m.key === 'waves')!.severity).toBe('major');
    mv.__setMechanicViewState(base, [{ encounter_id: ENC, mechanics: { waves: { severity: 'none' } }, custom: [] }]);
    expect(mv.viewPull(night(16)).mechanics.find((m) => m.key === 'waves')!.severity).toBe('none');
  });

  it('Só dados sai do veredito, do placar e das causas, mas continua nas mecânicas', () => {
    mv.__setMechanicViewState(base, [{ encounter_id: ENC, mechanics: { pulse: { severity: 'none' } }, custom: [] }]);
    const p = mv.viewPull(night());
    expect(p.mechanics.some((m) => m.key === 'pulse')).toBe(true);
    expect(analyzePull(p).findings.some((f) => f.mechanicKey === 'pulse')).toBe(false);
    expect(analyzePull(night()).findings.some((f) => f.mechanicKey === 'pulse')).toBe(true);
    expect(summarizeNight([p]).causes.some((c) => c.key === 'pulse')).toBe(false);
    const before = scorePull(night()).get('A')?.score ?? 0;
    expect(scorePull(p).get('A')?.score ?? 0).toBeGreaterThan(before);
  });

  it('Escondida some do pull; o pull guardado não muda', () => {
    mv.__setMechanicViewState(base, [{ encounter_id: ENC, mechanics: { ghosts: { hidden: true } }, custom: [] }]);
    const raw = night();
    const p = mv.viewPull(raw);
    expect(p.mechanics.map((m) => m.key)).toEqual(['pulse', 'waves']);
    expect(raw.mechanics).toHaveLength(3);
    expect(mv.levelOf(ENC, 'ghosts', 16, 'wipe')).toBe('hidden');
  });

  it('a cópia de tela vai para o localStorage (link de visualização) só com nível, apelido e foco', () => {
    mv.__setMechanicViewState(base, [{ encounter_id: ENC, mechanics: { ghosts: { alias: 'F', tolerance: 2 } }, custom: [] }]);
    expect(JSON.parse(localStorage.getItem(KEYS.mechanicView)!)).toEqual({ [ENC]: { ghosts: { alias: 'F' } } });
  });

  it('pull sem ajuste e sem regra volta o mesmo objeto', () => {
    const p = pull(2, 0, 1000, { encounterId: 1, mechanics: [mech('x')] });
    expect(mv.viewPull(p)).toBe(p);
  });

  it('o nível chega às métricas do boss', () => {
    mv.__setMechanicViewState(base, [{ encounter_id: ENC, mechanics: { pulse: { severity: 'none' } }, custom: [] }]);
    const opt = metricOptions([mv.viewPull(night())]).find((o) => o.key === 'pulse');
    expect(opt?.severity).toBe('none');
  });

  it('os Pesos antigos do replay viram o ajuste comum uma vez; o ajuste já salvo vence; orbs ficam no replay', async () => {
    localStorage.setItem(KEYS.demoTuning + ENC, JSON.stringify({ encounter_id: ENC, mechanics: { pulse: { severity: 'major' } }, custom: [] }));
    localStorage.setItem(KEYS.replayPrefs, JSON.stringify({ showNames: false, mechanicWeights: { [ENC]: { ghosts: 'hidden', pulse: 'wipe', waves: 'minor', orbs: 'minor' } } }));
    await mv.loadMechanicViews(true);
    expect(JSON.parse(localStorage.getItem(KEYS.demoTuning + ENC)!).mechanics).toEqual({ pulse: { severity: 'major' }, ghosts: { hidden: true }, waves: { severity: 'minor' } });
    const prefs = JSON.parse(localStorage.getItem(KEYS.replayPrefs)!);
    expect(prefs).toEqual({ showNames: false, mechanicWeights: { [ENC]: { orbs: 'minor' } } });
    // segunda vez: nada a migrar
    await mv.loadMechanicViews(true);
    expect(JSON.parse(localStorage.getItem(KEYS.replayPrefs)!)).toEqual(prefs);
  });

  it('o nível chega às faixas do replay; a escondida não tem faixa', () => {
    mv.__setMechanicViewState(base, [{ encounter_id: ENC, mechanics: { pulse: { severity: 'none' }, ghosts: { hidden: true } }, custom: [] }]);
    const lanes = weighLanes(mechanicLanes(mv.viewPull(night())), {});
    expect(Object.fromEntries(lanes.map((l) => [l.key, l.weight]))).toEqual({ pulse: 'none', waves: 'major' });
  });

  it('migração: o que não deu para gravar fica na chave antiga', async () => {
    localStorage.setItem(KEYS.replayPrefs, JSON.stringify({ mechanicWeights: { [ENC]: { ghosts: 'hidden', orbs: 'minor' } } }));
    saveFails.on = true;
    try {
      await mv.loadMechanicViews(true);
    } finally {
      saveFails.on = false;
    }
    expect(JSON.parse(localStorage.getItem(KEYS.replayPrefs)!).mechanicWeights).toEqual({ [ENC]: { ghosts: 'hidden', orbs: 'minor' } });
  });

  it('withOriginal: "Apelido (Nome)" só quando há apelido', () => {
    expect(mv.withOriginal('Fantasmas', 'Malevolent Resonance')).toBe('Fantasmas (Malevolent Resonance)');
    expect(mv.withOriginal('Guillotine', 'Guillotine')).toBe('Guillotine');
  });
});
