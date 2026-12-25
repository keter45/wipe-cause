// Confere os cooldowns marcados com `burst: true` em rotations/: o dano do player sobe mesmo depois deles?
//
//   node scripts/rotation/burst-check.mjs <pasta do wcl-fetch>[#<fight>] ...
//
// Lê fights completos do Warcraft Logs (scripts/wcl-fetch.mjs: report.json e fight-<id>.json; os tops de
// samples/rotation/ não servem, porque não trazem o dano do próprio player). Por spec, para cada
// habilidade usada a cada 40 s ou mais, mede o dano por segundo nos 15 s seguintes ÷ a média do pull.
//
//   OK       o que está marcado sobe LIFT vezes ou mais, e nada que sobe MISSED_LIFT ficou de fora
//   REVISAR  cooldown marcado que não sobe, ou cooldown da rotação que sobe sozinho e não está marcado
//            (só contam os usos fora das janelas marcadas: Vanish junto do Deathmark não é outro burst)
//   SEM DADO a spec não apareceu nos fights
//
// Subir junto não prova que a habilidade é o burst (uma poção sai junto): a decisão é de quem escreve a spec.
import fs from 'node:fs';
import path from 'node:path';

/** o marcado sobe pelo menos isto; o que ficou de fora só é cobrado se subir bem mais */
const LIFT = 1.2;
const MISSED_LIFT = 1.5;
const MISSED_USES = 10;
const WINDOW_S = 15;
const MIN_GAP_S = 40;
const MIN_USES = 3;
/** janela já aberta por um cooldown marcado, e quanto antes dele o botão ainda faz parte dela */
const OPEN_S = 20;
const LEAD_S = 6;

const ROOT = path.join(import.meta.dirname, '..', '..');
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

/** O que interessa de cada YAML: id da spec e, por habilidade, ids, recarga e a marca. */
export function readSpec(text) {
  const spec = Number(/^spec:\s*(\d+)/m.exec(text)?.[1]);
  const role = /^role:\s*(\w+)/m.exec(text)?.[1] ?? 'dps';
  const block = /^abilities:\r?\n((?:[ \t]+.*\r?\n|\r?\n)+)/m.exec(text)?.[1] ?? '';
  const abilities = [...block.matchAll(/^\s+(\w+):\s*\{(.*?)\}\s*(?:#.*)?$/gm)].map(([, key, body]) => ({
    key,
    name: /\bname:\s*(?:"([^"]*)"|([^,}]*))/.exec(body)?.slice(1).find(Boolean)?.trim() ?? key,
    ids: [Number(/\bid:\s*(\d+)/.exec(body)?.[1]), ...(/alt_ids:\s*\[([^\]]*)\]/.exec(body)?.[1].split(',').map(Number) ?? [])],
    cooldownMs: Number(/cooldown_ms:\s*(\d+)/.exec(body)?.[1] ?? 0),
    burst: /\bburst:\s*true/.test(body),
  }));
  // `burst_buffs`: abrem a janela pelo buff, não pelo cast
  const buffs = /^burst_buffs:\r?\n((?:[ \t]+-.*\r?\n)+)/m.exec(text)?.[1] ?? '';
  for (const [, id, name] of buffs.matchAll(/id:\s*(\d+),\s*name:\s*"?([^"}]*?)"?\s*\}/g)) abilities.push({ key: name, name, ids: [Number(id)], cooldownMs: 0, burst: true, buff: true });
  return { spec, role, abilities };
}

