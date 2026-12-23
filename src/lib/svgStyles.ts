// Um SVG desenhado fora da página (o quadro do clipe, a imagem do Compartilhar) perde o CSS do app: o texto
// sai preto em 16px e as linhas somem. Aqui os estilos calculados vão escritos em cada elemento.

/** Estilos que o SVG precisa levar junto (vêm do CSS do app; fora dele o SVG não os tem). */
const SVG_PROPS = [
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'filter',
  'font-size',
  'font-weight',
  'font-family',
  'paint-order',
  'text-anchor',
  'dominant-baseline',
  'visibility',
  'display',
];

/** Os estilos calculados do elemento, prontos para o atributo `style`. */
export function svgStyleOf(el: Element): string {
  const cs = getComputedStyle(el);
  return SVG_PROPS.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(';');
}

/**
 * Escreve os estilos calculados em tudo o que está dentro dos SVGs de `root` (um cartão montado fora da
 * tela, que é descartado depois). O html-to-image copia o `<svg>` inteiro sem olhar os filhos.
 */
export function inlineSvgStyles(root: Element): void {
  const nodes = [...root.querySelectorAll<SVGElement>('svg *')];
  // lê tudo antes de escrever: o estilo de um pai não muda o que se lê do filho
  const styles = nodes.map(svgStyleOf);
  nodes.forEach((el, i) => (el.style.cssText += `;${styles[i]}`));
}
