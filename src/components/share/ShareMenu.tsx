import { useState } from 'react';
import { Check, Clapperboard, Film, ClipboardCopy, FileCode, FileText, ImageDown, ListChecks, MessageSquare, Share2 } from 'lucide-react';
import { canEdit, discordPost, hasBackend } from '../../lib/api';
import { cardHtml, cardPng, copyPng, printPdf, saveClip, saveHtml, savePng } from '../../lib/share';
import { withGuildLink } from '../../lib/discordLink';
import { postClip, postFile, sendPosts, withClasses, type SharePost } from '../../lib/sharePosts';
import { Popover } from '../Popover';
import type { CardDetail } from './common';
import { usePlayerClasses } from '../../lib/players';
import { useSetup } from '../../lib/setup';
import { useMessages } from '../../i18n';
import { shareMsg } from './share.i18n';
import { Hint } from '../ui/Hint';

export type Action = 'copy' | 'png' | 'html' | 'pdf' | 'clip' | 'video' | 'discord' | 'discordText';

/**
 * Gera e entrega os posts: imagem (copiar/PNG), página (HTML/PDF), clipe, Discord. O menu e a barra
 * de escolher cartões (PagePick) usam este.
 */
export function useShareActions(posts: () => SharePost[], { discord, wholeImage = false }: { discord?: () => object; wholeImage?: boolean } = {}) {
  const t = useMessages(shareMsg);
  const classes = usePlayerClasses();
  const [busy, setBusy] = useState<Action | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function run(a: Action) {
    setBusy(a);
    setMsg(null);
    try {
      const all = posts();
      const main = all[0];
      if (!main) return;
      if (a === 'discordText') {
        if (discord) await discordPost(await withGuildLink(discord(), main.view));
      } else if (a === 'discord') {
        await sendPosts(all, classes);
      } else if (a === 'html' || a === 'pdf') {
        const page = withClasses(<div className="share-stack">{all.map((p, i) => <div key={i}>{p.card}</div>)}</div>, classes);
        const html = await cardHtml(page, main.fileTitle ?? main.title);
        if (a === 'pdf') await printPdf(html);
        else if (!(await saveHtml(html, `${postFile(main)}.html`))) return;
      } else if (a === 'clip' || a === 'video') {
        const c = await postClip(main, classes);
        if (!c || !(await saveClip(c.bytes, c.name))) return;
      } else {
        const card = wholeImage ? <div className="share-stack whole">{all.map((p, i) => <div key={i}>{p.card}</div>)}</div> : main.card;
        const png = await cardPng(withClasses(card, classes));
        if (a === 'copy') await copyPng(png);
        else if (!(await savePng(png, `${postFile(main)}.png`))) return;
      }
      setMsg({ ok: true, text: t.done[a] });
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    } finally {
      setBusy(null);
    }
  }
  return { run, busy, msg, setMsg };
}

/**
 * "Compartilhar": os posts de `posts(detail)` (lib/sharePosts, os mesmos do Discord automático)
 * como imagem ou página, para quem não tem o app, em duas versões: o resumo (padrão) ou o
 * completo (tudo aberto). Imagem = o cartão principal (com `wholeImage`, todos); HTML/PDF = todos os cartões, um embaixo do
 * outro; Discord = uma mensagem por cartão, o wipe com o clipe dos erros.
 * `pdf`: oferece PDF (links clicáveis) também no resumo. `discord`: a mensagem de texto (resumo)
 * para o canal da raid; sem webhook, o menu leva às Configurações.
 */
