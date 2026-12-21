// O endereço da tela no navegador (site e link de visualização): cada noite, boss e pull tem o seu, e
// o voltar/avançar passa pelas telas em vez de sair do app. Vai no `#`, que não chega ao servidor e
// convive com o que já existe na URL (`?g=`, `?v=`, `?report=`). No app instalado não há barra de
// endereço: nada disso roda.
//
// `#tier` continua valendo (a mensagem do Resumo do tier no Discord). A chave do link da guilda
// (`#k=`) é de src/lib/guildView.ts: aqui ela só é preservada até ele ler.

/** O que ocupa a área principal. `home`: início do link de visualização. */
export type Page = 'home' | 'analysis' | 'browse' | 'trends' | 'tier' | 'settings' | 'donate';

export interface Route {
  page: Page;
  /** id da noite no histórico */
  night?: string;
  /** começo do pull (epoch ms): não muda quando a noite é analisada de novo, ao contrário do id */
  pull?: number;
  /** resumo de um boss da noite (bossKey) */
  boss?: string;
}

const PAGES: readonly Page[] = ['home', 'analysis', 'browse', 'trends', 'tier', 'settings', 'donate'];
/** Só no app completo: no link de visualização não existem. */
const EDITOR_ONLY: readonly Page[] = ['browse', 'settings'];

/** A tela de quem abre sem nada no `#`. */
export const basePage = (readOnly: boolean): Page => (readOnly ? 'home' : 'browse');

export function parseRoute(hash: string, readOnly: boolean): Route {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const base = basePage(readOnly);
  if (q.has('tier')) return { page: 'tier' };
  const night = q.get('night') || undefined;
  const pull = Number(q.get('pull')) || undefined;
  const boss = q.get('boss') || undefined;
  const view = q.get('view') as Page | null;
  let page: Page = view && PAGES.includes(view) ? view : night ? 'home' : base;
  // link do início aberto no app completo (e o contrário): a tela equivalente
  if (!readOnly && page === 'home') page = night ? 'analysis' : base;
  if (readOnly && EDITOR_ONLY.includes(page)) page = base;
  if (page !== 'home' && page !== 'analysis') return { page };
  const route: Route = { page };
  if (night) route.night = night;
  if (pull) route.pull = pull;
  if (boss && page === 'analysis' && !pull) route.boss = boss;
  return route;
}

/** O `#…` da tela ('' = a de quem abre sem nada). */
export function routeHash(r: Route, readOnly: boolean): string {
  if (r.page === 'tier') return '#tier';
  if (r.page === basePage(readOnly) && !r.night) return '';
  const q = new URLSearchParams();
  if (r.page !== 'home') q.set('view', r.page);
  if (r.night) q.set('night', r.night);
  if (r.pull) q.set('pull', String(r.pull));
  if (r.boss) q.set('boss', r.boss);
  return `#${q}`;
}

/** Quem mudou a tela: a pessoa, a pessoa passando de pull em pull (setas) ou o app sozinho (ao vivo). */
export type Mover = 'user' | 'step' | 'auto';

/**
 * O que a mudança faz no histórico do navegador. Tela nova = entrada nova (o voltar desfaz); passar de
 * pull com as setas e o que o app faz sozinho só atualizam o endereço, para o voltar não ficar preso
 * em telas que a pessoa não escolheu.
 */
export function historyStep(from: Route, to: Route, mover: Mover, readOnly: boolean): 'none' | 'push' | 'replace' {
  if (routeHash(from, readOnly) === routeHash(to, readOnly)) return 'none';
  if (mover !== 'user') return 'replace';
  // a mesma tela que acabou de ganhar o id da noite (a análise nova entrou no histórico)
  if (from.page === to.page && !from.night && to.night && from.page === 'analysis' && from.pull === to.pull && from.boss === to.boss) return 'replace';
  return 'push';
}

/** A URL com o `#` novo, sem perder a chave da guilda que ainda não foi lida. */
export function routeUrl(loc: { pathname: string; search: string; hash: string }, hash: string): string {
  const key = new URLSearchParams(loc.hash.replace(/^#/, '')).get('k');
  const full = key ? `#${new URLSearchParams({ k: key })}${hash ? `&${hash.slice(1)}` : ''}` : hash;
  return `${loc.pathname}${loc.search}${full}`;
}
