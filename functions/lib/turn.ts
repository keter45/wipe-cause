// De quem é a vez de enviar (docs/designs/raid-turn.md, entrega B): com vários apps no ao vivo da mesma
// raide, um manda ao Discord e um publica no site; os outros esperam e assumem se ele parar. Uma linha
// por serviço e raide na tabela `turns`; cada troca de mão soma 1 no `epoch`, e quem ficou com o número
// antigo não grava mais.

import { samePullStart, SAME_PULL_MS } from '../../src/lib/samePull';
import { RAID_GAP_MS, sameGroup } from './raid';
import type { Db, TurnRow, TurnKey } from './stores';

/** O responsável não deu sinal do pull que um reserva espera: o reserva assume. */
export const SILENT_MS = 90_000;
/** Começou o pull e não entregou: idem (cada pedido dele, até durante o envio, conta como sinal). */
export const STUCK_MS = 4 * 60_000;
/** Reserva que não aparece há mais que isso não conta como alguém que vai continuar. */
const SEEN_MS = 15 * 60_000;
/** Raides mais velhas que isso saem da tabela. */
const KEEP_MS = 2 * 86_400_000;
/** Quem assumiu no meio de um envio do outro confere nisto se ele terminou. */
const BUSY_ASK_MS = 5_000;
/** De quanto em quanto tempo o reserva pergunta de novo, no máximo. */
const ASK_MS = 45_000;

interface Reserve {
  u: number;
  d: string;
  n: string;
  at: number;
}

/** O envio que quem perdeu a vez já tinha começado. */
interface Busy {
  p: number;
  at: number;
  u: number;
  d: string;
}

export interface TurnAsk {
  action: 'take' | 'done' | 'fail' | 'claim' | 'leave' | 'recap' | 'look';
  /** `site` ou `discord:<hash do canal>` */
  job: string;
  /** o começo do pull (ms) */
  pull: number;
  device: string;
  /** hashes dos nomes do grupo */
  roster: string[];
  source: 'log' | 'wcl';
}

/** O que prova a vez no `begin` e no `commit` do site. */
export interface TurnProof extends TurnKey {
  epoch: number;
  device: string;
  pull: number;
}

/** Por que a vez trocou: ninguém tinha, o log do PC no lugar do WCL, silêncio, envio parado ou o clique. */
export type TookWhy = 'free' | 'log' | 'silent' | 'stuck' | 'claim';

export interface TurnAnswer {
  role: 'holder' | 'reserve';
  /** o pull pedido já saiu */
  sent: boolean;
  /** quem envia; null = ninguém ainda */
  by: string | null;
  /** o último pull entregue */
  at: number | null;
  /** desde quando a pessoa tem a vez */
  since: number;
  /** o responsável ainda nem começou o pull pedido */
  waiting: boolean;
  /** perguntar de novo daqui a isso (ms): o pull ainda não saiu, mas não é para mandar agora */
  retry: number | null;
  reserves: number;
  /** a vez acabou de trocar para quem pediu */
  took?: { from: string | null; why: TookWhy };
  turn: TurnKey & { epoch: number };
}

const JOB = /^(site|discord:[0-9a-f]{16})$/;
const DEVICE = /^[0-9a-f]{16}$/;
const NAME_HASH = /^[0-9a-f]{8}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ACTIONS = ['take', 'done', 'fail', 'claim', 'leave', 'recap', 'look'];
const isMs = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 1e12;

export const validAsk = (b: TurnAsk | null): b is TurnAsk =>
  !!b &&
  ACTIONS.includes(b.action) &&
  JOB.test(b.job) &&
  isMs(b.pull) &&
  DEVICE.test(b.device) &&
  (b.source === 'log' || b.source === 'wcl') &&
  Array.isArray(b.roster) &&
  b.roster.length > 0 &&
  b.roster.length <= 80 &&
  b.roster.every((x) => typeof x === 'string' && NAME_HASH.test(x));

export const validProof = (t: TurnProof | null | undefined): boolean =>
  t == null || (DAY.test(t.day) && Number.isSafeInteger(t.slot) && Number.isSafeInteger(t.epoch) && DEVICE.test(t.device) && isMs(t.pull));

/** A vez ainda é de quem está enviando para o site? */
export async function holdsSite(db: Db, guild: number, user: number, t: TurnProof): Promise<boolean> {
  const row = (await db.turns(guild, 'site')).find((r) => r.day === t.day && r.slot === t.slot);
  return !!row && row.epoch === t.epoch && row.user_id === user && row.device === t.device;
}

/** O dia da raide, igual em qualquer fuso. */
const dayOf = (ms: number) => new Date(ms - 12 * 3_600_000).toISOString().slice(0, 10);
/** `a` é o mesmo pull que `b`, ou um anterior. */
const upTo = (a: number, b: number | null) => b != null && a - b < SAME_PULL_MS;

