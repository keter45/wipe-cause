import { useState } from 'react';
import { Check, Coffee, Copy, ExternalLink, Heart, QrCode } from 'lucide-react';
import { openExternal } from '../lib/api';
import { copyText } from '../lib/share';
import { useMessages } from '../i18n';
import { donateMsg } from './DonateView.i18n';
import pixQr from '../assets/pix-qr.svg';

/** Código "copia e cola" do Pix (o mesmo do QR em src/assets/pix-qr.svg). */
const PIX_CODE = '00020126390014BR.GOV.BCB.PIX0117vine120@gmail.com5204000053039865802BR5919Vinicius de Andrade6009SAO PAULO62140510FN8Jaz8wdZ6304FD4B'; // i18n-ignore
const PIX_OWNER = 'Vinicius de Andrade · São Paulo'; // i18n-ignore
const COFFEE_URL = 'https://buymeacoffee.com/vine120b';

/** Tela de doação: Buy me a coffee (internacional) e Pix (Brasil), lado a lado. */
export function DonateView() {
  const t = useMessages(donateMsg);
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null);
  const copy = async () => {
    setCopied((await copyText(PIX_CODE)) ? 'ok' : 'fail');
    window.setTimeout(() => setCopied(null), 2500);
  };
  return (
    <div className="donate-page">
      <header className="donate-head">
        <span className="donate-heart" aria-hidden>
          <Heart size={26} strokeWidth={1.75} />
        </span>
        <div>
          <h1>{t.title}</h1>
          <p className="muted">{t.lead}</p>
        </div>
      </header>

      <div className="donate-grid">
        <section className="donate-card coffee">
          <span className="donate-kicker">
            <Coffee size={12} strokeWidth={2} aria-hidden /> {t.coffeeKicker}
          </span>
          <h2>{t.coffeeTitle}</h2>
          <p className="muted">{t.coffeeText}</p>
          <span className="donate-card-icon" aria-hidden>
            <Coffee size={64} strokeWidth={1.25} />
          </span>
          <button className="btn donate-action" onClick={() => void openExternal(COFFEE_URL)}>
            {t.coffeeAction}
            <ExternalLink size={14} strokeWidth={1.75} aria-hidden />
          </button>
          <span className="donate-sub">buymeacoffee.com/vine120b</span>
        </section>

        <section className="donate-card pix">
          <span className="donate-kicker">
            <QrCode size={12} strokeWidth={2} aria-hidden /> {t.pixKicker}
          </span>
          <h2>{t.pixTitle}</h2>
          <p className="muted">{t.pixText}</p>
          <img className="pix-qr" src={pixQr} alt={t.pixQrAlt} width={200} height={200} />
          <button className="btn donate-action" onClick={() => void copy()} aria-live="polite">
            {copied === 'ok' ? t.pixCopied : copied === 'fail' ? t.pixCopyFailed : t.pixCopy}
            {copied === 'ok' ? <Check size={14} strokeWidth={2} aria-hidden /> : <Copy size={14} strokeWidth={1.75} aria-hidden />}
          </button>
          <span className="donate-sub">{PIX_OWNER}</span>
        </section>
      </div>

      <p className="donate-note muted small">{t.note}</p>
    </div>
  );
}
