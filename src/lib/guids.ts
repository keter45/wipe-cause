// Pulls baixados do Warcraft Logs não têm o número do reino no GUID do player: o núcleo usa
// `Player-0-<gameID>`, e o gameID é o final do GUID real (`Player-3209-0A6FE13C`). Numa noite que
// junta log do PC e WCL, ou na Evolução com noites das duas fontes, a mesma pessoa virava duas.
// Aqui o GUID sintético vira o real quando o mesmo player (mesmo final e mesmo nome) aparece no log.

import type { LegacyPairReplay, Positions, Pull, ReplayRef, SpellUse } from '../types';

const SYNTHETIC_PREFIX = 'Player-0-';
const SYNTHETIC_LEN = 17; // 'Player-0-' (9) + 8 hex
const SYNTHETIC = /^Player-0-([0-9A-F]{8})$/;

const isSyntheticCandidate = (g: string) => g.length === SYNTHETIC_LEN && g.startsWith(SYNTHETIC_PREFIX);

/** GUID sintético -> real, pelos players dos pulls (mesmo final do GUID e mesmo nome). */
export function realGuidMap(pulls: Pull[]): Map<string, string> {
  let synthetics: { guid: string; name: string; tail: string }[] | null = null;
  for (let i = 0; i < pulls.length; i++) {
    const players = pulls[i].players;
    for (let j = 0; j < players.length; j++) {
      const pl = players[j];
      const g = pl.guid;
      if (!isSyntheticCandidate(g)) continue;
      const m = SYNTHETIC.exec(g);
      if (m) {
        if (!synthetics) synthetics = [];
        synthetics.push({ guid: g, name: pl.name, tail: m[1] });
      }
    }
  }
  const out = new Map<string, string>();
  if (!synthetics) return out;

  const syntheticNames = new Set<string>();
  for (let i = 0; i < synthetics.length; i++) syntheticNames.add(synthetics[i].name);

  const real = new Map<string, string>();
  for (let i = 0; i < pulls.length; i++) {
    const players = pulls[i].players;
    for (let j = 0; j < players.length; j++) {
      const pl = players[j];
      if (!syntheticNames.has(pl.name)) continue;
      const g = pl.guid;
      if (isSyntheticCandidate(g) && SYNTHETIC.test(g)) continue;
      const dash = g.lastIndexOf('-');
      const tail = dash >= 0 ? g.slice(dash + 1) : g;
      if (tail) real.set(`${tail}|${pl.name}`, g);
    }
  }
  for (let i = 0; i < synthetics.length; i++) {
    const s = synthetics[i];
    const to = real.get(`${s.tail}|${s.name}`);
    if (to) out.set(s.guid, to);
  }
  return out;
}

function replaceUses(uses: SpellUse[] | undefined, map: Map<string, string>) {
  if (!uses) return;
  for (let i = 0; i < uses.length; i++) {
    const src = uses[i].source;
    if (src) {
      const to = map.get(src);
      if (to !== undefined) uses[i].source = to;
    }
  }
}

function replacePositions(pos: Positions | undefined, map: Map<string, string>) {
  if (!pos?.units) return;
  const units = pos.units;
  for (let i = 0; i < units.length; i++) {
    const to = map.get(units[i].guid);
    if (to !== undefined) units[i].guid = to;
  }
}

function replaceReplayRef(r: ReplayRef, map: Map<string, string>) {
  const focus = r.focus;
  if (focus) {
    for (let i = 0; i < focus.length; i++) {
      const to = map.get(focus[i]);
      if (to !== undefined) focus[i] = to;
    }
  }
  const stacks = r.stacks;
  if (stacks) {
    for (let i = 0; i < stacks.length; i++) {
      const to = map.get(stacks[i].guid);
      if (to !== undefined) stacks[i].guid = to;
    }
  }
  const marks = r.marks;
  if (marks) {
    for (let i = 0; i < marks.length; i++) {
      const to = map.get(marks[i].guid);
      if (to !== undefined) marks[i].guid = to;
    }
  }
}

function replacePairReplay(r: ReplayRef | LegacyPairReplay | undefined, map: Map<string, string>) {
  if (!r) return;
  if ('tracks' in r) {
    const tracks = r.tracks;
    if (tracks) {
      for (let i = 0; i < tracks.length; i++) {
        const to = map.get(tracks[i].guid);
        if (to !== undefined) tracks[i].guid = to;
      }
    }
    const enemies = r.enemies;
    if (enemies) {
      for (let i = 0; i < enemies.length; i++) {
        const to = map.get(enemies[i].guid);
        if (to !== undefined) enemies[i].guid = to;
      }
    }
    return;
  }
  replaceReplayRef(r, map);
}