const missedOf = (r: TurnRow) => JSON.parse(r.missed) as number[];
/** O pull já saiu: entregue, ou anterior ao último entregue sem ter sido pulado. */
const wasSent = (r: TurnRow, pull: number) => upTo(pull, r.done_pull) && !missedOf(r).some((x) => samePullStart(x, pull));
const addMissed = (r: TurnRow, pulls: number[]) => {
  const list = missedOf(r);
  for (const p of pulls) if (!list.some((x) => samePullStart(x, p))) list.push(p);
  return JSON.stringify(list.slice(-20));
};
const busyOf = (r: TurnRow, now: number) => {
  const b = r.busy ? (JSON.parse(r.busy) as Busy) : null;
  return b && now - b.at < STUCK_MS && !wasSent(r, b.p) ? b : null;
};

const reservesOf = (r: TurnRow) => JSON.parse(r.reserves) as Reserve[];
const recent = (list: Reserve[], now: number, user: number, device: string) => list.filter((x) => now - x.at < SEEN_MS && !(x.u === user && x.d === device));

/** A vez desta raide: o mesmo grupo, com pulls próximos (o dia sozinho separaria uma raide na virada). */
function findRow(rows: TurnRow[], b: TurnAsk) {
  return rows
    .filter((r) => sameGroup(JSON.parse(r.roster) as string[], b.roster) && Math.abs(b.pull - r.last_pull) < RAID_GAP_MS)
    .sort((x, y) => Math.abs(b.pull - x.last_pull) - Math.abs(b.pull - y.last_pull))[0];
}

