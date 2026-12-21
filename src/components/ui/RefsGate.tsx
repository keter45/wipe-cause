import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { RotateCw } from 'lucide-react';
import { useMessages } from '../../i18n';
import { loadRefs, refsReady } from '../../lib/refs';
import { uiMsg } from './ui.i18n';

/**
 * Mostra a tela quando as referências (tops e healers) das specs dela chegarem. Falhou o download: a
 * tela aparece sem a comparação, com o aviso e o botão de tentar de novo.
 */
export function RefsGate({ specs, children }: { specs: (number | null | undefined)[]; children: ReactNode }) {
  const t = useMessages(uiMsg);
  const key = [...new Set(specs)].sort().join(',');
  const ready = specs.every(refsReady);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [, redraw] = useState(0);

  useEffect(() => {
    if (ready) return;
    let alive = true;
    loadRefs(specs)
      .then(() => alive && (setFailed(null), redraw((n) => n + 1)))
      .catch(() => alive && setFailed(key));
    return () => {
      alive = false;
    };
  }, [key, ready, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  if (ready) return <Fragment key="ready">{children}</Fragment>;
  if (failed !== key)
    return (
      <p className="muted small pad" role="status">
        {t.refsLoading}
      </p>
    );
  return (
    <Fragment key="failed">
      <p className="refs-failed small" role="alert">
        <span className="warn">{t.refsFailed}</span>
        <button type="button" className="btn sm" onClick={() => (setFailed(null), setAttempt((n) => n + 1))}>
          <RotateCw size={14} strokeWidth={1.5} aria-hidden /> {t.retry}
        </button>
      </p>
      {children}
    </Fragment>
  );
}
