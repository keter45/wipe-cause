import { useEffect, useRef, useState } from 'react';
import { Settings2, Trophy } from 'lucide-react';
import type { Pull } from '../types';
import { hasBackend } from '../lib/api';
import { shortName } from '../lib/format';
import { fetchRankings, healerCompCandidates, ownFight, pickTops, TOPS_SHOWN, withoutExternalPI, profileUrls, wclCompareUrl, wclRangeUrl, wowAnalyzerUrl, type WclFightRef, type WclView } from '../lib/wclApi';
import { useSetup } from '../lib/setup';
import { pullHealers } from '../lib/healer';
import type { Sample } from '../lib/performance';
import { refKey, setTops, topsOf } from '../lib/refStore';
import { messagesOf, useMessages } from '../i18n';
import { wclTopsMsg } from './WclTops.i18n';

/**
 * Busca dos tops da spec, automática quando o client da API já está salvo (os rankings ficam em
 * cache por dia) e só se a noite ainda não tem a lista (`refStore`). `enabled`: false = não busca. `state`: só no app, ainda lendo as configurações, sem client (leva às
 * Configurações) ou pronto. A tela mostra "buscando", a mensagem e os botões onde couber.
 */
export function useWclTops(me: Sample, enabled = true) {
  const { status, openSettings } = useSetup();
  const t = messagesOf(wclTopsMsg);
  const configured = !!status?.wcl?.configured;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  /** resultado da busca de healer (quantos logs passaram no filtro de composição) */
  const [info, setInfo] = useState<string | null>(null);
  const key = refKey(me);
  /** a última lista buscada por esta tela: erro não busca de novo sozinho */
  const asked = useRef<string | null>(null);
  // healer: kills de outras guildas com composição de healers parecida (nunca os tops nem a nossa raid)
  const healer = me.player.role === 'healer';

  async function search() {
    setBusy(true);
    setMsg(null);
    setInfo(null);
    try {
      if (healer) {
        const ours = pullHealers(me.pull);
        const { list, checked } = await healerCompCandidates(me.pull, me.player.specId!, ours);
        setInfo(list.length ? t.compFound(list.length, checked, ours.join(', ')) : t.compNone(checked));
        setTops(key, list);
        return;
      }
      const all = await fetchRankings(me.pull, me.player.specId!, false);
      // o dobro de candidatos: os que receberam Power Infusion de outra pessoa saem
      const tops = await withoutExternalPI(pickTops(all, me.player.setup?.itemLevel ?? null, me.pull.success ? me.pull.durationMs : null, TOPS_SHOWN * 2), TOPS_SHOWN);
      if (tops.length === 0) setMsg(t.noParses);
      setTops(key, tops);
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (enabled && hasBackend && configured && me.player.specId != null && asked.current !== key) {
      asked.current = key;
      if (!topsOf(key)) void search();
    }
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const state: 'appOnly' | 'loading' | 'unconfigured' | 'ready' = !hasBackend ? 'appOnly' : !status ? 'loading' : !configured ? 'unconfigured' : 'ready';
  return { state, busy, msg, info, healer, search, openSettings: () => openSettings('wcl') };
}

/** Sem client da API: o convite para ligar o Warcraft Logs nas Configurações. */
export function WclTopsCta({ onOpen }: { onOpen: () => void }) {
  const t = useMessages(wclTopsMsg);
  return (
    <div className="panel setup-cta">
      <Trophy size={20} strokeWidth={1.5} className="muted" aria-hidden />
      <div>
        <h3>{t.ctaTitle}</h3>
        <p className="muted small">{t.ctaText}</p>
      </div>
      <button className="btn primary" onClick={onOpen}>
        <Settings2 size={14} strokeWidth={1.5} aria-hidden /> {t.connect}
      </button>
    </div>
  );
}

/** "Buscar de novo" e "trocar client" (o rodapé da lista de referências). */
export function WclTopsActions({ tops }: { tops: ReturnType<typeof useWclTops> }) {
  const t = useMessages(wclTopsMsg);
  return (
    <>
      <button className="link small" onClick={() => void tops.search()} disabled={tops.busy}>
        {tops.busy ? (tops.healer ? t.compSearching : t.searching) : t.searchAgain}
      </button>
      <button className="link small" onClick={tops.openSettings}>
        {t.changeClient}
      </button>
    </>
  );
}

/**
 * Um player de um pull da noite no report do WCL (se o link da noite estiver cadastrado e o client
 * configurado): para os links do fight dele. Sem `wclCode` (ou sem achar o player), null.
 */
export function useWclFight(pull: Pull, playerName: string, wclCode?: string): WclFightRef | null {
  const [found, setFound] = useState<WclFightRef | null>(null);
  const configured = !!useSetup().status?.wcl?.configured;
  const name = shortName(playerName);
  useEffect(() => {
    setFound(null);
    if (!hasBackend || !wclCode || !name) return;
    let alive = true;
    Promise.resolve(configured ? ownFight(wclCode, pull) : null)
      .then((f) => {
        const actor = f?.actors.find((a) => a.name === name);
        if (alive && f && actor) setFound({ code: wclCode, fightId: f.fightId, actorId: actor.id, fightStart: f.fightStart, name });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [wclCode, pull, name, configured]);
  return found;
}

export interface PerfLink {
  /** de quem é o link; 'both' = a comparação dos dois no Warcraft Logs */
  who: 'you' | 'ref' | 'both' | 'profile';
  label: string;
  url: string;
}

/**
 * Links do fight: o seu (se o report da noite estiver no WCL), o da referência (top ou alguém da raid)
 * e, com os dois, a comparação lado a lado no próprio Warcraft Logs.
 */
export function perfLinks(
  you: WclFightRef | null,
  ref: WclFightRef | null,
  type: WclView = 'damage-done',
  /** top do Warcraft Logs: o perfil dele no Raider.IO e no Warcraft Logs */
  profile?: { name: string; server: string; region: string } | null,
): PerfLink[] {
  const out: PerfLink[] = [];
  if (you) {
    out.push({ who: 'you', label: 'Warcraft Logs', url: wclRangeUrl(you, type) });
    out.push({ who: 'you', label: 'WoWAnalyzer', url: wowAnalyzerUrl(you) });
  }
  if (ref) {
    out.push({ who: 'ref', label: `Warcraft Logs (${ref.name})`, url: wclRangeUrl(ref, type) });
    out.push({ who: 'ref', label: `WoWAnalyzer (${ref.name})`, url: wowAnalyzerUrl(ref) });
  }
  if (you && ref) out.push({ who: 'both', label: 'Warcraft Logs', url: wclCompareUrl(you, ref, type) });
  if (profile) {
    const t = messagesOf(wclTopsMsg);
    for (const p of profileUrls(profile)) out.push({ who: 'profile', label: t.site[p.site](profile.name), url: p.url });
  }
  return out;
}
