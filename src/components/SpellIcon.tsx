import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { Mountain, Swords } from 'lucide-react';
import { iconUrl, useTooltip, type TooltipKind } from '../lib/wowhead';

/** No wipe-core, Melee é o spell 1 e dano de ambiente (queda, lava) é o 0. */
const MELEE = 1;
const ENVIRONMENT = 0;

/**
 * Carregar os ícones já, sem esperar entrar na tela: para os cartões de compartilhar, que
 * são renderizados fora da tela e viram imagem.
 */
export const EagerIcons = createContext(false);

interface Props {
  spellId: number | null | undefined;
  size?: number;
  /** item em vez de spell (mesmo endpoint do Wowhead) */
  kind?: TooltipKind;
  /** nome do ícone já conhecido (ex.: talentos): não busca o tooltip */
  icon?: string | null;
  /** nome da habilidade no tooltip, onde só cabe o ícone (marcas da linha do tempo) */
  title?: string;
  /** abre a descrição do Wowhead com o mouse em cima (falso quando o nome ao lado já abre) */
  hover?: boolean;
}

/**
 * Ícone da habilidade (Wowhead), carregado só quando entra na tela. Enquanto carrega, ou se o
 * spell não existe no Wowhead, fica um quadrado neutro do mesmo tamanho (sem pulo de layout).
 */
export function SpellIcon({ spellId, size = 18, kind = 'spell', icon, title, hover = true }: Props) {
  const ref = useRef<HTMLSpanElement>(null);
  const eager = useContext(EagerIcons);
  const [visible, setVisible] = useState(eager);
  const special = kind === 'spell' && (spellId === MELEE || spellId === ENVIRONMENT || spellId == null);
  const tip = useTooltip(spellId ?? -1, visible && !special && !icon && spellId != null, kind);
  const iconName = icon ?? tip?.icon;

  useEffect(() => {
    const el = ref.current;
    if (!el || visible || special) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible, special]);

  const style = { width: size, height: size };
  // com `title` o ícone é o nome (leitor de tela e tooltip); sem, é enfeite ao lado do nome escrito
  const a11y = title ? { role: 'img', 'aria-label': title, title } : { 'aria-hidden': true };
  // habilidade: a descrição do Wowhead abre no cartão (SpellHoverLayer), com o `title` como linha
  // a mais em vez do tooltip nativo (senão abrem os dois)
  const withHover = hover && kind === 'spell' && !special && spellId != null;
  const hoverAttrs = withHover ? { 'data-spell-id': spellId, ...(title && { 'data-spell-extra': title }) } : {};
  if (spellId === MELEE)
    return (
      <span className="spell-icon glyph" style={style} {...a11y}>
        <Swords size={size - 6} strokeWidth={1.75} />
      </span>
    );
  if (spellId === ENVIRONMENT)
    return (
      <span className="spell-icon glyph" style={style} {...a11y}>
        <Mountain size={size - 6} strokeWidth={1.75} />
      </span>
    );
  return (
    <span ref={ref} className={`spell-icon${title ? ' has-tip' : ''}`} style={style} {...a11y} {...hoverAttrs} {...(withHover && title && { title: undefined })}>
      {iconName && (
        <img src={iconUrl(iconName)} alt="" width={size} height={size} loading={eager ? 'eager' : 'lazy'} decoding="async" crossOrigin="anonymous" />
      )}
    </span>
  );
}

/** Ícone + nome da habilidade numa linha. */
export function SpellName({ spellId, name, size = 18, icon }: { spellId: number | null | undefined; name: string; size?: number; icon?: string | null }) {
  return (
    <span className="spell-name" {...(spellId != null && spellId > 1 && { 'data-spell-id': spellId })}>
      <SpellIcon spellId={spellId} size={size} icon={icon} hover={false} />
      <span className="spell-name-text">{name}</span>
    </span>
  );
}

/** Ícone da habilidade dentro de um SVG (mapa do replay); enquanto carrega, um quadrado neutro. */
/** `stacks`: acima de 1, o número no canto de baixo à direita (como no jogo). */
export function SvgSpellIcon({ spellId, x, y, size, title, stacks }: { spellId: number; x: number; y: number; size: number; title?: string; stacks?: number }) {
  const tip = useTooltip(spellId, true);
  return (
    <g data-spell-id={spellId} {...(title && { role: 'img', 'aria-label': title })}>
      <rect x={x - 1} y={y - 1} width={size + 2} height={size + 2} rx={3} className="svg-spell-frame" />
      {tip?.icon && <image href={iconUrl(tip.icon)} x={x} y={y} width={size} height={size} preserveAspectRatio="xMidYMid slice" />}
      {stacks != null && stacks > 1 && (
        <text x={x + size + 1} y={y + size + 1} className="svg-spell-stacks" textAnchor="end">
          {stacks}
        </text>
      )}
    </g>
  );
}

/**
 * Unidade no mapa do replay (add, boss, o centro de uma área ou explosão): a imagem recortada num
 * círculo, com um anel por cima na cor do pai (`color`). Ícone quadrado dentro de um círculo ficava
 * com duas formas brigando; redondo, a unidade se lê como uma peça só, como o boss.
 */
export function SvgRoundImage({ href, cx, cy, r, title, className = '', spellId }: { href: string; cx: number; cy: number; r: number; title?: string; className?: string; spellId?: number }) {
  const id = 'ri' + useId().replace(/[^\w-]/g, '');
  // os ícones do jogo têm uma moldura escura: a imagem um pouco maior que o círculo a esconde
  const k = 1.18;
  return (
    <g className={`svg-round-icon ${className}`} {...(spellId != null && { 'data-spell-id': spellId })} {...(title && { role: 'img', 'aria-label': title })}>
      <clipPath id={id}>
        <circle cx={cx} cy={cy} r={r} />
      </clipPath>
      <circle cx={cx} cy={cy} r={r} className="svg-round-icon-bg" />
      {href && <image href={href} x={cx - r * k} y={cy - r * k} width={2 * r * k} height={2 * r * k} clipPath={`url(#${id})`} preserveAspectRatio="xMidYMid slice" />}
      <circle cx={cx} cy={cy} r={r} className="svg-round-icon-ring" />
      {title && <title>{title}</title>}
    </g>
  );
}

/** `SvgRoundImage` com o ícone de uma habilidade. */
export function SvgSpellRound({ spellId, ...rest }: { spellId: number; cx: number; cy: number; r: number; title?: string; className?: string }) {
  const tip = useTooltip(spellId, true);
  return <SvgRoundImage href={tip?.icon ? iconUrl(tip.icon) : ''} spellId={spellId} {...rest} />;
}
