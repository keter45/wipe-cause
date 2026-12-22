import { useEffect, useRef, useState } from 'react';
import { CircleCheck, Users, X } from 'lucide-react';
import type { Pull } from '../types';
import { mechanicSpellId } from '../lib/spells';
import { useNote } from '../lib/notes';
import { readOnly } from '../lib/api';
import { SpellName } from './SpellIcon';
import { BossName } from './Names';
import { useMessages } from '../i18n';
import { liveToastMsg } from './LiveToast.i18n';
import { pullTitle } from '../lib/discord';
import type { TurnNotice } from '../lib/raidTurn';

/** Tempo na tela: dá para ler entre um pull e outro sem ficar no caminho. */
const SHOW_MS = 20_000;

/**
 * Aviso no canto quando o modo ao vivo termina de analisar um pull, com um campo para anotar o
 * motivo do wipe na hora. Enquanto a pessoa escreve, o aviso não some sozinho.
 */
export function LiveToast({ pull: p, discord, onOpen, onClose }: { pull: Pull; discord: string | null; onOpen: () => void; onClose: () => void }) {
  const t = useMessages(liveToastMsg);
  const close = useRef(onClose);
  close.current = onClose;
  const [note, setNote] = useNote(p);
  const [holding, setHolding] = useState(false);
  useEffect(() => {
    setHolding(false);
  }, [p]);
  useEffect(() => {
    if (holding) return;
    const id = window.setTimeout(() => close.current(), SHOW_MS);
    return () => window.clearTimeout(id);
  }, [p, holding]);

  return (
    <div className={`live-toast ${p.success ? 'kill' : 'wipe'}`} role="status">
      <div className="live-toast-row">
        <div className="live-toast-body">
          <strong>
            <BossName encounterId={p.encounterId} name={pullTitle(p)} size={18} />
          </strong>
          {!p.success && p.trigger && (
            <span className="small">
              {t.trigger} <SpellName spellId={mechanicSpellId(p, p.trigger.key)} name={p.trigger.name} size={14} />
            </span>
          )}
          {discord && <span className="small muted">{discord}</span>}
        </div>
        <button className="btn sm" onClick={onOpen}>
          {t.see}
        </button>
        <button className="icon-btn sm" onClick={onClose} aria-label={t.close}>
          <X size={14} strokeWidth={1.5} aria-hidden />
        </button>
      </div>
      {/* anotação fica no navegador de quem usa: fora do link de visualização */}
      {!readOnly && <input
        className="text-input live-note"
        value={note}
        placeholder={p.success ? t.noteKill : t.noteWipe}
        aria-label={t.noteAria}
        onFocus={() => setHolding(true)}
        onChange={(e) => {
          setHolding(true);
          setNote(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onClose(); // já está salva; Enter só fecha
          if (e.key === 'Escape') onClose();
        }}
      />}
    </div>
  );
}

/**
 * Aviso no canto quando algo ficou pronto e a pessoa está em outra tela (a análise que ela pediu ou uma
 * noite nova no link de visualização): abrir é escolha dela. Fica até ela responder.
 */
export function ReadyToast({ kind, title, onOpen, onClose }: { kind: 'analysis' | 'night'; title: string; onOpen: () => void; onClose: () => void }) {
  const t = useMessages(liveToastMsg);
  return (
    <div className="live-toast" role="status">
      <div className="live-toast-row">
        <div className="live-toast-body">
          <strong>{t.ready[kind]}</strong>
          <span className="small muted">{title}</span>
        </div>
        <button className="btn sm" onClick={onOpen}>
          {t.open}
        </button>
        <button className="icon-btn sm" onClick={onClose} aria-label={t.close}>
          <X size={14} strokeWidth={1.5} aria-hidden />
        </button>
      </div>
    </div>
  );
}

/** A vez de enviar trocou de app sem a pessoa pedir (docs/designs/raid-turn.md): diz o que mudou e por quê. */
export function TurnToast({ notice: n, onClose }: { notice: TurnNotice; onClose: () => void }) {
  const t = useMessages(liveToastMsg);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const id = window.setTimeout(() => close.current(), SHOW_MS);
    return () => window.clearTimeout(id);
  }, [n]);
  const took = n.kind === 'took';
  const Icon = took ? CircleCheck : Users;
  return (
    <div className="live-toast" role="status">
      <div className="live-toast-row">
        <Icon size={18} strokeWidth={1.75} aria-hidden className={took ? 'ok-text' : 'muted'} />
        <div className="live-toast-body">
          <strong>{took ? t.tookTitle : t.lostTitle(n.by)}</strong>
          <span className="small muted">{took ? t.took[n.why](n.from, n.n) : t.lost(new Date(n.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }))}</span>
        </div>
        <button className="icon-btn sm" onClick={onClose} aria-label={t.close}>
          <X size={14} strokeWidth={1.5} aria-hidden />
        </button>
      </div>
    </div>
  );
}
