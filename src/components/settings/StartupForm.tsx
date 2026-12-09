import { useEffect, useState } from 'react';
import { startupSet } from '../../lib/api';
import { useMessages } from '../../i18n';
import { startupMsg } from '../misc.i18n';

/**
 * "Ligar o ao vivo quando o WoW abrir": com o app fechado, o WoW abre o Wipe Cause na bandeja já
 * ao vivo. Interruptor de linha das Configurações: vale na hora, e volta se o sistema recusar.
 */
export function StartupSwitch({ enabled, onSaved }: { enabled: boolean; onSaved: () => void }) {
  const t = useMessages(startupMsg);
  const [on, setOn] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setOn(enabled), [enabled]);

  async function change(next: boolean) {
    setOn(next);
    setError(null);
    try {
      await startupSet(next);
      onSaved();
    } catch (e) {
      setOn(!next);
      setError(String(e));
    }
  }

  return (
    <>
      <span className="switch">
        <input type="checkbox" checked={on} aria-label={t.label} onChange={(e) => void change(e.target.checked)} />
        <span aria-hidden />
      </span>
      {error && (
        <span className="small bad" role="alert">
          {error}
        </span>
      )}
    </>
  );
}