export function ShareMenu({
  posts: makePosts,
  pdf = false,
  discord,
  wholeImage = false,
  page,
}: {
  posts: (detail: CardDetail) => SharePost[];
  pdf?: boolean;
  discord?: () => object;
  /** a imagem (copiar/PNG) com todos os cartões, um embaixo do outro: a página inteira (Tier) */
  wholeImage?: boolean;
  /**
   * Tela com cartões para escolher (noite, boss; docs/designs/page-share.md): o seletor vira
   * Marcados (N) / Página inteira (`summary` = os marcados, `full` = todos) e o menu ganha Escolher cartões.
   */
  page?: { marked: number; onChoose: () => void };
}) {
  const t = useMessages(shareMsg);
  const [detail, setDetail] = useState<CardDetail>('summary');
  const [open, setOpen] = useState(false);
  const { status, openSettings } = useSetup();
  const hasDiscord = !!status?.discord?.webhook;
  // o completo leva "(completo)" no nome do arquivo; no canal, o título é o mesmo
  const posts = () => makePosts(detail).map((p) => (detail === 'full' ? { ...p, fileTitle: page ? t.wholeTitle(p.title) : t.fullTitle(p.title) } : p));
  const { run, busy, msg, setMsg } = useShareActions(posts, { discord, wholeImage });
  const hasClip = open && !!makePosts('summary')[0]?.clip;
  const hasVideo = open && !!makePosts('summary')[0]?.video;


  const actions: Action[] = [
    'copy',
    'png',
    // PDF: links clicáveis e páginas; serve para o completo (e para quem pediu sempre)
    ...(pdf || detail === 'full' ? (['pdf'] as const) : []),
    'html',
    ...(hasClip ? (['clip'] as const) : []),
    ...(hasVideo ? (['video'] as const) : []),
    ...(hasBackend && hasDiscord ? ([...(discord ? (['discordText'] as const) : []), 'discord'] as const) : []),
  ];
  const icons = { copy: ClipboardCopy, png: ImageDown, html: FileCode, pdf: FileText, clip: Clapperboard, video: Film, discord: MessageSquare, discordText: MessageSquare };

  return (
    <Popover
      open={open}
      onClose={() => {
        setOpen(false);
        setMsg(null);
      }}
      label={t.share}
      trigger={
        <button className={`btn sm ${open ? 'pressed' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open}>
          <Share2 size={14} strokeWidth={1.5} aria-hidden /> {t.share}
        </button>
      }
    >
      <h4>{t.share} <Hint>{t.menuHint}</Hint></h4>
      <div className="segmented sm share-detail" role="radiogroup" aria-label={t.versionAria}>
        {(
          [
            ['summary', page ? t.marked(page.marked) : t.summary, page ? t.markedHint : t.summaryHint],
            ['full', page ? t.wholePage : t.full, page ? t.wholePageHint : t.fullHint],
          ] as const
        ).map(([k, label, hint]) => (
          <button key={k} role="radio" aria-checked={detail === k} className={detail === k ? 'active' : ''} title={hint} onClick={() => setDetail(k)}>
            {label}
          </button>
        ))}
      </div>
      <div className="share-actions">
        {page && (
          <button
            className="btn ghost sm"
            onClick={() => {
              setOpen(false);
              setMsg(null);
              page.onChoose();
            }}
          >
            <ListChecks size={14} strokeWidth={1.5} aria-hidden /> {t.choose}
          </button>
        )}
        {actions.map((a) => {
          const Icon = icons[a];
          return (
            <button key={a} className="btn ghost sm" onClick={() => run(a)} disabled={busy != null || (page != null && detail === 'summary' && page.marked === 0)}>
              <Icon size={14} strokeWidth={1.5} aria-hidden /> {busy === a ? t.generating : t.label[a]}
            </button>
          );
        })}
      </div>
      {canEdit && status && !hasDiscord && (
        <p className="muted small">
          {t.discordSetup((text) => (
            <button
              className="link"
              onClick={() => {
                setOpen(false);
                openSettings('discord');
              }}
            >
              {text}
            </button>
          ))}
        </p>
      )}
      {msg && (
        <p className={`small ${msg.ok ? 'ok-text' : 'bad'}`}>
          {msg.ok && <Check size={12} strokeWidth={2} aria-hidden />} {msg.text}
        </p>
      )}
    </Popover>
  );
}