/** Por spec e habilidade: soma da subida e usos, num fight. */
function measure(dir, fightId, specs, out) {
  const raw = read(path.join(dir, 'report.json'));
  const report = raw.reportData?.report ?? raw;
  const fight = report.fights.find((f) => f.id === fightId);
  const loaded = read(path.join(dir, `fight-${fightId}.json`));
  const events = Array.isArray(loaded) ? loaded : (loaded.events ?? loaded.data);
  const actors = new Map(report.masterData.actors.map((a) => [a.id, a]));
  const players = new Map();
  const of = (id) => players.get(id) ?? players.set(id, { spec: null, perSec: [], total: 0, casts: new Map() }).get(id);
  for (const e of events) {
    if (e.type === 'combatantinfo') of(e.sourceID).spec = e.specID;
    const s = actors.get(e.sourceID);
    const owner = s?.type === 'Player' ? s : actors.get(s?.petOwner);
    if (owner?.type !== 'Player') continue;
    const t = (e.timestamp - fight.startTime) / 1000;
    if (e.type === 'cast' && s === owner) {
      const c = of(owner.id).casts;
      (c.get(e.abilityGameID) ?? c.set(e.abilityGameID, []).get(e.abilityGameID)).push(t);
    } else if (e.type === 'applybuff' && e.targetID === e.sourceID && specs.get(of(owner.id).spec)?.abilities.some((x) => x.buff && x.ids.includes(e.abilityGameID))) {
      const c = of(owner.id).casts;
      (c.get(e.abilityGameID) ?? c.set(e.abilityGameID, []).get(e.abilityGameID)).push(t);
    } else if (e.type === 'damage' && e.amount > 0 && !e.targetIsFriendly && actors.get(e.targetID)?.type !== 'Player') {
      const p = of(owner.id);
      p.perSec[Math.floor(t)] = (p.perSec[Math.floor(t)] ?? 0) + e.amount;
      p.total += e.amount;
    }
  }
  const secs = (fight.endTime - fight.startTime) / 1000;
  const names = new Map(report.masterData.abilities.map((a) => [a.gameID, a.name]));
  for (const p of players.values()) {
    if (!p.spec || !(p.total > 0)) continue;
    // a média é a dos segundos com dano: quem morreu cedo não fica com a subida inflada
    const mean = p.total / Math.max(1, p.perSec.filter(Boolean).length);
    const burstIds = (specs.get(p.spec)?.abilities ?? []).filter((x) => x.burst).flatMap((x) => x.ids);
    const opened = burstIds.flatMap((id) => p.casts.get(id) ?? []);
    for (const [id, times] of p.casts) {
      if (!burstIds.includes(id) && times.some((t, i) => i > 0 && t - times[i - 1] < MIN_GAP_S)) continue;
      for (const t of times) {
        if (t + WINDOW_S > secs) continue;
        if (!burstIds.includes(id) && opened.some((o) => t >= o - LEAD_S && t < o + OPEN_S)) continue;
        let sum = 0;
        for (let i = Math.floor(t); i < t + WINDOW_S; i++) sum += p.perSec[i] ?? 0;
        const key = `${p.spec}:${id}`;
        const o = out.get(key) ?? out.set(key, { spec: p.spec, id, name: names.get(id), lift: 0, uses: 0 }).get(key);
        o.lift += sum / WINDOW_S / mean;
        o.uses++;
      }
    }
  }
}

function main(args) {
  if (!args.length) {
    console.error('uso: node scripts/rotation/burst-check.mjs <pasta do wcl-fetch>[#<fight>] ...');
    process.exit(2);
  }
  const specs = fs
    .readdirSync(path.join(ROOT, 'rotations'))
    .filter((n) => n.endsWith('.yaml'))
    .map((n) => ({ file: n.replace('.yaml', ''), ...readSpec(fs.readFileSync(path.join(ROOT, 'rotations', n), 'utf8')) }))
    .filter((s) => s.role !== 'healer');
  const bySpec = new Map(specs.map((s) => [s.spec, s]));
  const lifts = new Map();
  for (const a of args) {
    const [dir, only] = a.split('#');
    const ids = only ? [Number(only)] : fs.readdirSync(dir).flatMap((n) => /^fight-(\d+)\.json$/.exec(n)?.[1] ?? []).map(Number);
    for (const id of ids) measure(dir, id, bySpec, lifts);
  }
  let review = 0;
  for (const spec of specs) {
    const rows = [...lifts.values()]
      .filter((o) => o.spec === spec.spec && o.uses >= MIN_USES)
      .map((o) => ({ ...o, lift: o.lift / o.uses, ability: spec.abilities.find((x) => x.ids.includes(o.id)) }));
    const marked = spec.abilities.filter((x) => x.burst);
    const seen = marked.map((x) => ({ x, row: rows.filter((r) => r.ability === x).sort((a, b) => b.uses - a.uses)[0] }));
    const flat = seen.some(({ row }) => row && row.lift < LIFT);
    const left = rows.filter((r) => r.lift >= MISSED_LIFT && r.uses >= MISSED_USES && r.ability && !r.ability.burst && r.ability.cooldownMs >= MIN_GAP_S * 1000);
    const status = !marked.length || flat || left.length ? 'REVISAR' : seen.some(({ row }) => row) ? 'OK' : 'SEM DADO';
    if (status === 'REVISAR') review++;
    const show = (r) => `${r.ability?.name ?? r.name} ${r.lift.toFixed(1)}× (${r.uses})`;
    console.log(`${status.padEnd(8)} ${spec.file}: ${seen.map(({ x, row }) => (row ? show(row) : `${x.name} sem uso`)).join(', ') || 'nada marcado'}`);
    if (left.length) console.log(`         sobe e não está marcado: ${left.map(show).join(', ')}`);
  }
  if (review) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) main(process.argv.slice(2));
