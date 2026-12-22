// Discord no modo ao vivo, tudo como imagem: os mesmos posts do "Compartilhar" (lib/sharePosts):
//   wipe -> o cartão do pull (motivo do wipe) e o clipe com o resumo da try, kill -> o resumo do boss, fim da raid -> o
//   resumo da noite e os cartões marcados de cada boss sem kill (o boss com kill já foi no kill). O fim da raid é quando o ao vivo é desligado ou 30 min sem pull novo.

import { useCallback, useEffect, useRef } from 'react';
import type { LogReport, Pull } from '../types';
import { discordGetConfig } from './api';
import { raidOnly } from './content';
import { bossKey } from './night';
import { playerClasses } from './players';
import { leaveDiscord, mayRecap, newestPull, RECAP_WAIT_MS, turnState } from './raidTurn';
import { bossPosts, nightPosts, pullPosts, sendPosts } from './sharePosts';

/** Sem pull novo por isso, a raid acabou: vai o resumo da noite. */
const NIGHT_IDLE_MS = 30 * 60_000;

/** Um pull que acabou: wipe = o motivo do wipe (com o clipe); kill = o resumo do boss (todos os pulls até o kill). */
export async function postPullImage(p: Pull, all: Pull[], confirm?: () => Promise<boolean>) {
  const key = bossKey(p);
  await sendPosts(p.success ? bossPosts(key, all.filter((x) => bossKey(x) === key)) : pullPosts(p), playerClasses(all), confirm);
}

export async function postNightImage(all: Pull[]) {
  // os cartões marcados da noite e, de cada boss sem kill, os do boss (docs/designs/page-share.md)
  await sendPosts(nightPosts(all, 'summary', { withBosses: true }), playerClasses(all));
}

/**
 * Resumo da noite no fim da raid: `track(report)` a cada análise ao vivo com pull novo; ele sai
 * quando o ao vivo é desligado ou depois de 30 min sem pull novo (uma vez por noite). Com mais gente
 * no ao vivo, sai de um app só: quem desliga antes passa a vez, e o último manda (raidTurn.ts).
 */
export function useNightRecap(liveActive: boolean) {
  const night = useRef<{ report: LogReport; lastNewAt: number; sent: boolean; mine?: boolean } | null>(null);

  const flush = useCallback(async () => {
    const n = night.current;
    if (!n || n.sent || !raidOnly(n.report.pulls).length) return;
    n.sent = true;
    const cfg = await discordGetConfig().catch(() => null);
    if (!cfg?.webhook || cfg.auto === false || cfg.onNight === false) return;
    // `mine`: o servidor já deu o resumo a este app, e o envio falhou antes
    const pull = await newestPull(n.report);
    if (!n.mine && pull && !(await mayRecap(pull))) return;
    n.mine = true;
    await postNightImage(n.report.pulls).catch(() => {
      n.sent = false; // tenta de novo na próxima
    });
  }, []);

  // desligou o ao vivo: a noite acabou
  const wasActive = useRef(liveActive);
  useEffect(() => {
    const ended = wasActive.current && !liveActive;
    wasActive.current = liveActive;
    if (!ended) return;
    void (async () => {
      const n = night.current;
      const others = await leaveDiscord(n && (await newestPull(n.report)));
      // ficou alguém no ao vivo: o resumo sai de lá, com a noite inteira
      if (!others) await flush();
    })();
  }, [liveActive, flush]);

  // 30 min sem pull novo
  useEffect(() => {
    if (!liveActive) return;
    const timer = window.setInterval(() => {
      const n = night.current;
      if (n && !n.sent && Date.now() - n.lastNewAt > NIGHT_IDLE_MS + (turnState().discord.role === 'reserve' ? RECAP_WAIT_MS : 0)) void flush();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [liveActive, flush]);

  // pull novo depois de um resumo (a raid voltou da pausa): outro resumo no fim
  return useCallback((report: LogReport) => {
    night.current = { report, lastNewAt: Date.now(), sent: false };
  }, []);
}