/** Responde um pedido da vez. `null`: não há o que responder (o pedido não acha a raide). */
export async function turn(db: Db, guild: number, who: { u: number; n: string }, b: TurnAsk, now = Date.now()): Promise<TurnAnswer | { others: boolean } | { ok: true } | null> {
  /** no site a noite vai inteira a cada envio; no Discord cada pull é uma mensagem, e um pulado se perde */
  const each = b.job !== 'site';
  const mineIn = (r: TurnRow) => r.user_id === who.u && r.device === b.device;
  const answer = (r: TurnRow, x: Partial<TurnAnswer> = {}): TurnAnswer => ({
    role: mineIn(r) ? 'holder' : 'reserve',
    sent: wasSent(r, b.pull),
    by: r.device ? r.name : null,
    at: r.done_at,
    since: r.taken_at,
    waiting: false,
    retry: null,
    reserves: recent(reservesOf(r), now, r.user_id, r.device).length,
    turn: { day: r.day, slot: r.slot, epoch: r.epoch },
    ...x,
  });
  const holding = { user_id: who.u, device: b.device, name: who.n, source: b.source, taken_at: now, waiting_pull: null, waiting_since: null };

  // cada volta relê: perder uma troca para outro app muda a resposta
  for (let i = 0; i < 6; i++) {
    const rows = await db.turns(guild, b.job);
    const row = findRow(rows, b);

    if (!row) {
      if (b.action === 'look') return null;
      if (b.action === 'done' || b.action === 'fail') return { ok: true };
      if (b.action === 'leave') return { others: false };
      await db.cleanTurns(guild, dayOf(now - KEEP_MS));
      const day = dayOf(b.pull);
      const used = new Set(rows.filter((r) => r.day === day).map((r) => r.slot));
      let slot = 0;
      while (used.has(slot)) slot++;
      const fresh: TurnRow = {
        guild_id: guild,
        job: b.job,
        day,
        slot,
        roster: JSON.stringify(b.roster),
        epoch: 1,
        ...holding,
        last_pull: b.pull,
        started_pull: b.action === 'take' ? b.pull : null,
        started_at: b.action === 'take' ? now : null,
        done_pull: null,
        done_at: null,
        missed: '[]',
        busy: null,
        recap_pull: b.action === 'recap' ? b.pull : null,
        reserves: '[]',
      };
      // dois primeiros juntos: a chave deixa passar um, e o outro relê e vira reserva
      if (await db.addTurn(fresh)) return answer(fresh, { took: { from: null, why: 'free' } });
      continue;
    }

    const mine = mineIn(row);
    const last_pull = Math.max(row.last_pull, b.pull);

    if (b.action === 'look') return answer(row);

    if (b.action === 'done') {
      // sem conferir o `epoch`: a mensagem já saiu, seja de quem for a vez agora
      await db.doneTurn(row, b.pull, now, SAME_PULL_MS);
      return { ok: true };
    }

    if (b.action === 'fail') {
      // quem falhou não tenta de novo: o pull fica para o primeiro reserva que o pedir
      if (wasSent(row, b.pull) || (await db.updateTurn(row, { missed: addMissed(row, [b.pull]) }, true))) return { ok: true };
      continue;
    }

    if (b.action === 'recap') {
      const ok = await db.recapTurn(row, b.pull, SAME_PULL_MS);
      return answer(row, { role: ok ? 'holder' : 'reserve', sent: !ok });
    }

    if (b.action === 'leave') {
      const left = recent(reservesOf(row), now, who.u, b.device);
      if (!mine) {
        await db.updateTurn(row, { reserves: JSON.stringify(left) });
        const alive = Math.max(row.taken_at, row.started_at ?? 0, row.done_at ?? 0);
        return { others: left.length > 0 || (!!row.device && now - alive < SEEN_MS) };
      }
      const free = { epoch: row.epoch + 1, user_id: 0, device: '', name: '', started_pull: null, started_at: null, waiting_pull: null, waiting_since: null, reserves: JSON.stringify(left) };
      if (!(await db.updateTurn(row, free))) continue;
      return { others: left.length > 0 };
    }

    /** Passa a vez para quem pediu, se ninguém passou antes. */
    const hand = async (why: TookWhy): Promise<TurnAnswer | null> => {
      const start = b.action === 'take' ? { started_pull: b.pull, started_at: now } : { started_pull: null, started_at: null };
      // o outro pode estar no meio de um envio: o pull dele espera a entrega, para não sair dobrado
      const cut = row.started_pull;
      const sending = each && row.device && cut != null && !wasSent(row, cut) && !missedOf(row).some((x) => samePullStart(x, cut)) && now - (row.started_at ?? 0) < STUCK_MS;
      const busy: Busy | null = sending ? { p: cut, at: row.started_at!, u: row.user_id, d: row.device } : busyOf(row, now);
      const patch = {
        ...holding,
        ...start,
        epoch: row.epoch + 1,
        last_pull,
        busy: busy && !(busy.u === who.u && busy.d === b.device) ? JSON.stringify(busy) : null,
        reserves: JSON.stringify(recent(reservesOf(row), now, who.u, b.device)),
      };
      return (await db.updateTurn(row, patch, true)) ? answer({ ...row, ...patch }, { took: { from: row.device ? row.name : null, why } }) : null;
    };

    if (b.action === 'claim') {
      if (mine) return answer(row);
      const r = await hand('claim');
      if (r) return r;
      continue;
    }

    // take
    const sent = wasSent(row, b.pull);
    const busy = busyOf(row, now);
    if (mine) {
      if (sent) return answer(row);
      // passou para um pull novo sem entregar um que começou, ou que um reserva espera: esse fica para o reserva
      const skipped = each ? [row.started_pull, row.waiting_pull].filter((p): p is number => p != null && !upTo(p, row.done_pull) && b.pull - p >= SAME_PULL_MS && !(busy && samePullStart(busy.p, p))) : [];
      const patch = { started_pull: Math.max(row.started_pull ?? 0, b.pull), started_at: now, last_pull, missed: addMissed(row, skipped) };
      const held = busy && samePullStart(busy.p, b.pull);
      if (await db.updateTurn(row, patch, true)) return answer({ ...row, ...patch }, held ? { retry: BUSY_ASK_MS } : {});
      continue;
    }

    const started = upTo(b.pull, row.started_pull);
    // a espera vale enquanto o responsável não dá sinal; com sinal, conta de novo
    const alive = Math.max(row.started_at ?? 0, row.done_at ?? 0, row.taken_at);
    const since = row.waiting_since != null && row.waiting_since >= alive ? row.waiting_since : now;
    if (!sent) {
      const why: TookWhy | null = !row.device
        ? 'free'
        : missedOf(row).some((x) => samePullStart(x, b.pull))
          ? 'stuck'
          : started
          ? now - (row.started_at ?? 0) >= STUCK_MS
            ? 'stuck'
            : null
          : row.source === 'wcl' && b.source === 'log'
            ? 'log'
            : now - since >= SILENT_MS
              ? 'silent'
              : null;
      if (why) {
        const r = await hand(why);
        if (r) return r;
        continue;
      }
    }

    // reserva: anota que está aqui e o que espera (só quando muda, para gastar poucas gravações)
    const waits = !sent && !started;
    const list = reservesOf(row);
    const me = list.find((x) => x.u === who.u && x.d === b.device);
    const patch: Partial<TurnRow> = {};
    // perdeu a vez antes de mandar: quem assumiu pode seguir com este pull
    if (busy && busy.u === who.u && busy.d === b.device && samePullStart(busy.p, b.pull)) patch.busy = null;
    if (!me || now - me.at > SEEN_MS / 3) patch.reserves = JSON.stringify([...recent(list, now, who.u, b.device), { u: who.u, d: b.device, n: who.n, at: now }].slice(-40));
    if (waits && row.waiting_since !== since) Object.assign(patch, { waiting_pull: b.pull, waiting_since: since });
    if (last_pull !== row.last_pull) patch.last_pull = last_pull;
    if (Object.keys(patch).length && !(await db.updateTurn(row, patch))) continue;
    const left = started ? (row.started_at ?? 0) + STUCK_MS - now : since + SILENT_MS - now;
    return answer({ ...row, ...patch }, { waiting: waits, retry: sent ? null : Math.max(1_000, Math.min(ASK_MS, left)) });
  }
  throw new Error('turn: too many races');
}
