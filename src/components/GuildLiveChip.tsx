import { useEffect, useRef, useState } from 'react';
import { Clock, Cloud, CloudOff, LoaderCircle, MessageSquare, Users } from 'lucide-react';
import { useMessages } from '../i18n';
import { guildMsg } from '../lib/guild.i18n';
import { retryLive, type GuildLiveState } from '../lib/guildLive';
import { claimTurn, lookTurns, useTurns, type Lane } from '../lib/raidTurn';
import { useSetup } from '../lib/setup';
import type { LogReport } from '../types';
import { Popover } from './Popover';

const ICON = { size: 16, strokeWidth: 1.5, 'aria-hidden': true } as const;

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

/**
 * Na noite do ao vivo, no lugar do botão de publicar: quem está mandando a noite para o site (este app
 * ou outro, docs/designs/raid-turn.md) e, num clique, o painel com quem envia em cada serviço.
 */
export function GuildLiveChip({ report, live }: { report: LogReport; live: GuildLiveState | null }) {
  const t = useMessages(guildMsg);
  const { site } = useTurns();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);

  // abre com o foco no primeiro botão (ou no próprio painel) e devolve ao indicador ao fechar
  useEffect(() => {
    if (open) (panel.current?.querySelector('button') ?? panel.current)?.focus();
    else if (wasOpen.current) trigger.current?.focus();
    wasOpen.current = open;
    if (open) void lookTurns();
  }, [open]);

  const failed = live?.state === 'error';
  const other = site.role === 'reserve' && site.by ? site.by : null;
  const waiting = !!other && site.waiting;
  // o que o leitor de tela anuncia: troca de pessoa e falha, não cada hora nova
  const who = failed ? t.liveFailed : other ? t.turnOther(other) : site.role === 'holder' ? t.turnMine : '';

  const chip = failed ? (
    <button className="btn ghost guild-live bad" title={live.error} aria-label={`${t.liveFailed} · ${t.liveRetry}`} onClick={() => void retryLive(report)}>
      <CloudOff {...ICON} />
      <span className="topbar-label">
        {t.liveFailed} · {t.liveRetry}
      </span>
    </button>
  ) : (
    <Popover
      open={open}
      onClose={() => setOpen(false)}
      label={t.turnTitle}
      trigger={
        <button
          ref={trigger}
          className={`btn ghost guild-live ${waiting ? 'waiting' : other ? 'other' : ''} ${open ? 'pressed' : ''}`}
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label={live?.state === 'sending' ? t.liveSending : waiting ? t.turnWaiting(other) : who || t.settingsTitle}
          title={waiting ? t.turnWaitingTitle(other) : other ? t.turnOtherTitle(other) : t.liveTitle}
        >
          {live?.state === 'sending' ? <LoaderCircle {...ICON} className="spin" /> : waiting ? <Clock {...ICON} /> : other ? <Users {...ICON} /> : <Cloud {...ICON} />}
          <span className="topbar-label turn-label">
            {live?.state === 'sending' ? (
              t.liveSending
            ) : waiting ? (
              t.turnWaiting(other)
            ) : other ? (
              <>
                {t.turnOther(other)}
                {site.at != null && <span className="tabular"> · {timeOf(site.at)}</span>}
              </>
            ) : live?.state === 'sent' ? (
              t.liveOn(timeOf(live.at))
            ) : (
              t.settingsTitle
            )}
          </span>
        </button>
      }
    >
      <div ref={panel} tabIndex={-1} className="turn-panel">
        <TurnRows onClaimed={() => panel.current?.focus()} />
      </div>
    </Popover>
  );

  return (
    <>
      {chip}
      <span className="sr-only" role="status">
        {who}
      </span>
    </>
  );
}

/** "Quem envia nesta raide": uma linha por serviço, com Assumir na de outra pessoa. */
function TurnRows({ onClaimed }: { onClaimed: () => void }) {
  const t = useMessages(guildMsg);
  const turns = useTurns();
  const { status } = useSetup();
  const [busy, setBusy] = useState<Lane | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cfg = status?.discord;
  const discord = !!cfg?.webhook && cfg.auto !== false;
  const lanes = (['site', 'discord'] as const).filter((l) => l === 'site' || discord);
  const reserves = Math.max(...lanes.map((l) => turns[l].reserves));

  async function claim(lane: Lane) {
    setBusy(lane);
    setError(null);
    try {
      await claimTurn(lane);
      onClaimed();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <h4>{t.turnTitle}</h4>
      {lanes.every((l) => turns[l].role === 'none') ? (
        <p className="small muted">{t.turnEmpty}</p>
      ) : (
        <ul className="turn-rows">
          {lanes.map((lane) => {
            const x = turns[lane];
            const Icon = lane === 'site' ? Cloud : MessageSquare;
            return (
              <li key={lane}>
                <span className="turn-job small muted">
                  <Icon size={14} strokeWidth={1.5} aria-hidden /> {lane === 'site' ? t.turnSite : 'Discord'}
                </span>
                {x.role === 'none' ? <span className="turn-who small muted">{t.turnEmpty}</span> : <strong className="turn-who">{x.role === 'holder' ? t.turnYou : (x.by ?? t.turnNobody)}</strong>}
                <span className="small muted tabular">{x.at != null && timeOf(x.at)}</span>
                {x.role === 'reserve' && (
                  <button className="btn sm" disabled={busy != null} onClick={() => void claim(lane)} aria-label={t.turnClaimAria(lane === 'site' ? t.turnSite : 'Discord')}>
                    {t.turnClaim}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {reserves > 0 && (
        <p className="small muted turn-reserves">
          <Users size={14} strokeWidth={1.5} aria-hidden /> {t.turnReserves(reserves)}
        </p>
      )}
      {error && <p className="small bad">{error}</p>}
    </>
  );
}
