// A referência do Warcraft Logs, por boss, dificuldade e spec: a lista de tops, o escolhido e os fights já
// lidos. Fica fora da tela, até fechar o app, para a noite inteira ser comparada com o mesmo jogador sem
// buscar nem baixar de novo. O Desempenho e a página Você leem daqui.
// docs/designs/burst-comparison.md

import { useEffect, useState, useSyncExternalStore } from 'react';
import { isHealer, type Sample } from './performance';
import { beyondCut, compareCut, loadTop, type TopRanking, type TopSample } from './wclApi';

interface Choice {
  tops: TopRanking[] | null;
  picked: string | null;
}

const NONE: Choice = { tops: null, picked: null };
const choices = new Map<string, Choice>();
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

export const topKey = (t: Pick<TopRanking, 'code' | 'fightId'> & { name?: string }) => `top:${t.code}:${t.fightId}:${t.name ?? ''}`;

/** Healer é por pull: os logs dele dependem da composição de healers do pull. */
export const refKey = ({ pull, player }: Sample) => [pull.encounterId, pull.difficultyId, player.specId, ...(isHealer(player) ? [pull.startMs, player.guid] : [])].join(':');

function update(key: string, next: Partial<Choice>) {
  choices.set(key, { ...(choices.get(key) ?? NONE), ...next });
  listeners.forEach((f) => f());
}

export const setTops = (key: string, tops: TopRanking[]) => update(key, { tops });
export const pickTop = (key: string, picked: string) => update(key, { picked });
export const topsOf = (key: string) => choices.get(key)?.tops ?? null;

/** A lista de tops e o escolhido (o primeiro, se ninguém escolheu). */
export function useTopChoice(key: string): { tops: TopRanking[] | null; top: TopRanking | null } {
  const c = useSyncExternalStore(subscribe, () => choices.get(key) ?? NONE);
  return { tops: c.tops, top: c.tops?.find((t) => topKey(t) === c.picked) ?? c.tops?.[0] ?? null };
}

/** Amostras prontas (uma por top e corte). */
const KEEP_SAMPLES = 40;
const samples = new Map<string, Promise<TopSample>>();

const sampleKey = (top: TopRanking, me: Sample) => [topKey(top), compareCut(me), beyondCut(me) ?? '', ...(isHealer(me.player) ? [me.pull.startMs, me.player.guid] : [])].join('|');

/**
 * A última leitura bruta ainda não guardada de cada top de DPS/tank. A próxima espera por ela:
 * o log fica guardado quando a primeira termina, e duas juntas baixariam o mesmo log duas vezes.
 * Healers (sem log bruto compartilhado) e cortes de tops já baixados rodam em paralelo.
 */
const reading = new Map<string, Promise<TopSample>>();
/** Abaixo de KEEP_REFS (30) do desktop e da web, para não pular a fila de um log já despejado. */
const KEEP_DOWNLOADED = 25;
const downloaded = new Set<string>();

function markDownloaded(tk: string) {
  downloaded.delete(tk);
  downloaded.add(tk);
  if (downloaded.size > KEEP_DOWNLOADED) downloaded.delete(downloaded.values().next().value!);
}

export function loadSample(top: TopRanking, me: Sample, index: number): Promise<TopSample> {
  const key = sampleKey(top, me);
  const known = samples.get(key);
  if (known) {
    // LRU: move o item acessado para o fim, para não despejar referências quentes
    samples.delete(key);
    samples.set(key, known);
    return known;
  }
  const tk = topKey(top);
  const needsSerial = !isHealer(me.player) && !downloaded.has(tk);
  const load = () => loadTop(top, me, index);
  const before = needsSerial ? reading.get(tk) : undefined;
  const p = before ? before.then(load, load) : load();
  samples.set(key, p);
  if (needsSerial) {
    reading.set(tk, p);
    const done = () => void (reading.get(tk) === p && reading.delete(tk));
    p.then(
      () => {
        markDownloaded(tk);
        done();
      },
      done,
    );
  } else if (!isHealer(me.player)) {
    p.then(() => markDownloaded(tk), () => {});
  }
  // falhou: a próxima vez tenta de novo
  p.catch(() => samples.delete(key));
  if (samples.size > KEEP_SAMPLES) samples.delete(samples.keys().next().value!);
  return p;
}

/** O fight do top cortado no tempo vivo de `me`, assim que estiver lido. */
export function useTopSample(top: TopRanking | null, me: Sample | null, index = 0): { sample: TopSample | null; error: string | null } {
  const key = top && me ? sampleKey(top, me) : null;
  const [got, setGot] = useState<{ key: string; sample: TopSample | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!top || !me || !key) return;
    let alive = true;
    loadSample(top, me, index).then(
      (sample) => alive && setGot({ key, sample, error: null }),
      (e) => alive && setGot({ key, sample: null, error: String(e) }),
    );
    return () => {
      alive = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return got && got.key === key ? got : { sample: null, error: null };
}
