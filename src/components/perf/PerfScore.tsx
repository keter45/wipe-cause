import type { BenchView } from "../../lib/bench";
import { mmss, num } from "../../lib/format";
import { outputPerSec, type Sample } from "../../lib/performance";
import { scoreTone } from "../../lib/score";
import { compareHealer } from "../../lib/healer";
import { useMemo } from "react";
import { useMessages } from "../../i18n";
import { Stat, StatGrid, type Tone } from "../ui/Stat";
import { perfPageMsg } from "./page.i18n";
import type { PerfTab } from "./PerfTabs";

const aliveOf = (s: Sample) =>
  Math.max(1, s.player.aliveMs ?? s.pull.analyzedMs);
const pct = (v: number) => `${Math.round(v * 100)}%`;

/** A fração do tempo vivo parado: a do próprio log, ou a dos tops do boss (1 − aproveitamento da checagem). */
export function idleShare(s: Sample): number | null {
  const r = s.player.rotation;
  return r ? r.downtimeMs / aliveOf(s) : null;
}

function topsIdle(s: Sample, bench: BenchView | null): number | null {
  const f = s.player.rotation?.findings.find(
    (x) => x.kind === "downtime" || x.id === "always_be_casting",
  );
  const v = f && bench?.checks[f.id];
  return v != null ? 1 - v : null;
}

/**
 * O placar: dano por segundo vivo, tempo parado, cooldowns em dia e a nota da rotação, cada um com a
 * barra e a marca da referência. Clicar num número abre a aba do detalhe dele.
 */
export function PerfScore({
  me,
  ref,
  refName,
  bench,
  healer,
  onOpen,
}: {
  me: Sample;
  ref: Sample | null;
  /** nome curto da referência (o top, alguém da raide) */
  refName: string;
  bench: BenchView | null;
  healer: boolean;
  onOpen: (tab: PerfTab) => void;
}) {
  const t = useMessages(perfPageMsg);
  const r = me.player.rotation;
  // healer: o HPS efetivo da luta (o mesmo que a comparação de cura usa), quando há refs de composição
  const heal = useMemo(
    () => (healer ? compareHealer(me.pull, me.player) : null),
    [healer, me],
  );
  // (o HPS efetivo não se compara com o por segundo vivo da referência: sem barra)
  const [mo, ro] = [
    heal ? heal.context.you.hps : outputPerSec(me),
    ref && !heal ? outputPerSec(ref) : 0,
  ];
  const diff = ro > 0 ? ((mo - ro) / ro) * 100 : null;
  const outTone: Tone =
    healer || diff == null
      ? "neutral"
      : diff <= -15
        ? "bad"
        : diff < -3
          ? "warn"
          : "good";

  // tempo parado: o da referência (log com leitura da rotação) ou o dos tops do boss
  const idle = idleShare(me);
  const refIdleLog = ref ? idleShare(ref) : null;
  const refIdle = refIdleLog ?? topsIdle(me, bench);
  const idleWho = refIdleLog != null ? refName : "tops";
  const idleGap = idle != null && refIdle != null ? idle - refIdle : null;
  const idleTone: Tone =
    idle == null
      ? "neutral"
      : idleGap == null
        ? idle > 0.1
          ? "warn"
          : "neutral"
        : idleGap > 0.08
          ? "bad"
          : idleGap > 0.03
            ? "warn"
            : "good";

  const cds = r?.cooldowns ?? [];
  const ok = cds.filter((c) => c.casts >= c.possible).length;
  const held = cds.length - ok;
  const cdTone: Tone =
    cds.length === 0
      ? "neutral"
      : held === 0
        ? "good"
        : held === 1
          ? "warn"
          : "bad";
  const rotTone: Tone = r
    ? ({ good: "good", mid: "warn", bad: "bad" } as const)[scoreTone(r.score)]
    : "neutral";

  return (
    <StatGrid>
      <Stat
        label={heal ? t.hpsEffective : t.perSecondAlive(healer)}
        value={num(mo)}
        delta={
          diff != null
            ? `${diff >= 0 ? "+" : ""}${diff.toFixed(0)}%`
            : undefined
        }
        tone={outTone}
        bar={
          ro > 0
            ? {
                value: mo,
                mark: ro,
                max: Math.max(mo, ro) * 1.15,
                label: t.barLabel(num(mo), refName, num(ro)),
              }
            : undefined
        }
        sub={ro > 0 ? t.vs(refName, num(ro)) : undefined}
        onClick={() => onOpen("lost")}
      />
      {/* sem leitura da rotação (spec em construção): só o dano, sem cartões vazios */}
      {r && (
        <Stat
          label={t.idle}
          value={r ? mmss(r.downtimeMs) : "—"}
          delta={idle != null ? pct(idle) : undefined}
          tone={idleTone}
          bar={
            idle != null
              ? {
                  value: idle,
                  mark: refIdle,
                  max: Math.max(0.25, idle, refIdle ?? 0) * 1.1,
                  label: t.barLabel(
                    pct(idle),
                    idleWho,
                    refIdle != null ? pct(refIdle) : "—",
                  ),
                }
              : undefined
          }
          sub={
            refIdle != null
              ? t.vs(idleWho, pct(refIdle))
              : r
                ? t.ofAlive
                : undefined
          }
          onClick={() => onOpen("lost")}
        />
      )}
      {cds.length > 0 && (
        <Stat
          label={t.cooldowns}
          value={cds.length ? `${ok}/${cds.length}` : "—"}
          delta={cds.length ? t.onTime : undefined}
          tone={cdTone}
          bar={
            cds.length
              ? {
                  value: ok,
                  mark: cds.length,
                  max: cds.length,
                  label: t.barLabel(
                    `${ok}/${cds.length}`,
                    t.onTime,
                    `${cds.length}`,
                  ),
                }
              : undefined
          }
          sub={cds.length ? (held ? t.stopped(held) : t.allOnTime) : undefined}
          onClick={() => onOpen("cds")}
        />
      )}
      {r && (
        <Stat
          label={t.rotation}
          value={r ? String(r.score) : "—"}
          delta={r ? "/100" : undefined}
          tone={rotTone}
          bar={
            r
              ? { value: r.score, mark: null, max: 100, label: `${r.score}/100` }
              : undefined
          }
          sub={r ? t.prioProcs : undefined}
          onClick={() => onOpen("guide")}
        />
      )}
    </StatGrid>
  );
}
