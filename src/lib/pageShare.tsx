// Compartilhar a tela como ela é (docs/designs/page-share.md): cada tela (noite, boss) é uma lista de
// cartões; o usuário marca quais entram; a imagem junta os marcados (ou todos, a página inteira) com os
// mesmos componentes da tela no modo parado, dentro da moldura dos cartões (marca, título, data).

import type { ReactNode } from 'react';
import type { SharePost } from './sharePosts';
import { KEYS, ls } from './storage';
import { measureParts } from './share';
import { Card } from '../components/share/common';
import { StillContext } from '../components/ui/Still';

export type PageScreen = 'night' | 'boss';

/** Um cartão da tela. `render` desenha o mesmo componente da tela (no modo parado, no compartilhar). */
export interface PageSection {
  /** 'boss.progress', 'metric:<encounter>.<chave>'... (a escolha fica salva por id) */
  id: string;
  title: string;
  /** marcado enquanto o usuário não mexer */
  byDefault: boolean;
  /** cartões de métrica: juntos numa grade, como na tela */
  group?: 'metrics';
  render: () => ReactNode;
}

/** Id do cartão de uma métrica do grupo (a escolha vale por boss e métrica). */
export const metricSectionId = (encounterId: number, key: string) => `metric:${encounterId}.${key}`;

/** O que o usuário mudou em relação ao padrão: desmarcou (`off`) ou marcou (`on`). */
export interface Picks {
  off: string[];
  on: string[];
}

const EMPTY: Picks = { off: [], on: [] };

export function loadPicks(screen: PageScreen): Picks {
  const v = ls.getJson<Partial<Picks>>(KEYS.sharePick + screen);
  const list = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : []);
  return v && typeof v === 'object' ? { off: list(v.off), on: list(v.on) } : EMPTY;
}

export const savePicks = (screen: PageScreen, p: Picks) => ls.setJson(KEYS.sharePick + screen, p);

export const isPicked = (p: Picks, s: Pick<PageSection, 'id' | 'byDefault'>) => (s.byDefault ? !p.off.includes(s.id) : p.on.includes(s.id));

/** Marca ou desmarca; guarda só a diferença do padrão (cartão novo entra pelo padrão dele). */
export function setPicked(p: Picks, s: Pick<PageSection, 'id' | 'byDefault'>, on: boolean): Picks {
  const off = p.off.filter((x) => x !== s.id);
  const onList = p.on.filter((x) => x !== s.id);
  if (s.byDefault && !on) off.push(s.id);
  if (!s.byDefault && on) onList.push(s.id);
  return { off, on: onList };
}

/** Os cartões marcados desta tela, na ordem dela. */
export const pickedSections = (screen: PageScreen, sections: PageSection[]) => {
  const p = loadPicks(screen);
  return sections.filter((s) => isPicked(p, s));
};

/** Cabeçalho da imagem: o mesmo dos cartões de antes (título, data, Kill ou melhor %). */
export interface PageFrame {
  tone: 'kill' | 'wipe' | 'neutral';
  title: ReactNode;
  sub: ReactNode;
  big?: ReactNode;
  /** título da grade das métricas ("Métricas do grupo") */
  metricsTitle: string;
}

/** Blocos da imagem: métricas seguidas viram uma grade; o resto, um bloco por cartão. */
export function pageBlocks(sections: PageSection[]): PageSection[][] {
  const out: PageSection[][] = [];
  for (const s of sections) {
    const last = out[out.length - 1];
    if (s.group && last?.[0].group === s.group) last.push(s);
    else out.push([s]);
  }
  return out;
}

export function PageCard({ frame, sections }: { frame: PageFrame; sections: PageSection[] }) {
  // uma métrica sozinha: a largura de um cartão da grade
  const narrow = sections.length === 1 && sections[0].group === 'metrics';
  return (
    <Card tone={frame.tone} title={frame.title} sub={frame.sub} big={frame.big} className={`page-share ${narrow ? 'narrow' : ''}`}>
      <StillContext.Provider value={true}>
        <div className="share-still page-share-body">
          {pageBlocks(sections).map((b) =>
            b[0].group ? (
              <section key={b[0].id} data-share-part className="page-share-metrics">
                {!narrow && <h4>{frame.metricsTitle}</h4>}
                <div className="metric-grid">
                  {b.map((s) => (
                    <div key={s.id} className="page-share-metric">
                      {s.render()}
                    </div>
                  ))}
                </div>
              </section>
            ) : (
              <div key={b[0].id} data-share-part>
                {b[0].render()}
              </div>
            ),
          )}
        </div>
      </StillContext.Provider>
    </Card>
  );
}

/** Altura máxima de cada imagem no Discord (px de tela): mais alto, o Discord mostra fino demais. */
export const MAX_PART_PX = 1600;

/**
 * Junta os blocos em ordem até `max` px por imagem (`overhead` = cabeçalho e rodapé, que vão em toda
 * imagem). Bloco maior que isso vai sozinho. Devolve os índices dos blocos de cada imagem.
 */
export function groupParts(heights: number[], overhead: number, max = MAX_PART_PX): number[][] {
  const out: number[][] = [];
  let cur: number[] = [];
  let h = overhead;
  heights.forEach((x, i) => {
    if (cur.length && h + x > max) {
      out.push(cur);
      cur = [];
      h = overhead;
    }
    cur.push(i);
    h += x;
  });
  if (cur.length) out.push(cur);
  return out;
}

/**
 * Um post com os cartões juntos (imagem, HTML, PDF); no Discord, `split` corta em imagens de até
 * ~1600 px, "Título (1/3)", uma por mensagem.
 */
export function pagePosts(title: string, frame: PageFrame, sections: PageSection[], extra: Pick<SharePost, 'tone' | 'view'> = {}): SharePost[] {
  if (!sections.length) return [];
  const card = <PageCard frame={frame} sections={sections} />;
  const post: SharePost = {
    ...extra,
    title,
    card,
    split: async () => {
      const blocks = pageBlocks(sections);
      const { total, parts } = await measureParts(card);
      if (parts.length !== blocks.length) return [post];
      const overhead = Math.max(0, total - parts.reduce((s, x) => s + x, 0));
      const groups = groupParts(parts, overhead);
      if (groups.length <= 1) return [post];
      return groups.map((g, i) => ({
        ...extra,
        title: `${title} (${i + 1}/${groups.length})`,
        card: <PageCard frame={frame} sections={g.flatMap((j) => blocks[j])} />,
      }));
    },
  };
  return [post];
}