/** Troca GUIDs sintéticos apenas nos campos de `Pull` que podem guardar GUID de player. */
function replacePullGuids(p: Pull, map: Map<string, string>) {
  if (p.ownerGuid) {
    const to = map.get(p.ownerGuid);
    if (to !== undefined) p.ownerGuid = to;
  }
  const players = p.players;
  if (players) {
    for (let i = 0; i < players.length; i++) {
      const pl = players[i];
      const to = map.get(pl.guid);
      if (to !== undefined) pl.guid = to;
      replaceUses(pl.defensivesUsed, map);
      replaceUses(pl.buffsReceived, map);
      const auras = pl.setup?.auras;
      if (auras) {
        for (let j = 0; j < auras.length; j++) {
          const src = auras[j].source;
          if (src) {
            const toSrc = map.get(src);
            if (toSrc !== undefined) auras[j].source = toSrc;
          }
        }
      }
      const bursts = pl.bursts;
      if (bursts) {
        for (let j = 0; j < bursts.length; j++) replaceUses(bursts[j].cooldowns, map);
      }
    }
  }
  const deaths = p.deaths;
  if (deaths) {
    for (let i = 0; i < deaths.length; i++) {
      const d = deaths[i];
      const to = map.get(d.guid);
      if (to !== undefined) d.guid = to;
      replaceUses(d.defensivesRecent, map);
      replacePositions(d.positions, map);
      if (d.replay) replaceReplayRef(d.replay, map);
    }
  }
  const mechanics = p.mechanics;
  if (mechanics) {
    for (let i = 0; i < mechanics.length; i++) {
      const m = mechanics[i];
      const mps = m.players;
      if (mps) {
        for (let j = 0; j < mps.length; j++) {
          const to = map.get(mps[j].guid);
          if (to !== undefined) mps[j].guid = to;
        }
      }
      const snaps = m.snapshots;
      if (snaps) {
        for (let j = 0; j < snaps.length; j++) replacePositions(snaps[j], map);
      }
      const casts = m.casts;
      if (casts) {
        for (let j = 0; j < casts.length; j++) {
          const by = casts[j].interruptedByGuid;
          if (by) {
            const to = map.get(by);
            if (to !== undefined) casts[j].interruptedByGuid = to;
          }
        }
      }
      const dispels = m.dispels;
      if (dispels) {
        for (let j = 0; j < dispels.length; j++) {
          const d = dispels[j];
          const toTarget = map.get(d.targetGuid);
          if (toTarget !== undefined) d.targetGuid = toTarget;
          if (d.dispelledByGuid) {
            const toBy = map.get(d.dispelledByGuid);
            if (toBy !== undefined) d.dispelledByGuid = toBy;
          }
        }
      }
      const origins = m.stackOrigins;
      if (origins) {
        for (let j = 0; j < origins.length; j++) {
          const to = map.get(origins[j].guid);
          if (to !== undefined) origins[j].guid = to;
        }
      }
      const pairings = m.pairings;
      if (pairings) {
        for (let j = 0; j < pairings.length; j++) {
          const pr = pairings[j];
          if (pr.culprit) {
            const to = map.get(pr.culprit);
            if (to !== undefined) pr.culprit = to;
          }
          const members = pr.members;
          if (members) {
            for (let k = 0; k < members.length; k++) {
              const mb = members[k];
              const to = map.get(mb.guid);
              if (to !== undefined) mb.guid = to;
              if (mb.better) {
                const toBetter = map.get(mb.better.guid);
                if (toBetter !== undefined) mb.better.guid = toBetter;
              }
            }
          }
          replacePairReplay(pr.replay, map);
        }
      }
      const replays = m.replays;
      if (replays) {
        for (let j = 0; j < replays.length; j++) replaceReplayRef(replays[j], map);
      }
      const gy = m.ghostYards?.players;
      if (gy) {
        for (let j = 0; j < gy.length; j++) {
          const to = map.get(gy[j].guid);
          if (to !== undefined) gy[j].guid = to;
        }
      }
    }
  }
  const trackUnits = p.tracks?.units;
  if (trackUnits) {
    for (let i = 0; i < trackUnits.length; i++) {
      const u = trackUnits[i];
      const to = map.get(u.guid);
      if (to !== undefined) u.guid = to;
      if (u.owner) {
        const toOwner = map.get(u.owner);
        if (toOwner !== undefined) u.owner = toOwner;
      }
    }
  }
  const casts = p.casts;
  if (casts) {
    for (let i = 0; i < casts.length; i++) {
      const c = casts[i];
      if (c.interruptedBy) {
        const to = map.get(c.interruptedBy);
        if (to !== undefined) c.interruptedBy = to;
      }
      if (c.target) {
        const to = map.get(c.target);
        if (to !== undefined) c.target = to;
      }
    }
  }
  const fightPlayers = p.fight?.players;
  if (fightPlayers) {
    for (let i = 0; i < fightPlayers.length; i++) {
      const to = map.get(fightPlayers[i]);
      if (to !== undefined) fightPlayers[i] = to;
    }
  }
  const carries = p.orbs?.carries;
  if (carries) {
    for (let i = 0; i < carries.length; i++) {
      const to = map.get(carries[i][0]);
      if (to !== undefined) carries[i][0] = to;
    }
  }
  const pickups = p.pickups?.items;
  if (pickups) {
    for (let i = 0; i < pickups.length; i++) {
      const to = map.get(pickups[i][1]);
      if (to !== undefined) pickups[i][1] = to;
    }
  }
  const waves = p.waves;
  if (waves) {
    for (let i = 0; i < waves.length; i++) {
      const to = map.get(waves[i].guid);
      if (to !== undefined) waves[i].guid = to;
    }
  }
  const soaks = p.soaks;
  if (soaks) {
    for (let i = 0; i < soaks.length; i++) {
      const c = soaks[i].caster;
      if (c) {
        const to = map.get(c);
        if (to !== undefined) soaks[i].caster = to;
      }
    }
  }
}

/** Une os GUIDs do WCL aos do log nos pulls (no lugar). Sem nada para unir, não mexe em nada. */
export function unifyPlayerGuids<T extends Pull[]>(pulls: T): T {
  const map = realGuidMap(pulls);
  if (map.size) {
    for (let i = 0; i < pulls.length; i++) replacePullGuids(pulls[i], map);
  }
  return pulls;
}
