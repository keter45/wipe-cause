import { useContext, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronDown, CircleDot, Crosshair, Layers, Maximize2, Minimize2, Pause, Play, Radius, RotateCcw, SlidersHorizontal, Tag, MapPin } from 'lucide-react';
import type { ReplayRef } from '../types';
import { classColor, mmss, num, shortName } from '../lib/format';
import { coneDirection, movedUntil, npcOf, posAt, valueAt, type ReplayBounds, type ReplayData, type ReplayHit, type ReplayUnit } from '../lib/replay';
import { tr } from '../i18n';
import { useMessages } from '../i18n';
import * as prefs from '../lib/replayPrefs';
import { replayMsg, type ReplayMoment } from './ReplayView.i18n';
import { SpellIcon, SpellName, SvgRoundImage, SvgSpellIcon, SvgSpellRound } from './SpellIcon';
import { Hint } from './ui/Hint';
import { Popover } from './Popover';
import { castMsOf, fetchTooltip } from '../lib/wowhead';
import { ClipButton, ClipPullContext } from './ClipButton';
import { clipSpan } from '../lib/clipSpan';
import { blastPhase, groundContours } from '../lib/replayHazards';
import { countdown, NEXT_ADD_MS, NEXT_CONE_MS, nextCast, orbClearCountdown, type Countdown } from '../lib/replayTimers';
import { CcLayer, Gateways, IconTag, ImpactRing, Pickups, Pools, sector, TimerArc, TimerTag, UnitStatus, Waves, type CcView, type GatewayView } from './replayLayers';
import { clusterPoints, overlaps, placeLabels, spreadMarkers, textWidth, type LabelBox, type LabelReq, type MarkerReq } from '../lib/mapLabels';
import { bossIconUrl } from './Names';

export type { ReplayHit } from '../lib/replay';

type Classes = Map<string, string | null>;

interface Props {
  data: ReplayData;
  replay: ReplayRef;
  classes: Classes;
  /** o que acontece no momento (texto do relógio) */
  moment: ReplayMoment;
  /** true: começa do início tocando (aberto por um botão); false: parado no momento */
  autoplay?: boolean;
  /** vida do primeiro acompanhado ao longo do replay: [t, %] */
  hp?: [number, number][];
  /** quem morre no momento (vira um ✕) */
  dies?: string;
  /** golpes tomados pelo primeiro acompanhado (morte) */
  hits?: ReplayHit[];
  /** replay completo: tempo controlado de fora (linha do tempo, quadro do raid) */
  playback?: Playback;
  /** clicar num player no mapa seleciona ele */
  onSelect?: (guid: string) => void;
  /** replay da luta inteira: relógio em mm:ss, velocidades maiores, sem os painéis de baixo */
  full?: boolean;
  /** o player está morto neste instante (fica apagado, com um ✕) */
  isDead?: (guid: string, t: number) => boolean;
  /** debuff crucial no player neste instante (ícone em cima da bolinha) */
  badge?: (guid: string, t: number) => { spellId: number; name: string; stacks?: number } | null;
  /** unidade de área (machado) desmentida em `t`: desde quando (alguém passou ali sem levar dano), ou null */
  vacated?: (guid: string, t: number) => number | null;
  /** unidade de área que já sumiu em `t` (ex.: machado sem acertar ninguém na P2) */
  vanished?: (guid: string, t: number) => boolean;
  /** defensivos de raid em área (replay completo): o círculo onde valem, na cor de quem usou */
  zones?: ZoneView[];
  /** replay completo: controle de grupo dos players e os portais do warlock */
  cc?: CcView[];
  gateways?: GatewayView[];
  /** janela do slider (a mesma da linha do tempo com zoom); sem ela, o replay inteiro */
  range?: [number, number];
  /** painéis por cima do mapa (replay completo: bosses, medidores, quadro do raid) */
  overlay?: ReactNode;
  /** entre o mapa e os controles (replay completo: a linha do tempo) */
  belowMap?: ReactNode;
  /** em cima dos controles, na grade da linha do tempo (replay completo: os momentos principais) */
  aboveDock?: ReactNode;
  /** seções a mais no menu de camadas, logo depois do chão (replay completo: os debuffs na cabeça) */
  extraFilters?: MapFilterSection[];
  /** replay completo: quem tem esta aura neste instante (centros das áreas em volta de players) */
  holders?: (auraId: number, t: number) => AuraHolder[];
  /** replay completo: vida (%) dos adds que importam (a barra embaixo deles); null para os outros */
  unitHp?: (guid: string, t: number) => number | null;
  /** replay completo: stacks de uma aura num player (quantas coisas ele ainda tem que pegar, regra `pickup`) */
  auraStacks?: (auraId: number, guid: string, t: number) => number | null;
  /** como o mapa abre (o clipe desenha o que o usuário deixou na tela): enquadramento, câmera, os outros */
  initial?: Partial<MapView>;
  /** trecho que o enquadramento cobre (no clipe, o trecho escolhido); sem ele, o replay inteiro */
  frame?: [number, number];
  /** Clipe automático: câmera fixa na origem da falha, sem expandir para a raid ou a arena. */
  bounds?: ReplayBounds;
  /** os painéis de baixo (casts dos bosses, fantasmas, golpes) recolhidos atrás deste rótulo */
  panelsLabel?: string;
}

/** Câmera do usuário por cima do enquadramento automático: deslocamento (jardas) e zoom. */
export interface Cam {
  x: number;
  y: number;
  zoom: number;
}

/** O mapa como está na tela: o enquadramento (a raid toda ou focado), a câmera e se os outros aparecem. */
export interface MapView {
  wide: boolean;
  cam: Cam;
  others: boolean;
}

/** Tempo do replay: o instante, tocando ou parado, e a velocidade. */
export interface Playback {
  now: number;
  setNow: (t: number) => void;
  playing: boolean;
  setPlaying: (p: boolean) => void;
  speed: number;
  setSpeed: (s: number) => void;
  /** o instante mais recente (o intervalo da animação atualiza antes do React) */
  nowRef: { current: number };
}

/** Passo da animação (ms). */
const FRAME_MS = 33;

/** Controle de tempo de um replay de `from` a `to`, começando em `start`. */
export function usePlayback(from: number, to: number, start: number, autoplay: boolean): Playback {
  const [now, setNowState] = useState(start);
  const [playing, setPlaying] = useState(autoplay);
  const [speed, setSpeed] = useState<number>(1);
  const nowRef = useRef(now);
  nowRef.current = now;
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    const id = window.setInterval(() => {
      const ts = performance.now();
      const next = Math.min(to, nowRef.current + (ts - last) * speed);
      last = ts;
      nowRef.current = next;
      setNowState(next);
      if (next >= to) setPlaying(false);
    }, FRAME_MS);
    return () => window.clearInterval(id);
  }, [playing, speed, to]);
  const setNow = (t: number) => {
    const v = Math.min(to, Math.max(from, t));
    nowRef.current = v;
    setNowState(v);
  };
  return { now, setNow, playing, setPlaying, speed, setSpeed, nowRef };
}

/** Mapa (viewBox): mais largo que alto, para ocupar a largura sem ficar alto demais. */
const W = 720;
/** Altura padrão do mapa; no replay completo de uma arena conhecida, a da arena (sem sobra nas laterais). */
const H_DEFAULT = 440;
/** A imagem da arena vai até isto (jardas) além do chão; o resto da imagem do raidplan fica de fora. */
const IMAGE_PAD_YD = 6;
const PAD = 14;
/** Menor área mostrada (jardas), para quem ficou parado não virar um ponto só. */
const MIN_SPAN = 40;
/** Boss entra na área se estiver até isto (jardas) de quem o replay acompanha. */
const ENEMY_NEAR_YD = 30;
/** Abaixo disso (jardas) o par já está encostado: sem a linha da distância. */
const SHOW_GAP_YD = 3;
/** Quanto tempo o anel de um acerto fica na tela (ms). */
const MARK_MS = 700;
const SPEEDS = [0.5, 1, 2] as const;
/** Luta inteira: dá para correr mais. */
const FULL_SPEEDS = [0.25, 0.5, 1, 2, 4, 8] as const;
/** Clique (sem arrastar) seleciona o player mais perto até esta distância (px do mapa). */
const PICK_PX = 14;
/** Centralizar no selecionado aproxima ao menos até este zoom. */
const FOCUS_ZOOM = 2.5;
/** Arrastar menos que isto (px do mapa) ainda conta como clique. */
const CLICK_SLOP_PX = 4;
/** Barra de vida de quem o replay acompanha (px). */
const HPBAR_W = 44;
const HPBAR_H = 5;
/** Trecho do caminho desenhado atrás de quem o replay acompanha (ms). */
const TRAIL_MS = 15_000;
/** Raio da marca de um acerto no chão (jardas): o log não diz o tamanho da poça/gota. */
const GROUND_YD = 1.2;
/** ... e no máximo isto na tela (px), para o zoom não virar borrão. */
const GROUND_MAX_PX = 7;
/** Grade do chão (jardas) e régua de escala. */
const GRID_YD = 10;
/** Folga em volta do chão da arena conhecida, na luta inteira (jardas). */
const MAP_PAD_YD = 4;
/** Folga em volta da arena (jardas). */
const ARENA_PAD_YD = 6;
/** Vista aberta: deixa de fora esta parte das posições em cada ponta (quem ficou longe de todo mundo). */
const WIDE_TRIM = 0.05;
/** Nome do boss: este tanto abaixo do losango (px). */
/** Texto do mapa em px na tela (o SVG encolhe com a janela; o texto, não). */
const NAME_PX = 11;
const BOSS_NAME_PX = 11.5;
const PILL_PX = 11;
/** Limites do ajuste do texto (mapa muito pequeno ou muito grande). */
const TEXT_K_MIN = 0.8;
const TEXT_K_MAX = 2.4;
/** Marcadores (boss, add, marca de chão) crescem com o texto só até aqui. */
const ICON_K_MAX = 1.6;
/** Raio do marcador do boss e do add com ícone (viewBox). */
const BOSS_R = 11;
const ADD_R = 10;
/** Add sem ícone: um ponto deste raio (viewBox). */
const ENEMY_DOT_R = 6;
/**
 * Mapa aberto: o ícone de um add cobre no máximo isto em jardas e encolhe até MARK_MIN do tamanho cheio
 * (unidades a poucas jardas já se separam); com zoom, volta ao tamanho cheio. O boss encolhe menos.
 */
const MARK_YD = 4;
const MARK_MIN = 0.7;
const BOSS_MARK_MIN = 0.85;
/** Adds iguais com os centros mais perto que isto (em raios: os ícones se encostam) viram um ícone só, com o número. */
const STACK_R = 1.8;
/** Marcadores colados saem do lugar no máximo isto (em raios), com um fio até a posição real. */
const SPREAD_MAX = 1.6;
/** Adds iguais mais perto que isto viram um nome só, com "×N" (viewBox). */
const ADD_GROUP_PX = 56;
/** Trecho recente do caminho, desenhado mais forte (ms). */
const TRAIL_RECENT_MS = 3_000;
/** Golpe recém-tomado aparece no mapa por isto (ms). */
const HIT_SHOW_MS = 900;
/** Cast instantâneo (ou o fim de um com tempo) fica na tela por isto (ms). */
const CAST_SHOW_MS = 1_200;
/** Cast com tempo que não terminou no log: mostra por isto (ms). */
const CAST_OPEN_MS = 2_000;
/** Seta da direção do boss no fim do cast (jardas, no máximo em px). */
const FACING_YD = 12;
const FACING_MAX_PX = 70;
/** Últimos casts listados embaixo do mapa. */
const CASTS_MAX = 3;
/** Lista de golpes: os últimos N até o instante. */
const FEED_MAX = 5;
/** Fantasma: contorno (px, centrado no ponto) e quanto ele precisa andar num quarto de segundo para contar como andando (jardas). */
const GHOST_PATH = 'M -6 7 L -6 -1 A 6 6 0 0 1 6 -1 L 6 7 L 4 5 L 2 7 L 0 5 L -2 7 L -4 5 Z';
const GHOST_MOVING_YD = 0.3;
/** Fantasma a até isto (jardas) do fantasma de quem o replay acompanha, no momento, também fica em destaque. */
const GHOST_TOUCH_YD = 4;
/** Orbs: roxo (o que explode) e verde, e o tamanho do orb no chão (jardas). */
const ORB_COLORS = ['#b46cf5', '#4cc38a'];
const ORB_YD = 1.6;
/** Anel em volta de quem carrega um orb (jardas). */
const CARRY_YD = 2.6;
/**
 * Cores das mecânicas no chão e das áreas (na ordem da regra): perigo é sempre quente (laranja, rosa,
 * amarelo, roxo); verde e azul ficam para o que ajuda (defensivos de raid) e vermelho para bosses e
 * acertos.
 */
const GROUND_COLORS = ['#e8904a', '#f472b6', '#d9c05a', '#c084fc', '#fb7185', '#f59e0b', '#e879f9'];
const AREA_COLORS = ['#f472b6', '#e8904a', '#d9c05a', '#c084fc', '#fb7185', '#e879f9'];
const areaColor = (i: number) => AREA_COLORS[i % AREA_COLORS.length];
/** Tempo para o machado desmentido sumir até ficar só o contorno apagado. */
const VACATED_FADE_MS = 600;
/** Linha sem arena conhecida: vai até esta distância do lançador (jardas). */
const LINE_FALLBACK_YD = 60;

/**
 * Fim da linha que sai de `from` na direção de `to`: onde ela sai do chão da arena (a borda mais longe
 * que o raio cruza; o buraco do meio não para a linha), ou a distância padrão sem arena.
 */
function lineEnd(from: [number, number], to: [number, number], floor?: [number, number][]): [number, number] {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const len = Math.hypot(dx, dy) || 1;
  const [ux, uy] = [dx / len, dy / len];
  let best = floor?.length ? 0 : LINE_FALLBACK_YD;
  for (let i = 0; floor && i < floor.length; i++) {
    const [ax, ay] = floor[i];
    const [bx, by] = floor[(i + 1) % floor.length];
    const [ex, ey] = [bx - ax, by - ay];
    const den = ux * ey - uy * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((ax - from[0]) * ey - (ay - from[1]) * ex) / den;
    const u = ((ax - from[0]) * uy - (ay - from[1]) * ux) / den;
    if (t > 0 && u >= 0 && u <= 1) best = Math.max(best, t);
  }
  if (best < len) best = len;
  return [from[0] + ux * best, from[1] + uy * best];
}

/** Clipe na luta inteira: o trecho em volta do instante (ms). */
const CLIP_FULL_BEFORE_MS = 6_000;
const CLIP_FULL_AFTER_MS = 4_000;

/** Quem cortou o cast do add fica escrito ao lado dele por isto (ms). */
const KICK_SHOW_MS = 2_000;

/** O soak fica no mapa até isto depois de cair (ms). */
const SOAK_AFTER_MS = 1500;
/** O defensivo em área aparece e some aos poucos (ms). */
const ZONE_FADE_MS = 400;

/** Defensivo em área no mapa. */
export interface ZoneView {
  t: number;
  end: number;
  spellId: number;
  name: string;
  caster: string;
  casterName: string;
  x: number;
  y: number;
  radius: number;
}

/** Quem tem uma aura no instante (centro de uma área), com quando ela entrou e quando sai. */
export interface AuraHolder {
  guid: string;
  from: number;
  to: number;
}

/** Camadas do mapa que o usuário liga e desliga (as de habilidade do boss ficam em Áreas e No chão). */
type Layer = 'timers' | 'next' | 'fx' | 'cc' | 'gates' | 'kicks' | 'marks';
const LAYERS: Layer[] = ['timers', 'next', 'fx', 'cc', 'gates', 'kicks', 'marks'];
/** Só no replay completo (precisam da luta inteira relida). */
const FULL_ONLY_LAYERS: Layer[] = ['cc', 'gates'];
/** O orb sai do chão até isto (ms) do golpe do frontal e conta como quebrado por ele. */
const ORB_POP_SLACK_MS = 150;
/** Clarão do frontal no golpe (ms). */
const CONE_FLASH_MS = 450;
/** Orb que explode (frontal ou o boss limpando o chão), soak que cai, explosão: o anel que sai (ms). */
const POP_MS = 700;

/** Setas: quanto voltar/avançar (ms); com Shift, o passo maior. */
const KEY_STEP_MS = 1_000;
const KEY_STEP_BIG_MS = 5_000;
const NO_CAM: Cam = { x: 0, y: 0, zoom: 1 };
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 10;
/** Quanto a roda do mouse aproxima por unidade de deltaY. */
const WHEEL_ZOOM = 0.0015;

const inWindow = (u: ReplayUnit, r: ReplayRef) => u.pts.filter(([t]) => t >= r.from && t <= r.to);

/** Item de um filtro do mapa (mecânica no chão, debuff na cabeça). */
export interface MapFilterItem {
  key: string;
  spellId?: number;
  name: string;
  /** cor da marca no mapa (chão) */
  color?: string;
}

/** Uma seção do menu de camadas do mapa (mecânicas no chão, debuffs na cabeça, áreas, detalhes). */
export interface MapFilterSection {
  key: string;
  label: string;
  icon?: ReactNode;
  items: MapFilterItem[];
  hidden: Set<string>;
  onChange: (hidden: Set<string>) => void;
}

/**
 * Menu único do que aparece no mapa, no canto dele: o botão diz quantos itens estão escondidos (só
 * quando há algum); clicar abre as seções, cada uma com atalhos para todos e nenhum.
 */
export function MapLayersMenu({ sections }: { sections: MapFilterSection[] }) {
  const t = useMessages(replayMsg);
  const [open, setOpen] = useState(false);
  const off = sections.reduce((n, s) => n + s.items.filter((i) => s.hidden.has(i.key)).length, 0);
  const toggle = (s: MapFilterSection, key: string) => {
    const next = new Set(s.hidden);
    if (!next.delete(key)) next.add(key);
    s.onChange(next);
  };
  return (
    <span className="map-layers">
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        label={t.mapLayers}
        trigger={
          <button className={`btn sm map-tool ${open ? 'pressed' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)} title={t.mapLayersTitle}>
            <Layers size={14} strokeWidth={1.75} aria-hidden />
            {t.mapLayers}
            {off > 0 && <span className="map-layers-off num">{t.hiddenCount(off)}</span>}
            <ChevronDown size={14} strokeWidth={1.75} aria-hidden />
          </button>
        }
      >
        {sections.map((s) => {
          const on = s.items.filter((i) => !s.hidden.has(i.key)).length;
          return (
            <section key={s.key} className="map-layers-section" aria-label={s.label}>
              <div className="map-filter-head small">
                <span className="map-layers-title">
                  {s.icon}
                  {s.label}
                  <span className="muted num">{t.countOf(on, s.items.length)}</span>
                </span>
                <button className="link small" onClick={() => s.onChange(new Set())}>
                  {t.all}
                </button>
                <button className="link small" onClick={() => s.onChange(new Set(s.items.map((i) => i.key)))}>
                  {t.none}
                </button>
              </div>
              <ul className="plain map-filter-list">
                {s.items.map((i) => {
                  const hidden = s.hidden.has(i.key);
                  return (
                    <li key={i.key}>
                      <button className={`replay-legend-item replay-legend-toggle ${hidden ? 'off' : ''}`} aria-pressed={!hidden} onClick={() => toggle(s, i.key)} title={hidden ? t.showOnMap : t.hideOnMap}>
                        {i.color && <span className="replay-swatch" style={{ background: i.color }} aria-hidden />}
                        {i.spellId != null ? <SpellName spellId={i.spellId} name={i.name} size={16} /> : <span>{i.name}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </Popover>
    </span>
  );
}

/** Velocidade num menu: o botão mostra a atual; clicar abre as opções. */
function SpeedMenu({ speeds, speed, onChange }: { speeds: readonly number[]; speed: number; onChange: (s: number) => void }) {
  const t = useMessages(replayMsg);
  const [open, setOpen] = useState(false);
  return (
    <span className="speed-menu">
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        label={t.speed}
        trigger={
          <button className={`btn sm ghost ${open ? 'pressed' : ''}`} aria-expanded={open} aria-label={t.speedNow(t.speedLabel(speed))} title={t.speed} onClick={() => setOpen(!open)}>
            <span className="num">{t.speedLabel(speed)}</span>
            <ChevronDown size={14} strokeWidth={1.75} aria-hidden />
          </button>
        }
      >
        <ul className="plain speed-menu-list" role="menu" aria-label={t.speed}>
          {speeds.map((s) => (
            <li key={s}>
              <button
                role="menuitemradio"
                aria-checked={speed === s}
                className={`btn sm ghost ${speed === s ? 'pressed' : ''}`}
                onClick={() => {
                  onChange(s);
                  setOpen(false);
                }}
              >
                <span className="num">{t.speedLabel(s)}</span>
              </button>
            </li>
          ))}
        </ul>
      </Popover>
    </span>
  );
}

/** Marcas de chão (world markers), na ordem do /wm: cor e forma de cada uma. */
const WORLD_MARKERS: { color: string; shape: 'square' | 'triangle' | 'diamond' | 'cross' | 'star' | 'circle' | 'moon' | 'skull' }[] = [
  { color: '#3d8bff', shape: 'square' },
  { color: '#43c043', shape: 'triangle' },
  { color: '#b45cff', shape: 'diamond' },
  { color: '#ff4040', shape: 'cross' },
  { color: '#ffd23f', shape: 'star' },
  { color: '#ff9b30', shape: 'circle' },
  { color: '#c8d2dc', shape: 'moon' },
  { color: '#f4f4f4', shape: 'skull' },
];

/** Raio das marcas de chão (viewBox, antes do ajuste à tela). */
const WM_R = 7;

/**
 * Uma marca de chão no mapa: a forma do jogo na cor dela, preenchida e com o mesmo contorno escuro em
 * todas (o X e a lua eram só traço e sumiam no chão).
 */
function WorldMarkerIcon({ marker, x, y, r, title }: { marker: number; x: number; y: number; r: number; title: string }) {
  const m = WORLD_MARKERS[marker];
  if (!m) return null;
  const pts = (list: [number, number][]) => list.map(([px, py]) => `${(x + px).toFixed(1)},${(y + py).toFixed(1)}`).join(' ');
  const star = pts(
    Array.from({ length: 10 }, (_, i) => {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const rr = i % 2 ? r * 0.48 : r * 1.05;
      return [Math.cos(a) * rr, Math.sin(a) * rr + r * 0.08] as [number, number];
    }),
  );
  // X cheio: uma cruz de braços grossos girada 45°
  const [a, w] = [r * 1.05, r * 0.3];
  const cross = pts(
    ([[w, -a], [w, -w], [a, -w], [a, w], [w, w], [w, a], [-w, a], [-w, w], [-a, w], [-a, -w], [-w, -w], [-w, -a]] as [number, number][]).map(([px, py]) => [
      (px - py) * Math.SQRT1_2,
      (px + py) * Math.SQRT1_2,
    ]),
  );
  // lua: o círculo menos outro do mesmo tamanho deslocado para a direita (pontas a 60°)
  const tip = (s: number) => `${(x + r * 0.5).toFixed(1)},${(y + s * r * 0.866).toFixed(1)}`;
  const shape = {
    square: <rect x={x - r * 0.82} y={y - r * 0.82} width={r * 1.64} height={r * 1.64} rx={r * 0.12} />,
    triangle: <polygon points={pts([[0, -r * 1.05], [r * 1.05, r * 0.8], [-r * 1.05, r * 0.8]])} />,
    diamond: <polygon points={pts([[0, -r * 1.1], [r * 0.85, 0], [0, r * 1.1], [-r * 0.85, 0]])} />,
    cross: <polygon points={cross} />,
    star: <polygon points={star} />,
    circle: <circle cx={x} cy={y} r={r * 0.9} />,
    moon: <path d={`M${tip(-1)} A${r},${r} 0 1 0 ${tip(1)} A${r},${r} 0 0 1 ${tip(-1)}Z`} />,
    skull: (
      <g>
        <circle cx={x} cy={y - r * 0.12} r={r * 0.86} />
        <rect x={x - r * 0.45} y={y + r * 0.4} width={r * 0.9} height={r * 0.55} rx={r * 0.1} />
        <circle cx={x - r * 0.32} cy={y - r * 0.18} r={r * 0.22} className="replay-wm-eye" />
        <circle cx={x + r * 0.32} cy={y - r * 0.18} r={r * 0.22} className="replay-wm-eye" />
      </g>
    ),
  }[m.shape];
  return (
    <g className="replay-wm" style={{ fill: m.color }}>
      <title>{title}</title>
      {shape}
    </g>
  );
}

/** Replay das posições em volta de um momento (morte, acerto, falha, encontro). */
export function ReplayView({ data, replay: r, classes, moment, autoplay = true, hp, dies, hits, playback, onSelect, full = false, isDead, badge, overlay, belowMap, aboveDock, extraFilters = [], holders, unitHp, auraStacks, vacated, vanished, zones = [], cc = [], gateways = [], range, initial, frame, bounds, panelsLabel }: Props) {
  const clipCtx = useContext(ClipPullContext);
  const t = useMessages(replayMsg);
  // tempo: o de fora (replay completo) ou o próprio
  const own = usePlayback(r.from, r.to, autoplay ? r.from : r.t, !playback && autoplay);
  const { now, setNow, playing, setPlaying, speed, setSpeed, nowRef } = playback ?? own;
  const [others, setOthers] = useState(initial?.others ?? true);
  // marcas de chão escondidas pela legenda (clique liga e desliga)
  // áreas das habilidades e orbs (replay completo) e nomes embaixo das bolinhas: também ligam e desligam
  const [hiddenAreas, setHiddenAreas] = useState<Set<string>>(prefs.hiddenAreas);
  const [names, setNames] = useState(prefs.showNames);
  const [markersOn, setMarkersOn] = useState(prefs.showMarkers);
  // camadas do mapa que o usuário desligou (contagens, próximo cast, animações, CC, portais, interrupts)
  const [hiddenLayers, setHiddenLayers] = useState<Set<string>>(prefs.hiddenLayers);
  const layer = (k: Layer) => !hiddenLayers.has(k);
  const [wowheadCast, setWowheadCast] = useState<Record<number, number>>({});
  // spells cortados sem tempo de cast medido no log: busca no Wowhead
  useEffect(() => {
    const missing = [...new Set(data.casts.filter((c) => c.interrupted && data.castMs?.[c.spellId] == null).map((c) => c.spellId))];
    let alive = true;
    for (const id of missing) {
      void fetchTooltip(id).then((t) => {
        const ms = castMsOf(t);
        if (alive && ms) setWowheadCast((w) => ({ ...w, [id]: ms }));
      });
    }
    return () => {
      alive = false;
    };
  }, [data]);
  // (vale para todos os replays e fica salvo entre sessões)
  const [hiddenGround, setHiddenGround] = useState<Set<string>>(prefs.hiddenGround);
  // enquadramento: a arena inteira (morte, falha coletiva, luta inteira) ou perto de quem o replay acompanha
  // (na luta inteira: o chão da arena, ou focado em quem está selecionado no trecho do clipe)
  const [wide, setWide] = useState(initial?.wide ?? (full || moment === 'death' || moment === 'failure'));
  const floorId = useId().replace(/:/g, '');
  // arrastar move o mapa, a roda dá zoom; duplo clique (ou trocar o enquadramento) volta
  const [cam, setCam] = useState<Cam>(initial?.cam ?? NO_CAM);
  // trecho do clipe escolhido pelo usuário (null = o padrão, em volta do instante)
  const [clipRange, setClipRange] = useState<[number, number] | null>(null);
  // o que o enquadramento cobre: o trecho do clipe (no clipe e, na luta inteira focada, na tela) ou o replay
  const frameWin = frame ?? (full && !wide ? clipRange : null);
  const [dragging, setDragging] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  const dragFrom = useRef<{ x: number; y: number } | null>(null);
  // onde o arrasto começou (pouco movimento = clique, que seleciona um player)
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  // teclado: o replay em foco (abre focado e ganha foco ao clicar no mapa)
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
  }, []);

  const view = useMemo(() => {
    const fr: ReplayRef = frameWin ? { ...r, from: frameWin[0], to: frameWin[1] } : r;
    const units = [...data.units.values()];
    const players = units.filter((u) => u.kind === 'player' && inWindow(u, r).length > 0);
    const focus = r.focus.map((g) => data.units.get(g)).filter((u): u is ReplayUnit => !!u && inWindow(u, r).length > 0);
    // unidades que são áreas (ex.: os machados) não viram losango de boss: aparecem como área
    const areaNpcs = new Set(data.areas.map((a) => a.npc).filter((n): n is number => n != null));
    const isAreaUnit = (u: ReplayUnit) => areaNpcs.size > 0 && areaNpcs.has(npcOf(u.guid) ?? -1);
    // unidade da área que continua desenhada como sempre (o boss com o círculo em volta)
    const keepNpcs = new Set(data.areas.filter((a) => a.keepUnit && a.npc != null).map((a) => a.npc!));
    const enemies = units.filter((u) => u.kind === 'enemy' && (!isAreaUnit(u) || keepNpcs.has(npcOf(u.guid) ?? -1)) && inWindow(u, r).length > 0);
    const areaUnits = units.filter((u) => u.kind === 'enemy' && isAreaUnit(u) && inWindow(u, r).length > 0);
    // fantasmas (caminho simulado) que aparecem no replay, os que mais andaram primeiro
    const ghosts = units.filter((u) => u.kind === 'ghost' && inWindow(u, r).length > 0).sort((a, b) => movedUntil(b, r.to) - movedUntil(a, r.to));
    // área: o caminho de quem o replay acompanha (ou de todo mundo, numa falha coletiva) e os bosses perto
    const core = focus.length ? focus : players;
    const xs: number[] = [];
    const ys: number[] = [];
    for (const u of core) {
      for (const [, x, y] of inWindow(u, fr)) {
        xs.push(x);
        ys.push(y);
      }
    }
    // em destaque: os fantasmas de quem o replay acompanha e os que encostaram neles no momento
    const mine = ghosts.filter((g) => g.owner && focus.some((u) => u.guid === g.owner));
    const keyGhosts = new Set(mine.map((g) => g.guid));
    for (const g of ghosts) {
      const p = posAt(g, r.t);
      const touching = (m: ReplayUnit) => {
        const q = posAt(m, r.t);
        return !!p && !!q && Math.hypot(p[0] - q[0], p[1] - q[1]) <= GHOST_TOUCH_YD;
      };
      if (mine.some(touching)) keyGhosts.add(g.guid);
    }
    // e entram na área
    for (const g of ghosts.filter((g) => keyGhosts.has(g.guid))) {
      for (const [, x, y] of inWindow(g, fr)) {
        xs.push(x);
        ys.push(y);
      }
    }
    // o trecho sem ninguém andando (fora do replay): enquadra pelo replay inteiro
    if (xs.length === 0 && fr !== r) {
      for (const u of core) {
        for (const [, x, y] of inWindow(u, r)) {
          xs.push(x);
          ys.push(y);
        }
      }
    }
    if (xs.length === 0) return null;
    const box = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    for (const e of enemies) {
      const p = posAt(e, r.t);
      if (!p) continue;
      const dx = Math.max(box[0] - p[0], 0, p[0] - box[1]);
      const dy = Math.max(box[2] - p[1], 0, p[1] - box[3]);
      if (Math.hypot(dx, dy) <= ENEMY_NEAR_YD) {
        xs.push(p[0]);
        ys.push(p[1]);
      }
    }
    const arena = data.arena;
    const useArena = wide && !!arena && arena.cells.length > 0;
    let cx: number, cy: number, reachX: number, reachY: number;
    // luta inteira com a arena conhecida: a arena toda (o chão da imagem); focada, quem está selecionado
    const fl = full && wide ? data.map?.floor : undefined;
    if (fl && fl.length) {
      const [x0, x1] = [Math.min(...fl.map((q) => q[0])), Math.max(...fl.map((q) => q[0]))];
      const [y0, y1] = [Math.min(...fl.map((q) => q[1])), Math.max(...fl.map((q) => q[1]))];
      cx = (x0 + x1) / 2;
      cy = (y0 + y1) / 2;
      reachX = (x1 - x0) / 2 + MAP_PAD_YD;
      reachY = (y1 - y0) / 2 + MAP_PAD_YD;
    } else if (useArena) {
      // vista aberta: onde a raid (e os bosses e fantasmas) esteve durante o replay, não a sala toda do pull
      // (sem os poucos que ficaram longe de todo mundo; quem o replay acompanha, os bosses e os fantasmas em destaque sempre entram)
      const rx: number[] = [];
      const ry: number[] = [];
      for (const u of players) {
        for (const [, x, y] of inWindow(u, fr)) {
          rx.push(x);
          ry.push(y);
        }
      }
      const cut = (v: number[]) => {
        const s = [...v].sort((a, b) => a - b);
        return [s[Math.floor((s.length - 1) * WIDE_TRIM)], s[Math.ceil((s.length - 1) * (1 - WIDE_TRIM))]];
      };
      const [px0, px1] = cut(rx);
      const [py0, py1] = cut(ry);
      const ax = [px0, px1];
      const ay = [py0, py1];
      for (const u of [...focus, ...ghosts.filter((g) => keyGhosts.has(g.guid))]) {
        for (const [, x, y] of inWindow(u, fr)) {
          ax.push(x);
          ay.push(y);
        }
      }
      for (const e of enemies) {
        const p = posAt(e, r.t);
        if (p) {
          ax.push(p[0]);
          ay.push(p[1]);
        }
      }
      const [x0, x1, y0, y1] = [Math.min(...ax), Math.max(...ax), Math.min(...ay), Math.max(...ay)];
      cx = (x0 + x1) / 2;
      cy = (y0 + y1) / 2;
      reachX = Math.max(MIN_SPAN / 2, (x1 - x0) / 2 + ARENA_PAD_YD);
      reachY = Math.max(MIN_SPAN / 2, (y1 - y0) / 2 + ARENA_PAD_YD);
    } else {
      cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      reachX = Math.max(MIN_SPAN / 2, (Math.max(...xs) - Math.min(...xs)) / 2) * 1.1;
      reachY = Math.max(MIN_SPAN / 2, (Math.max(...ys) - Math.min(...ys)) / 2) * 1.1;
    }
    // a mesma escala nos dois eixos: o lado que mais precisa manda
    if (wide && !full) for (const blast of data.blasts ?? []) {
      if (blast.from > fr.to || blast.at + 1000 < fr.from) continue;
      reachX = Math.max(reachX, Math.abs(blast.x - cx) + blast.radius + 2);
      reachY = Math.max(reachY, Math.abs(blast.y - cy) + blast.radius + 2);
    }
    if (bounds) {
      cx = (bounds[0] + bounds[1]) / 2;
      cy = (bounds[2] + bounds[3]) / 2;
      reachX = Math.max(1, (bounds[1] - bounds[0]) / 2);
      reachY = Math.max(1, (bounds[3] - bounds[2]) / 2);
    }
    // replay completo com a arena conhecida: o mapa tem a proporção do chão (a imagem do raidplan sobra muito
    // nas laterais); o mesmo em qualquer enquadramento, para o mapa não mudar de tamanho ao aproximar
    const floorBox = full && data.map?.floor.length ? data.map.floor : null;
    const H = floorBox
      ? Math.round(
          Math.min(W, Math.max(H_DEFAULT, (W * (Math.max(...floorBox.map((q) => q[1])) - Math.min(...floorBox.map((q) => q[1])) + 2 * MAP_PAD_YD)) / (Math.max(...floorBox.map((q) => q[0])) - Math.min(...floorBox.map((q) => q[0])) + 2 * MAP_PAD_YD))),
        )
      : H_DEFAULT;
    const scale = Math.min((W / 2 - PAD) / reachX, (H / 2 - PAD) / reachY) * cam.zoom;
    cx += cam.x;
    cy += cam.y;
    const sx = (x: number) => W / 2 + (x - cx) * scale;
    const sy = (y: number) => H / 2 - (y - cy) * scale;
    const stacks = new Map((r.stacks ?? []).map((s) => [s.guid, s.pts] as const));
    // marcas no chão que podem aparecer no replay, e as mecânicas delas (legenda)
    const ground = data.ground.filter((g) => g.t <= r.to && g.t + (data.groundKinds[g.kind]?.lingerMs ?? 0) >= r.from);
    const groundKinds = [...new Set(ground.map((g) => g.kind))].sort((a, b) => a - b);
    const casts = data.casts.filter((c) => (c.end ?? c.t) + CAST_SHOW_MS >= r.from && c.t <= r.to);
    const castsByGuid = new Map<string, typeof casts>();
    const kicksByGuid = new Map<string, typeof casts>();
    for (const c of casts) {
      let list = castsByGuid.get(c.guid);
      if (!list) {
        list = [];
        castsByGuid.set(c.guid, list);
      }
      list.push(c);
      if (c.interrupted && c.interruptedBy && c.end != null) {
        let klist = kicksByGuid.get(c.guid);
        if (!klist) {
          klist = [];
          kicksByGuid.set(c.guid, klist);
        }
        klist.push(c);
      }
    }
    const casters = enemies.filter((e) => castsByGuid.has(e.guid));
    // grade de GRID_YD presa ao mundo (a mesma em todos os replays)
    const wx0 = cx - (W / 2) / scale;
    const wx1 = cx + (W / 2) / scale;
    const wy0 = cy - (H / 2) / scale;
    const wy1 = cy + (H / 2) / scale;
    const gridX: number[] = [];
    const gridY: number[] = [];
    for (let g = Math.ceil(wx0 / GRID_YD) * GRID_YD; g <= wx1; g += GRID_YD) gridX.push(sx(g));
    for (let g = Math.ceil(wy0 / GRID_YD) * GRID_YD; g <= wy1; g += GRID_YD) gridY.push(sy(g));
    return { H, cx, cy, players, focus, enemies, areaUnits, ghosts, keyGhosts, sx, sy, scale, stacks, ground, groundKinds, gridX, gridY, floor: arena && arena.cells.length ? arena : null, map: data.map, casts, castsByGuid, kicksByGuid, casters };
  }, [data, r, wide, cam, full, frameWin?.[0], frameWin?.[1], bounds]);
  const viewRef = useRef(view);
  viewRef.current = view;
  // texto do mapa em tamanho fixo na tela: o SVG encolhe com a janela, os nomes não (--tk no CSS)
  const [tk, setTk] = useState(1);
  const viewH = view?.H;
  useEffect(() => {
    const el = svgRef.current;
    if (!el || !viewH || typeof ResizeObserver === 'undefined') return;
    const fit = () => {
      const b = el.getBoundingClientRect();
      const k = Math.min(b.width / W, b.height / viewH);
      if (k > 0) setTk(Math.min(TEXT_K_MAX, Math.max(TEXT_K_MIN, 1 / k)));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewH]);

  // ponto da tela em coordenadas do mapa (viewBox)
  const toMap = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    const m = svg?.getScreenCTM();
    if (!svg || !m) return null;
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const q = pt.matrixTransform(m.inverse());
    return { x: q.x, y: q.y };
  };

  // roda: zoom em volta do ponto sob o cursor (listener próprio: o do React é passivo e não segura a rolagem da página)
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (ev: WheelEvent) => {
      const v = viewRef.current;
      const m = toMap(ev.clientX, ev.clientY);
      if (!v || !m) return;
      ev.preventDefault();
      setCam((c) => {
        const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, c.zoom * Math.exp(-ev.deltaY * WHEEL_ZOOM)));
        const s2 = (v.scale / c.zoom) * zoom;
        const wx = v.cx + (m.x - W / 2) / v.scale;
        const wy = v.cy - (m.y - v.H / 2) / v.scale;
        return { zoom, x: c.x + (wx - (m.x - W / 2) / s2 - v.cx), y: c.y + (wy + (m.y - v.H / 2) / s2 - v.cy) };
      });
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [view === null]);

  const contours = useMemo(() => groundContours(data, now), [data, now]);
  // quando os orbs explodem: no golpe de um frontal e quando o boss limpa o chão (o orb que sai do chão
  // num desses instantes explodiu; pego não)
  const orbPops = useMemo(() => [...data.casts.filter((c) => c.cone && !c.interrupted).map((c) => c.end ?? c.t), ...(data.orbs?.clears ?? [])], [data]);
  // o add nasce castando, mas o log só dá a posição quando alguém bate nele: até lá, fica na primeira
  // posição conhecida desde o primeiro cast
  const firstCast = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of data.casts) if (!m.has(c.guid)) m.set(c.guid, c.t);
    return m;
  }, [data.casts]);
  const castMetaByGuid = useMemo(() => {
    const m = new Map<string, { sorted: boolean; maxSpan: number }>();
    if (!view) return m;
    for (const [guid, list] of view.castsByGuid) {
      let sorted = true;
      let prevT = -Infinity;
      let maxSpan = 0;
      for (const c of list) {
        if (c.t < prevT) sorted = false;
        prevT = c.t;
        const base = data.castMs?.[c.spellId] ?? wowheadCast[c.spellId];
        const dur = base == null ? undefined : base * (1 + (c.slowPct ?? 0) / 100);
        const end = c.end ?? (c.facing == null ? c.t + (dur ?? CAST_OPEN_MS) : c.t);
        const span = end - c.t;
        if (span > maxSpan) maxSpan = span;
      }
      m.set(guid, { sorted, maxSpan });
    }
    return m;
  }, [view, data.castMs, wowheadCast]);
  // Static SVG layers (rebuilt only when camera/window/arena changes, never on 33ms `now` ticks)
  const staticSvgLayers = useMemo(() => {
    if (!view) return null;
    const { H: vh, sx: vsx, sy: vsy, scale: vscale, gridX: vgx, gridY: vgy, floor: vfloor, map: vmap } = view;
    const defs = (
      <defs>
        {vmap && (() => {
          // a imagem só em volta do chão (o raidplan desenha muito além da plataforma)
          const fx = vmap.floor.map((q) => q[0]);
          const fy = vmap.floor.map((q) => q[1]);
          const [x0, x1, y0, y1] = [Math.min(...fx) - IMAGE_PAD_YD, Math.max(...fx) + IMAGE_PAD_YD, Math.min(...fy) - IMAGE_PAD_YD, Math.max(...fy) + IMAGE_PAD_YD];
          return (
            <clipPath id={floorId + '-image'}>
              <rect x={vsx(x0)} y={vsy(y1)} width={(x1 - x0) * vscale} height={(y1 - y0) * vscale} rx={6} />
            </clipPath>
          );
        })()}
        {vmap && <clipPath id={floorId + '-pools'}><path d={[vmap.floor, ...vmap.holes].map((poly) => 'M' + poly.map(([x, y]) => vsx(x) + ',' + vsy(y)).join('L') + 'Z').join(' ')} clipRule="evenodd" /></clipPath>}
        <marker id={`${floorId}-arrow`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" className="replay-facing-head" />
        </marker>
      </defs>
    );
    const mapLayer = vmap ? (
      <g className="replay-map">
        {/* fundo da arena (raidplan.io) alinhado com o log; fora do chão andável, escurecido */}
        {vmap.image && (
          // o recorte fica no grupo: no <image> ele giraria junto com a imagem
          <g clipPath={`url(#${floorId}-image)`}>
            <image
              href={vmap.image}
              x={vsx(vmap.x0)}
              y={vsy(vmap.y0)}
              width={vmap.w * vscale}
              height={vmap.h * vscale}
              preserveAspectRatio="none"
              className="replay-map-image"
              transform={vmap.rotate ? `rotate(${vmap.rotate} ${vsx(vmap.x0)} ${vsy(vmap.y0)})` : undefined}
            />
          </g>
        )}
        <path d={`M-9999,-9999H9999V9999H-9999Z ${[vmap.floor, ...vmap.holes].map((poly) => `M${poly.map(([x, y]) => `${vsx(x).toFixed(1)},${vsy(y).toFixed(1)}`).join("L")}Z`).join(" ")}`} fillRule="evenodd" className="replay-map-out" />
        <path d={[vmap.floor, ...vmap.holes].map((poly) => `M${poly.map(([x, y]) => `${vsx(x).toFixed(1)},${vsy(y).toFixed(1)}`).join("L")}Z`).join(" ")} className="replay-map-edge" />
      </g>
    ) : null;
    const floorLayer = vfloor && !vmap ? (
      <>
        <defs>
          {/* borra as células e corta o alfa: um chão contínuo com a borda limpa */}
          <filter id={floorId} x="-10%" y="-10%" width="120%" height="120%">
            <feGaussianBlur stdDeviation={Math.max(1.5, vfloor.cellYd * vscale * 0.75)} />
            <feColorMatrix type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7" />
          </filter>
        </defs>
        <g filter={`url(#${floorId})`} className="replay-floor">
          {vfloor.cells.map(([c, l]) => (
            <rect key={`${c},${l}`} x={vsx(c * vfloor.cellYd) - 0.5} y={vsy((l + 1) * vfloor.cellYd) - 0.5} width={vfloor.cellYd * vscale + 1} height={vfloor.cellYd * vscale + 1} />
          ))}
        </g>
      </>
    ) : null;
    const gridLayer = (
      <g className="replay-grid">
        {vgx.map((x) => (
          <line key={`x${x}`} x1={x} y1={0} x2={x} y2={vh} />
        ))}
        {vgy.map((y) => (
          <line key={`y${y}`} x1={0} y1={y} x2={W} y2={y} />
        ))}
      </g>
    );
    return { defs, mapLayer, floorLayer, gridLayer };
  }, [view, floorId]);
  const contourLayer = useMemo(() => {
    if (!view || contours.length === 0) return null;
    const { sx: vsx, sy: vsy, scale: vscale, map: vmap, groundKinds: vgk } = view;
    return contours.map((contour) => {
      const kind = data.groundKinds[contour.kind];
      if (hiddenGround.has(kind.key)) return null;
      const size = contour.cellYd;
      const fill = contour.cells.map(([x, y]) => 'M' + vsx(x * size) + ',' + vsy(y * size) + 'h' + size * vscale + 'v' + -size * vscale + 'h' + -size * vscale + 'Z').join(' ');
      const outline = contour.edges.map(([x, y, nextX, nextY]) => 'M' + vsx(x * size) + ',' + vsy(y * size) + 'L' + vsx(nextX * size) + ',' + vsy(nextY * size)).join(' ');
      const gc = GROUND_COLORS[vgk.indexOf(contour.kind) % GROUND_COLORS.length];
      return <g key={kind.key} className="replay-pool" style={{ color: gc }} clipPath={vmap ? 'url(#' + floorId + '-pools)' : undefined}>
        <title>{t.estimatedArea(kind.name)}</title>
        <path d={fill} className="replay-pool-fill" />
        <path d={outline} className="replay-pool-outline" />
      </g>;
    });
  }, [contours, view, data.groundKinds, hiddenGround, floorId, t]);
  if (!view || view.players.length === 0) return <p className="muted small">{t.noPositions}</p>;
  const { H, players, focus, enemies, areaUnits, ghosts, keyGhosts, sx, sy, scale, stacks, ground, groundKinds, map, casts, castsByGuid, kicksByGuid, casters } = view;
  // cast de cada boss no instante: o que está castando, ou o que acabou de terminar
  // tempo de cast do spell: medido nos casts que terminam no log; sem nenhum (todo cast cortado), o do
  // tooltip do Wowhead ("10 sec cast")
  // com Curse of Tongues (e parecidos) no lançador, o cast demora mais
  const castDur = (c: (typeof casts)[number]) => {
    const base = data.castMs?.[c.spellId] ?? wowheadCast[c.spellId];
    return base == null ? undefined : base * (1 + (c.slowPct ?? 0) / 100);
  };
  const castEnd = (c: (typeof casts)[number]) => c.end ?? (c.facing == null ? c.t + (castDur(c) ?? CAST_OPEN_MS) : c.t);
  // o cast com tempo vale mais que um instantâneo no mesmo momento (o add solta um instantâneo ao ser
  // cortado, e a barra cortada sumia atrás dele)
  const castNowCache = new Map<string, (typeof casts)[number] | null>();
  const castNow = (guid: string): (typeof casts)[number] | undefined => {
    const hit = castNowCache.get(guid);
    if (hit !== undefined) return hit ?? undefined;
    const list = castsByGuid.get(guid);
    if (!list || list.length === 0) {
      castNowCache.set(guid, null);
      return undefined;
    }
    const meta = castMetaByGuid.get(guid);
    let found: (typeof casts)[number] | undefined;
    let fallback: (typeof casts)[number] | undefined;
    if (meta?.sorted) {
      let lo = 0;
      let hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid].t <= now) lo = mid + 1;
        else hi = mid;
      }
      const minT = now - meta.maxSpan - CAST_SHOW_MS - 1;
      for (let i = lo - 1; i >= 0; i--) {
        const c = list[i];
        if (c.t < minT) break;
        const end = castEnd(c);
        if (now > end + CAST_SHOW_MS) continue;
        if (end > c.t) {
          found = c;
          break;
        }
        if (!fallback) fallback = c;
      }
    } else {
      for (let i = list.length - 1; i >= 0; i--) {
        const c = list[i];
        if (now < c.t) continue;
        const end = castEnd(c);
        if (now > end + CAST_SHOW_MS) continue;
        if (end > c.t) {
          found = c;
          break;
        }
        if (!fallback) fallback = c;
      }
    }
    const res = found ?? fallback;
    castNowCache.set(guid, res ?? null);
    return res;
  };
  const enemyPos = (u: ReplayUnit, t: number) => {
    const p = posAt(u, t);
    if (p || !u.pts.length) return p;
    const born = firstCast.get(u.guid);
    return born != null && t >= born && t < u.pts[0][0] ? ([u.pts[0][1], u.pts[0][2]] as [number, number]) : null;
  };
  const recentCasts: typeof casts = [];
  for (let i = casts.length - 1; i >= 0 && recentCasts.length < CASTS_MAX; i--) {
    if (casts[i].t <= now) recentCasts.push(casts[i]);
  }
  const bossName = (guid: string) => data.units.get(guid)?.name ?? '';
  const span = Math.max(1, r.to - r.from);
  const pctOf = (tt: number) => Math.min(100, Math.max(0, ((tt - r.from) / span) * 100));
  const dot = wide ? 4.5 : 6;
  const focusDot = wide ? 7.5 : 9;
  const scaleBarPx = GRID_YD * scale;
  const groundColor = (kind: number) => GROUND_COLORS[groundKinds.indexOf(kind) % GROUND_COLORS.length];
  const shownHits = (hits ?? []).filter((h) => h.t >= r.from && h.t <= now);
  const feed = shownHits.filter((h) => h.big || h.cause).slice(-FEED_MAX).reverse();
  const focusSet = new Set(focus.map((u) => u.guid));
  const color = (guid: string) => classColor(classes.get(guid));
  const stackLabel = (n: number | null) => (n == null ? '' : n === 0 ? '✓' : n < 0 ? '?' : String(n));
  const fp = focus.map((u) => posAt(u, now));
  const after = now >= r.t;
  const clockMs = Math.round((now - r.t) / 100) * 100;
  const momentName = t.moment[moment];
  const clock = full ? mmss(now) : moment === 'touch' || moment === 'hit' ? t.clockMasc(clockMs, momentName) : t.clock(clockMs, momentName);
  const deadNow = (guid: string) => !!isDead?.(guid, now);
  const onKey = (ev: React.KeyboardEvent<HTMLDivElement>) => {
    const el = ev.target as HTMLElement;
    const range = el instanceof HTMLInputElement && el.type === 'range';
    // espaço num botão ou caixa de seleção é o clique dele
    if (ev.key === ' ' && !range && (el.tagName === 'BUTTON' || el.tagName === 'INPUT')) return;
    if (ev.key === ' ') {
      ev.preventDefault();
      if (now >= r.to) restart();
      else setPlaying(!playing);
    } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      ev.preventDefault();
      const step = (ev.shiftKey ? KEY_STEP_BIG_MS : KEY_STEP_MS) * (full ? 5 : 1) * (ev.key === 'ArrowLeft' ? -1 : 1);
      const next = Math.min(r.to, Math.max(r.from, nowRef.current + step));
      nowRef.current = next;
      setNow(next);
    }
  };
  const restart = () => {
    setNow(r.from);
    setPlaying(true);
  };
  // um acompanhado: distância até o boss mais perto
  const near =
    fp.length === 1 && fp[0]
      ? enemies
          .map((e) => ({ e, p: posAt(e, now) }))
          .filter((x): x is { e: ReplayUnit; p: [number, number] } => !!x.p)
          .map((x) => ({ ...x, d: Math.hypot(x.p[0] - fp[0]![0], x.p[1] - fp[0]![1]) }))
          .sort((a, b) => a.d - b.d)[0]
      : undefined;
  const gap = fp.length === 2 && fp[0] && fp[1] ? Math.hypot(fp[0][0] - fp[1][0], fp[0][1] - fp[1][1]) : null;
  // fantasmas: os dos outros somem com "Mostrar os outros" desligado; os em destaque por cima
  const shownGhosts = ghosts.filter((g) => others || !focus.length || keyGhosts.has(g.guid));
  const ghostLayer = [...shownGhosts].sort((a, b) => Number(keyGhosts.has(a.guid)) - Number(keyGhosts.has(b.guid)));
  const ghostMoving = (g: ReplayUnit) => {
    const a = posAt(g, now);
    const b = posAt(g, now - 250);
    return !!a && !!b && Math.hypot(a[0] - b[0], a[1] - b[1]) >= GHOST_MOVING_YD;
  };
  const ghostOwner = (g: ReplayUnit) => shortName(data.units.get(g.owner ?? '')?.name ?? '');
  const hpNow = hp ? valueAt(hp, now) : null;

  // ---- rótulos: nomes, adds e uma etiqueta por mecânica, sem um em cima do outro ----
  // boss da luta (a lista do pull); sem ela (análise antiga), todo inimigo sem ícone próprio
  const isBoss = (guid: string) => {
    const n = npcOf(guid) ?? -1;
    return data.bossNpcs ? data.bossNpcs.has(n) : !data.unitLooks?.get(n)?.icon;
  };
  const fsName = NAME_PX * tk;
  // marcadores de boss, add e marca de chão crescem com o texto, mas menos (o mapa já é denso)
  const ik = Math.min(tk, ICON_K_MAX);
  // tamanho dos marcadores pelo zoom: no mapa aberto encolhem até MARK_YD jardas; com zoom, tamanho cheio
  const mz = Math.min(1, Math.max(MARK_MIN, (MARK_YD * scale) / (2 * ADD_R * ik)));
  const bossR = BOSS_R * ik * Math.max(mz, BOSS_MARK_MIN);
  const addR = ADD_R * ik * mz;
  const enemyDotR = ENEMY_DOT_R * mz;
  const fsBoss = BOSS_NAME_PX * tk;
  const lineOf = (fs: number) => fs * 1.25;
  // quem tem cada área agora (orb, bomba): o centro e quanto falta
  const areaNow = data.areas.map((a, ai) => {
    const centers: [string, [number, number], Countdown | null][] = [];
    if (hiddenAreas.has(a.key)) return { a, ai, centers };
    if (a.npc != null) {
      for (const u of areaUnits) if (npcOf(u.guid) === a.npc && !vanished?.(u.guid, now)) { const q = posAt(u, now); if (q) centers.push([u.guid, q, null]); }
    } else if (a.aura != null && holders) {
      for (const h of holders(a.aura, now)) { const u = data.units.get(h.guid); const q = u && posAt(u, now); if (q) centers.push([h.guid, q, countdown(h.from, h.to, now)]); }
    }
    return { a, ai, centers };
  });
  // a contagem da mecânica uma vez só ("Gloombomb ×5 · 2,5s"), em cima de quem tem; em cada um, só o arco
  const pills = layer('timers')
    ? areaNow.flatMap(({ a, ai, centers }) => {
        const cds = centers.flatMap(([, q, cd]) => (cd ? [{ q, cd }] : []));
        if (!cds.length) return [];
        const soon = cds.reduce((m, c) => (c.cd.leftMs < m.cd.leftMs ? c : m));
        const fs = PILL_PX * tk;
        const text = `${a.name}${cds.length > 1 ? ` ×${cds.length}` : ''} · ${t.secs(soon.cd.leftMs)}`;
        const icon = a.spellId != null ? fs * 1.35 : 0;
        const w = textWidth(text, fs) + icon + fs * 1.3;
        const h = fs * 1.85;
        const mid = cds.reduce((s, c) => s + sx(c.q[0]), 0) / cds.length;
        const top = Math.min(...cds.map((c) => sy(c.q[1]) - a.radius * scale));
        const x0 = Math.min(W - w - 2, Math.max(2, mid - w / 2));
        const y0 = Math.max(2, top - h - 4 * tk);
        return [{ key: a.key, spellId: a.spellId, name: a.name, color: areaColor(ai), text, fs, icon, box: { x0, y0, x1: x0 + w, y1: y0 + h } }];
      })
    : [];
  // duas mecânicas no mesmo lugar: a de baixo desce até não cobrir a de cima
  for (let i = 1; i < pills.length; i++)
    for (let guard = 0; guard < pills.length && pills.slice(0, i).some((o) => overlaps(o.box, pills[i].box)); guard++) {
      const b = pills[i].box;
      const dy = Math.max(...pills.slice(0, i).filter((o) => overlaps(o.box, b)).map((o) => o.box.y1)) + 3 * tk - b.y0;
      pills[i].box = { ...b, y0: b.y0 + dy, y1: b.y1 + dy };
    }
  const blocked: (LabelBox & { owner?: string })[] = pills.map((p) => p.box);
  const reqs: LabelReq[] = [];
  const around = (x: number, y: number, rr: number, owner?: string) => ({ x0: x - rr, y0: y - rr, x1: x + rr, y1: y + rr, owner });
  const shownPlayers = players.filter((u) => !focusSet.has(u.guid) && (others || !focus.length));
  for (const u of shownPlayers) {
    const p = posAt(u, now);
    if (!p) continue;
    // os nomes dos inimigos evitam cobrir as bolinhas dos players
    blocked.push(around(sx(p[0]), sy(p[1]), dot, u.guid));
  }
  // marcas de chão do grupo: nenhum nome por cima
  if (markersOn) for (const m of data.markers) if (now >= m.from && (m.to == null || now < m.to)) blocked.push(around(sx(m.x), sy(m.y), WM_R * ik));
  // a área de quem o replay acompanha fica livre: ali vão o nome, a vida e os golpes
  for (const p of fp) if (p) blocked.push({ x0: sx(p[0]) - 42 * tk, y0: sy(p[1]) - focusDot - 18 * tk, x1: sx(p[0]) + 42 * tk, y1: sy(p[1]) + focusDot + 26 * tk });
  // marcadores dos inimigos: adds iguais empilhados viram um ícone só, com o número; marcadores diferentes
  // colados saem um pouco do lugar (o boss quase não anda), com um fio até onde estão de verdade
  const markR = (e: ReplayUnit) => (isBoss(e.guid) ? bossR : data.unitLooks?.get(npcOf(e.guid) ?? -1)?.icon ? addR : enemyDotR);
  const markAt = new Map<string, { x: number; y: number; tx: number; ty: number; rep: string; members: string[] }>();
  {
    const byKind = new Map<string, { guid: string; x: number; y: number; r: number }[]>();
    for (const e of enemies) {
      const p = enemyPos(e, now);
      if (!p) continue;
      const k = isBoss(e.guid) ? e.guid : `a:${e.name}`;
      byKind.set(k, [...(byKind.get(k) ?? []), { guid: e.guid, x: sx(p[0]), y: sy(p[1]), r: markR(e) }]);
    }
    const marks: MarkerReq[] = [];
    const stackOf = new Map<string, { x: number; y: number; members: string[] }>();
    for (const list of byKind.values())
      for (const g of clusterPoints(list, list[0].r * STACK_R)) {
        // quem representa o monte: quem está castando (o cast aparece), senão o primeiro
        const rep = (g.members.find((m) => castNow(m.guid)) ?? g.members[0]).guid;
        stackOf.set(rep, { x: g.x, y: g.y, members: g.members.map((m) => m.guid) });
        marks.push({ key: rep, x: g.x, y: g.y, r: g.members[0].r, weight: isBoss(rep) ? 6 : 1 });
      }
    const spread = spreadMarkers(marks, 2 * ik, SPREAD_MAX);
    for (const [rep, s] of stackOf) {
      const d = spread.get(rep)!;
      for (const m of s.members) markAt.set(m, { x: d.x, y: d.y, tx: s.x, ty: s.y, rep, members: s.members });
    }
  }
  // bosses: o nome sempre, numa pílula (sem ele, dois bosses são iguais); adds: um nome por grupo, se couber;
  // iguais lado a lado viram um nome só com "×N"
  const enemyKey = new Map<string, string>();
  const enemyText = new Map<string, string>();
  const byName = new Map<string, { guid: string; x: number; y: number }[]>();
  for (const e of enemies) {
    const m = markAt.get(e.guid);
    if (!m) continue;
    const k = `${isBoss(e.guid) ? 'e' : 'a'}:${e.name}`;
    byName.set(k, [...(byName.get(k) ?? []), { guid: e.guid, x: m.x, y: m.y }]);
  }
  for (const [k, list] of byName)
    clusterPoints(list, ADD_GROUP_PX).forEach((g, i) => {
      const boss = k.startsWith('e:');
      const key = `${k}:${i}`;
      const rr = boss ? bossR : addR;
      const spread = Math.max(...g.members.map((m) => Math.hypot(m.x - g.x, m.y - g.y)));
      for (const m of g.members) {
        enemyKey.set(m.guid, key);
        blocked.push(around(m.x, m.y, rr, key));
        // o canto do ícone e da barra do cast (em cima, à direita do marcador) fica livre
        if (boss) blocked.push({ x0: m.x + rr, y0: m.y - 8 - 18 * ik, x1: m.x + rr + 32 * ik, y1: m.y });
      }
      const text = g.members.length > 1 ? `${k.slice(2)} ×${g.members.length}` : k.slice(2);
      enemyText.set(key, text);
      reqs.push(
        boss
          ? { key, x: g.x, y: g.y, r: spread + rr, w: textWidth(text, fsBoss) + fsBoss * 1.2, h: fsBoss * 1.7, prio: 0, force: true }
          : { key, x: g.x, y: g.y, r: spread + rr, w: textWidth(text, fsName), h: lineOf(fsName), prio: 3 },
      );
    });
  const labels = placeLabels(reqs, blocked, 2 * tk);
  const enemyNamed = (guid: string) => {
    const k = enemyKey.get(guid);
    return !!k && labels.placed.has(k);
  };
  /** Trecho padrão do clipe: em volta do instante (luta inteira) ou o replay do momento. */
  const defaultClipRange = (): [number, number] =>
    full ? [Math.max(r.from, now - CLIP_FULL_BEFORE_MS), Math.min(r.to, now + CLIP_FULL_AFTER_MS)] : clipSpan(r, r.t);
  /** A raid toda ou focado (na luta inteira, focado enquadra o trecho do clipe). */
  const toggleWide = () => {
    if (full && wide && !clipRange) setClipRange(defaultClipRange());
    setWide(!wide);
    setCam(NO_CAM);
  };
  // luta inteira: centraliza (e aproxima) a câmera em quem está selecionado, no instante
  const centerOnFocus = () => {
    const p = fp[0];
    if (!p) return;
    setCam((c) => ({ zoom: Math.max(c.zoom, FOCUS_ZOOM), x: c.x + p[0] - view.cx, y: c.y + p[1] - view.cy }));
  };

  // clipe, enquadramento, velocidade e a legenda: ao lado do slider; no replay completo (com a linha do tempo
  // embaixo), na barra de ferramentas, para o slider e as faixas terem a largura toda
  const rightControls = (
    <span className="replay-right">
    {clipCtx && (
      <ClipButton
        pull={clipCtx.pull}
        title={clipCtx.title}
        moment={([from]) => {
          const death = dies ? clipCtx.pull.deaths.find((d) => d.guid === dies && d.replay?.t === r.t) : undefined;
          const label = death ? t.clipDied(shortName(death.name)) : full ? t.clipAt(mmss(from)) : t.clipMoment;
          return { replay: { ...r, from: r.from, to: r.to }, t: full ? from : r.t, label, death };
        }}
        bounds={[r.from, r.to]}
        range={clipRange ?? defaultClipRange()}
        custom={clipRange != null}
        onRange={setClipRange}
        now={() => nowRef.current}
        view={{ wide, cam, others }}
        canFrame={!!view.floor || full}
        onWide={toggleWide}
        onZoom={(zoom) => setCam((c) => ({ ...c, zoom }))}
        clipView={() => ({ view: { wide, cam, others }, full, frame: frameWin ?? [r.from, r.to] })}
      />
    )}
    {/* tempo de luta sempre; no trecho de uma morte/falha, também quanto falta para ela */}
    {!full && <span className="small num muted replay-fight-time" title={t.fightTime}>{mmss(now)}</span>}
    {!belowMap && <span className={`small num replay-clock ${after && !full ? 'bad' : 'muted'}`}>{clock}</span>}
    <SpeedMenu speeds={full ? FULL_SPEEDS : SPEEDS} speed={speed} onChange={setSpeed} />
    {focus.length > 0 && (
      <label className="small muted replay-others">
        <input type="checkbox" checked={others} onChange={(e) => setOthers(e.target.checked)} /> {t.showOthers}
      </label>
    )}
    <Hint label={t.howToRead}>
      <ul className="plain hint-list">
        {t.legend.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </Hint>
    </span>
  );

  // o que aparece no mapa: um menu só, no canto dele (chão, cabeça, áreas, detalhes)
  const hasAreas = data.areas.length > 0 || !!data.orbs || zones.length > 0 || data.soaks.length > 0 || (data.blasts?.length ?? 0) > 0 || !!data.pickups || (data.unitAuras?.length ?? 0) > 0 || (data.pools?.length ?? 0) > 0 || (data.waves?.length ?? 0) > 0;
  const layerSections: MapFilterSection[] = [
    ...(groundKinds.length > 0
      ? [
          {
            key: 'ground',
            label: t.onGround,
            icon: <CircleDot size={14} strokeWidth={1.75} aria-hidden />,
            items: groundKinds.map((k) => ({ key: data.groundKinds[k].key, spellId: data.groundKinds[k].spellId, name: data.groundKinds[k].name, color: groundColor(k) })),
            hidden: hiddenGround,
            onChange: (next: Set<string>) => {
              prefs.setHiddenGround(next);
              setHiddenGround(next);
            },
          },
        ]
      : []),
    ...extraFilters,
    ...(hasAreas
      ? [
          {
            key: 'areas',
            label: t.areas,
            icon: <Radius size={14} strokeWidth={1.75} aria-hidden />,
            items: [
              ...[...new Map((data.blasts ?? []).map((blast) => [blast.key, blast] as const)).values()].map((blast) => ({ key: 'blast:' + blast.key, spellId: blast.spellId, name: blast.name })),
              ...data.areas.map((a, ai) => ({ key: a.key, spellId: a.spellId ?? undefined, name: a.name, color: areaColor(ai) })),
              ...(data.orbs?.kinds ?? []).map((k, i) => ({ key: `orb:${i}`, name: t.orb(tr(k.name)), color: ORB_COLORS[i] ?? ORB_COLORS[1] })),
              // soaks, um por mecânica
              ...[...new Map(data.soaks.map((k) => [k.key, k] as const)).values()].map((k) => ({ key: `soak:${k.key}`, spellId: k.spellId, name: k.name })),
              // poças de tamanho conhecido, fragmentos no chão e escudos dos inimigos, um por mecânica
              ...[...new Map((data.pools ?? []).map((p) => [p.key, p] as const)).values()].map((p) => ({ key: `pool:${p.key}`, spellId: p.spellId, name: p.name })),
              ...[...new Map((data.waves ?? []).map((w) => [w.key, w] as const)).values()].map((w) => ({ key: `wave:${w.key}`, spellId: w.spellId, name: w.name })),
              ...(data.pickups?.kinds ?? []).map((k) => ({ key: `pickup:${k.key}`, spellId: k.spellId, name: k.name })),
              ...[...new Map((data.unitAuras ?? []).map((a) => [a.key, a] as const)).values()].map((a) => ({ key: `unit:${a.key}`, spellId: a.spellId, name: a.name })),
              // defensivos de raid em área, um por spell
              ...[...new Map(zones.map((z) => [z.spellId, z] as const)).values()].map((z) => ({ key: `def:${z.spellId}`, spellId: z.spellId, name: z.name })),
            ],
            hidden: hiddenAreas,
            onChange: (next: Set<string>) => {
              prefs.setHiddenAreas(next);
              setHiddenAreas(next);
            },
          },
        ]
      : []),
    {
      key: 'layers',
      label: t.layers,
      icon: <SlidersHorizontal size={14} strokeWidth={1.75} aria-hidden />,
      items: LAYERS.filter((k) => (full || !FULL_ONLY_LAYERS.includes(k)) && (k !== 'marks' || (map?.marks.length ?? 0) > 0)).map((k) => ({ key: k, name: t.layer[k] })),
      hidden: hiddenLayers,
      onChange: (next: Set<string>) => {
        prefs.setHiddenLayers(next);
        setHiddenLayers(next);
      },
    },
  ];
  // canto do mapa: camadas, nomes, marcas e enquadramento (os controles de tempo ficam embaixo)
  const mapTools = (
    <div className="replay-map-tools" role="toolbar" aria-label={t.mapTools}>
      <MapLayersMenu sections={layerSections} />
      {full && (
        <button
          className={`btn sm map-tool ${names ? 'pressed' : ''}`}
          aria-pressed={names}
          onClick={() => {
            prefs.setShowNames(!names);
            setNames(!names);
          }}
          title={names ? t.hideNames : t.showNames}
        >
          <Tag size={14} strokeWidth={1.75} aria-hidden /> {t.names}
        </button>
      )}
      {data.markers.length > 0 && (
        <button
          className={`btn sm map-tool ${markersOn ? 'pressed' : ''}`}
          aria-pressed={markersOn}
          onClick={() => {
            prefs.setShowMarkers(!markersOn);
            setMarkersOn(!markersOn);
          }}
          title={markersOn ? t.hideMarkers : t.showMarkers}
        >
          <MapPin size={14} strokeWidth={1.75} aria-hidden /> {t.markers}
        </button>
      )}
      {(view.floor || full) && (
        <button className={`btn sm map-tool ${wide ? 'pressed' : ''}`} aria-pressed={wide} onClick={toggleWide} title={wide ? t.zoomFocus : t.zoomArena} aria-label={wide ? t.zoomFocus : t.zoomArena}>
          {wide ? <Minimize2 size={14} strokeWidth={1.75} aria-hidden /> : <Maximize2 size={14} strokeWidth={1.75} aria-hidden />}
        </button>
      )}
    </div>
  );

  return (
    <div className="replay" ref={rootRef} tabIndex={-1} onKeyDown={onKey} aria-keyshortcuts="Space ArrowLeft ArrowRight">
      <div className="replay-stage">
      <svg
        ref={svgRef}
        className={`posmap replay-map ${dragging ? 'dragging' : ''}`}
        style={{ '--tk': tk } as CSSProperties}
        onPointerDown={(ev) => {
          dragFrom.current = toMap(ev.clientX, ev.clientY);
          dragStart.current = dragFrom.current;
          setDragging(true);
          // sem captura (ponteiro que o navegador já soltou) o arrasto só para ao sair do mapa
          try {
            ev.currentTarget.setPointerCapture(ev.pointerId);
          } catch {
            /* segue sem captura */
          }
          rootRef.current?.focus({ preventScroll: true });
        }}
        onPointerMove={(ev) => {
          const from = dragFrom.current;
          const m = from && toMap(ev.clientX, ev.clientY);
          if (!from || !m) return;
          dragFrom.current = m;
          setCam((c) => ({ ...c, x: c.x - (m.x - from.x) / scale, y: c.y + (m.y - from.y) / scale }));
        }}
        onPointerUp={(ev) => {
          // clique sem arrastar: seleciona o player mais perto do ponteiro
          const start = dragStart.current;
          const m = toMap(ev.clientX, ev.clientY);
          if (onSelect && start && m && Math.hypot(m.x - start.x, m.y - start.y) < CLICK_SLOP_PX) {
            let best: { guid: string; d: number } | null = null;
            for (const u of players) {
              const p = posAt(u, now);
              if (!p) continue;
              const d = Math.hypot(sx(p[0]) - m.x, sy(p[1]) - m.y);
              if (d <= PICK_PX && (!best || d < best.d)) best = { guid: u.guid, d };
            }
            if (best) onSelect(best.guid);
          }
          dragFrom.current = null;
          dragStart.current = null;
          setDragging(false);
        }}
        onPointerCancel={() => {
          dragFrom.current = null;
          setDragging(false);
        }}
        onDoubleClick={() => setCam(NO_CAM)}
        viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t.aria(focus.length ? focus.map((u) => shortName(u.name)).join(', ') : t.everyone)}>
        <rect width={W} height={H} className="replay-void" />
        {staticSvgLayers?.defs}
        {staticSvgLayers?.mapLayer}
        {staticSvgLayers?.floorLayer}
        {staticSvgLayers?.gridLayer}
        {data.pools && <Pools pools={data.pools} now={now} sx={sx} sy={sy} scale={scale} clip={map ? 'url(#' + floorId + '-pools)' : undefined} hidden={hiddenAreas} labels={layer('timers')} />}
        {/* lugares fixos da sala com nome (as fontes do Vashnik) */}
        {map && layer('marks') &&
          map.marks.map((m) => (
            <g key={tr(m.name)} className="replay-arena-mark" style={{ color: m.color }}>
              <circle cx={sx(m.x)} cy={sy(m.y)} r={m.radius * scale} />
              <text x={sx(m.x)} y={sy(m.y) - m.radius * scale - 6} textAnchor="middle" className="replay-arena-mark-name">
                {tr(m.name)}
              </text>
            </g>
          ))}
        {data.waves && data.waves.length > 0 && (
          <Waves
            waves={data.waves}
            now={now}
            sx={sx}
            sy={sy}
            scale={scale}
            clip={map ? 'url(#' + floorId + '-pools)' : undefined}
            hidden={hiddenAreas}
            labels={layer('timers')}
            posOf={(guid) => {
              const u = data.units.get(guid);
              return u ? posAt(u, now) : null;
            }}
          />
        )}
        {contourLayer}
        {(data.blasts ?? []).map((blast, index) => {
          const phase = blastPhase(blast, now);
          if (!phase || hiddenAreas.has('blast:' + blast.key)) return null;
          const cd = countdown(blast.from, blast.at, now);
          const [bx, by] = [sx(blast.x), sy(blast.y)];
          return <g key={blast.key + ':' + index} className={'replay-blast ' + phase} data-phase={phase}>
            <title>{t.blast(blast.name, blast.radius, Math.max(0, blast.at - now), phase === 'impact', blast.timingEstimated)}</title>
            <circle cx={bx} cy={by} r={blast.radius * scale} />
            {cd && layer('timers') && <TimerArc cx={bx} cy={by} r={blast.radius * scale} cd={cd} color="var(--wipe)" />}
            {layer('fx') && <ImpactRing cx={bx} cy={by} r={blast.radius * scale * 0.3} age={now - blast.at} dur={POP_MS} color="var(--wipe)" grow={1 / 0.3} />}
            <SvgSpellRound spellId={blast.spellId} cx={bx} cy={by} r={7 * ik} className="replay-blast-icon" title={t.blast(blast.name, blast.radius, Math.max(0, blast.at - now), phase === 'impact', blast.timingEstimated)} />
            {cd && layer('timers') && <TimerTag x={bx + 7 * ik + 3} y={by + 4} cd={cd} />}
          </g>;
        })}
        {ground.map((g, i) => {
          if (data.groundKinds[g.kind]?.contourCellYd) return null;
          if (hiddenGround.has(data.groundKinds[g.kind]?.key)) return null;
          const linger = data.groundKinds[g.kind]?.lingerMs ?? 0;
          const age = now - g.t;
          if (age < 0 || age > linger) return null;
          const c = groundColor(g.kind);
          const rad = Math.min(GROUND_MAX_PX, Math.max(2.5, GROUND_YD * scale));
          return (
            <g key={i} opacity={0.85 - 0.55 * (age / Math.max(linger, 1))}>
              <circle cx={sx(g.x)} cy={sy(g.y)} r={rad} fill={c} fillOpacity={0.55} />
              {age < 300 && <circle cx={sx(g.x)} cy={sy(g.y)} r={rad + 3} fill="none" stroke={c} strokeWidth={1.25} />}
            </g>
          );
        })}
        {areaNow.map(({ a, ai, centers }) => {
          if (hiddenAreas.has(a.key)) return null;
          const c = areaColor(ai);
          const rad = a.radius * scale;
          return centers.map(([g, q, cd]) => {
            // machado desmentido: alguém passou ali sem levar dano; fica o contorno apagado de onde ele estava
            const since = a.npc != null ? (vacated?.(g, now) ?? null) : null;
            const fade = since == null ? 0 : Math.min(1, (now - since) / VACATED_FADE_MS);
            return (
              <g key={`area-${a.key}-${g}`} className={`replay-area ${since != null ? 'vacated' : ''}`} opacity={1 - 0.7 * fade}>
                <circle cx={sx(q[0])} cy={sy(q[1])} r={rad} fill={c} fillOpacity={0.12 * (1 - fade)} stroke={c} strokeOpacity={0.8} strokeDasharray={since == null ? undefined : '4 3'}>
                  <title>{since != null ? t.vacated(a.name) : a.name}</title>
                </circle>
                {a.npc != null && !a.keepUnit && a.spellId != null && (
                  <g style={{ color: c }}>
                    <SvgSpellRound spellId={a.spellId} cx={sx(q[0])} cy={sy(q[1])} r={7 * ik} title={since != null ? t.vacated(a.name) : a.name} />
                  </g>
                )}
                {/* por fora do anel de quem carrega um orb; os segundos vão na etiqueta da mecânica */}
                {cd && layer('timers') && <TimerArc cx={sx(q[0])} cy={sy(q[1])} r={Math.max(9, CARRY_YD * scale) + 3.5} cd={cd} color={c} />}
              </g>
            );
          });
        })}
        {/* marcas de chão do grupo (world markers) */}
        {markersOn &&
          data.markers.map((m, i) =>
            now >= m.from && (m.to == null || now < m.to) ? <WorldMarkerIcon key={`wm-${i}`} marker={m.marker} x={sx(m.x)} y={sy(m.y)} r={WM_R * ik} title={t.marker(m.marker)} /> : null,
          )}
        {/* soaks: o círculo onde cai, com quantos estão dentro (antes) ou entraram (depois) */}
        {data.soaks.map((k, i) => {
          if (now < k.from || now > k.at + SOAK_AFTER_MS || hiddenAreas.has(`soak:${k.key}`)) return null;
          const done = now >= k.at;
          const inside = done
            ? k.hit
            : players.filter((u) => {
                if (deadNow(u.guid)) return false;
                const q = posAt(u, now);
                return !!q && Math.hypot(q[0] - k.x, q[1] - k.y) <= k.radius;
              }).length;
          const short = k.needs != null && inside < k.needs;
          const label = t.soak(k.name, inside, k.needs ?? null, done);
          const cd = countdown(k.from, k.at, now);
          return (
            <g key={`soak-${i}`} className={`replay-soak ${done ? 'done' : ''} ${short ? 'short' : ''}`} opacity={done ? 1 - ((now - k.at) / SOAK_AFTER_MS) * 0.6 : 1}>
              <circle cx={sx(k.x)} cy={sy(k.y)} r={k.radius * scale}>
                <title>{label}</title>
              </circle>
              {cd && layer('timers') && <TimerArc cx={sx(k.x)} cy={sy(k.y)} r={k.radius * scale} cd={cd} color={short ? 'var(--wipe)' : 'var(--kill)'} />}
              {layer('fx') && <ImpactRing cx={sx(k.x)} cy={sy(k.y)} r={k.radius * scale} age={now - k.at} dur={POP_MS} color={short ? 'var(--wipe)' : 'var(--kill)'} grow={1.35} />}
              <SvgSpellIcon spellId={k.spellId} x={sx(k.x) - 7} y={sy(k.y) - k.radius * scale - 16} size={14} title={label} />
              {cd && layer('timers') && <TimerTag x={sx(k.x) + 10} y={sy(k.y) - k.radius * scale - 5} cd={cd} />}
              <text x={sx(k.x)} y={sy(k.y) + 4} textAnchor="middle" className="replay-soak-count">
                {k.needs != null ? `${inside}/${k.needs}` : inside}
              </text>
            </g>
          );
        })}
        {layer('gates') && gateways.length > 0 && <Gateways gates={gateways} now={now} sx={sx} sy={sy} scale={scale} posOf={(g, tt) => { const u = data.units.get(g); return u ? posAt(u, tt) : null; }} fx={layer('fx')} />}
        {layer('cc') && cc.length > 0 && <CcLayer cc={cc} now={now} sx={sx} sy={sy} scale={scale} color={color} enemyAt={(g, tt) => { const u = data.units.get(g); return u ? enemyPos(u, tt) : null; }} fx={layer('fx')} />}
        {/* defensivos de raid em área (AMZ, Darkness, Spirit Link...): o que ajuda, em verde pontilhado e
            sem preenchimento (perigo é cheio e quente); quem usou vai no ícone e na dica */}
        {zones.map((z, i) => {
          if (now < z.t || now >= z.end || hiddenAreas.has(`def:${z.spellId}`)) return null;
          const k = Math.min(1, (now - z.t) / ZONE_FADE_MS, (z.end - now) / ZONE_FADE_MS);
          const label = t.zone(z.name, shortName(z.casterName), Math.ceil((z.end - now) / 1000));
          return (
            <g key={`zone-${i}`} className="replay-zone" opacity={0.35 + 0.65 * k}>
              <circle cx={sx(z.x)} cy={sy(z.y)} r={z.radius * scale} className="replay-zone-ring">
                <title>{label}</title>
              </circle>
              {/* o ícone na borda de cima: o centro costuma estar cheio de gente */}
              <SvgSpellIcon spellId={z.spellId} x={sx(z.x) - 8} y={sy(z.y) - z.radius * scale - 8} size={16} title={label} />
            </g>
          );
        })}
        {data.orbs &&
          data.orbs.ground.map(([from, to, ox, oy, k], i) => {
            if (now < from || hiddenAreas.has(`orb:${k}`)) return null;
            const kind = data.orbs!.kinds[k];
            const c = ORB_COLORS[k] ?? ORB_COLORS[1];
            if (now >= to) {
              // explodiu: um anel que sai do orb e some
              if (now - to > POP_MS || !orbPops.some((t0) => Math.abs(t0 - to) <= ORB_POP_SLACK_MS)) return null;
              const [x, y] = [sx(ox / 10), sy(oy / 10)];
              const r0 = Math.max(3.5, ORB_YD * scale);
              return (
                <g key={`orb-${i}`} className="replay-orb">
                  <circle cx={x} cy={y} r={r0 * (1 - (now - to) / POP_MS)} fill={c} opacity={1 - (now - to) / POP_MS} />
                  {layer('fx') && <ImpactRing cx={x} cy={y} r={r0} age={now - to} dur={POP_MS} color={c} grow={3.5} />}
                </g>
              );
            }
            const [x, y] = [sx(ox / 10), sy(oy / 10)];
            const contact = (data.orbs!.contactYd - 1) * scale;
            // o roxo que sobrou até o boss explodir o chão: quanto falta (a explosão no raid)
            const cd = kind?.volatile ? orbClearCountdown(data.orbs!, from, to, now) : null;
            return (
              <g key={`orb-${i}`} className="replay-orb">
                {kind?.volatile && <circle cx={x} cy={y} r={contact} fill={c} fillOpacity={0.07} stroke={c} strokeOpacity={0.55} strokeDasharray="3 3" />}
                {cd && layer('timers') && <TimerArc cx={x} cy={y} r={contact} cd={cd} color={c} />}
                <circle cx={x} cy={y} r={Math.max(3.5, ORB_YD * scale)} fill={c} stroke="var(--bg)" strokeWidth={1}>
                  <title>{cd ? t.orbClears(tr(kind?.name ?? { pt: '', en: '' }), cd.leftMs) : t.orb(tr(kind?.name ?? { pt: '', en: '' }))}</title>
                </circle>
                {cd && layer('timers') && <TimerTag x={x} y={y - contact - 3} cd={cd} color={c} anchor="middle" />}
              </g>
            );
          })}
        {data.pickups && <Pickups data={data.pickups} now={now} sx={sx} sy={sy} fx={layer('fx')} name={(g) => shortName(data.units.get(g)?.name ?? '')} hidden={hiddenAreas} />}
        {data.pickups &&
          holders &&
          auraStacks &&
          data.pickups.kinds.flatMap((kind) =>
            hiddenAreas.has('pickup:' + kind.key)
              ? []
              : holders(kind.aura, now).map((h) => {
                  const u = data.units.get(h.guid);
                  const q = u && posAt(u, now);
                  // o log não diz as stacks com que o debuff entra (só as quedas): conta também os fragmentos
                  // dele que ainda vão ser pegos
                  const kindIndex = data.pickups!.kinds.indexOf(kind);
                  const pending = data.pickups!.items.filter((p) => p.kind === kindIndex && p.owner === h.guid && p.from <= now && p.at > now).length;
                  const n = Math.max(pending, auraStacks(kind.aura, h.guid, now) ?? 0);
                  if (!q || !n) return null;
                  return (
                    <text key={`left-${kind.key}-${h.guid}`} x={sx(q[0]) - 9} y={sy(q[1]) + 3} textAnchor="end" className="replay-timer-tag replay-pickups-left">
                      {t.pickupsLeft(n)}
                    </text>
                  );
                }),
          )}
        {enemies.map((e) => {
          const truePos = enemyPos(e, now);
          const mk = markAt.get(e.guid);
          if (!truePos || !mk) return null;
          // o marcador vai onde o mapa o desenhou (num monte de iguais, só um aparece; colado, um pouco ao
          // lado); cones e linhas saem da posição real
          const shown = mk.rep === e.guid;
          const p: [number, number] = [view.cx + (mk.x - W / 2) / scale, view.cy - (mk.y - H / 2) / scale];
          const mr = markR(e);
          // ícone e barra do cast ao lado do marcador
          const side = mr + 1;
          const stackHp = mk.members.map((g) => unitHp?.(g, now) ?? null).filter((v): v is number => v != null);
          // quem cortou o último cast dele (por 2 s, mesmo que ele já tenha começado outro)
          const kicks = kicksByGuid.get(e.guid);
          let kick: (typeof casts)[number] | undefined;
          if (kicks) {
            for (let i = kicks.length - 1; i >= 0; i--) {
              const c = kicks[i];
              if (now >= c.end! && now - c.end! <= KICK_SHOW_MS) {
                kick = c;
                break;
              }
            }
          }
          return (
            <g key={e.guid}>
              {shown && Math.hypot(mk.x - mk.tx, mk.y - mk.ty) > 2 && (
                <g className="replay-unit-leader">
                  <line x1={mk.tx} y1={mk.ty} x2={mk.x} y2={mk.y} />
                  <circle cx={mk.tx} cy={mk.ty} r={1.8} />
                </g>
              )}
              {kick && shown && layer('kicks') && (
                <text x={sx(p[0]) + side} y={sy(p[1]) + 9} className="posmap-label replay-kick" style={{ fill: color(kick.interruptedBy!) }}>
                  {t.kickedBy(shortName(data.units.get(kick.interruptedBy!)?.name ?? '?'))}
                </text>
              )}
              {shown && (() => {
                // tipo de unidade com cara própria na regra (`units`: color, icon): o ícone num anel da cor dela;
                // sem ícone, o losango na cor; o resto (os bosses), o losango vermelho
                const look = data.unitLooks?.get(npcOf(e.guid) ?? -1);
                if (look?.icon)
                  return (
                    <g className="replay-unit-look" style={look.color ? { color: look.color } : undefined}>
                      <SvgSpellRound spellId={look.icon} cx={sx(p[0])} cy={sy(p[1])} r={addR} title={e.name} />
                    </g>
                  );
                // boss: o ícone da luta num anel (o losango ficava igual à marca de chão roxa);
                // add sem ícone: um ponto na cor dele (ou vermelho)
                if (!isBoss(e.guid))
                  return (
                    <circle cx={sx(p[0])} cy={sy(p[1])} r={enemyDotR} className="posmap-enemy replay-enemy-dot" style={look?.color ? { fill: look.color } : undefined}>
                      <title>{e.name}</title>
                    </circle>
                  );
                if (data.encounterId != null)
                  return (
                    <SvgRoundImage href={bossIconUrl(data.encounterId)} cx={sx(p[0])} cy={sy(p[1])} r={bossR} title={e.name} className="replay-boss-mark" />
                  );
                return (
                  <rect x={sx(p[0]) - 7} y={sy(p[1]) - 7} width={14} height={14} rx={2} transform={`rotate(45 ${sx(p[0])} ${sy(p[1])})`} className="posmap-enemy replay-boss" style={look?.color ? { fill: look.color } : undefined}>
                    <title>{e.name}</title>
                  </rect>
                );
              })()}
              {(() => {
                const c = castNow(e.guid);
                if (!c) return null;
                const end = castEnd(c);
                const done = now >= end;
                // a barra anda no ritmo do cast: cortado, para no ponto em que foi cortado (ex.: 50%)
                const full = Math.max(castDur(c) ?? 0, end - c.t);
                const k = full > 0 ? Math.min(1, (Math.min(now, end) - c.t) / full) : 1;
                const [bx, by] = [sx(p[0]), sy(p[1])];
                const len = Math.min(FACING_MAX_PX, FACING_YD * scale);
                return (
                  <g opacity={done ? 1 - Math.min(1, (now - end) / CAST_SHOW_MS) * 0.6 : 1}>
                    {(() => {
                      // frontal: aponta para o alvo do boss durante o cast e fica travado na direção do fim
                      if (!c.cone || (done && c.interrupted)) return null;
                      const at = done ? end : now;
                      const tu = c.target ? data.units.get(c.target) : undefined;
                      const tp = tu ? posAt(tu, at) : null;
                      const bp = posAt(e, at) ?? truePos;
                      const dir = coneDirection(c.facing, done, bp, tp);
                      if (dir == null) return null;
                      const [cx, cy, h, r] = [sx(bp[0]), sy(bp[1]), (c.cone.halfAngle * Math.PI) / 180, c.cone.range * scale];
                      // no cast: o contorno do tamanho certo e o preenchimento que avança do boss até a borda,
                      // no ritmo do cast; no golpe, um clarão que apaga
                      return done ? (
                        <path d={sector(cx, cy, dir, h, r)} data-phase="impact" className="replay-cone impact" style={{ fillOpacity: 0.22 + (layer('fx') ? 0.3 * Math.max(0, 1 - (now - end) / CONE_FLASH_MS) : 0) }}>
                          <title>{c.name}</title>
                        </path>
                      ) : (
                        <g data-phase="warning">
                          <path d={sector(cx, cy, dir, h, r)} className="replay-cone casting">
                            <title>{c.name}</title>
                          </path>
                          <path d={sector(cx, cy, dir, h, Math.max(1, r * k))} className="replay-cone filling" />
                        </g>
                      );
                    })()}
                    {(() => {
                      // linha do lançador até o alvo (o cuspe do add até quem ele marcou)
                      if (!c.line || c.interrupted) return null;
                      const at = done ? end : now;
                      const tu = c.target ? data.units.get(c.target) : undefined;
                      const tp = tu ? posAt(tu, at) : null;
                      const bp = posAt(e, at) ?? truePos;
                      if (!tp) return null;
                      // o alvo só dá a direção: a linha vai até a borda da sala
                      const far = lineEnd(bp, tp, data.map?.floor);
                      const [x1, y1, x2, y2] = [sx(bp[0]), sy(bp[1]), sx(far[0]), sy(far[1])];
                      const len = Math.hypot(x2 - x1, y2 - y1) || 1;
                      const hw = Math.max(2, (c.line.width * scale) / 2);
                      const [nx, ny] = [(-(y2 - y1) / len) * hw, ((x2 - x1) / len) * hw];
                      return (
                        <polygon points={`${x1 + nx},${y1 + ny} ${x2 + nx},${y2 + ny} ${x2 - nx},${y2 - ny} ${x1 - nx},${y1 - ny}`} className={`replay-line ${done ? '' : 'casting'}`}>
                          <title>{c.name}</title>
                        </polygon>
                      );
                    })()}
                    {done && !c.cone && c.facing != null && !c.interrupted && (
                      <line x1={bx} y1={by} x2={bx + Math.cos(c.facing) * len} y2={by - Math.sin(c.facing) * len} className="replay-facing" markerEnd={`url(#${floorId}-arrow)`} />
                    )}
                    {/* ícone e barra ao lado do boss: o centro fica livre para a seta */}
                    {shown && (
                      <>
                        <SvgSpellIcon spellId={c.spellId} x={bx + side} y={by - 7 - 18 * ik} size={18 * ik} title={c.slowPct ? t.castSlowed(c.name, c.slowPct) : c.name} />
                        <rect x={bx + side} y={by - 4} width={30 * ik} height={4} rx={2} className="replay-castbar-bg" />
                        <rect x={bx + side} y={by - 4} width={30 * ik * k} height={4} rx={2} className={`replay-castbar ${c.interrupted && done ? 'cut' : ''}`} />
                      </>
                    )}
                  </g>
                );
              })()}
              {(() => {
                // o que vem: o próximo frontal (só o contorno, apontando para quem o boss mira agora) ou,
                // num add, o próximo cast dele (ex.: o Wail of Terror para cortar)
                const curCast = castNow(e.guid);
                if (curCast?.cone || !layer('next')) return null;
                const add = unitHp?.(e.guid, now) != null;
                const enemyCasts = castsByGuid.get(e.guid);
                if (!enemyCasts) return null;
                const nc = nextCast(enemyCasts, e.guid, now, NEXT_CONE_MS, true) ?? (add && !curCast ? nextCast(enemyCasts, e.guid, now, NEXT_ADD_MS) : null);
                if (!nc || (!shown && !nc.cone)) return null;
                const [bx, by] = nc.cone ? [sx(truePos[0]), sy(truePos[1])] : [sx(p[0]), sy(p[1])];
                const cd = countdown(nc.t - (nc.cone ? NEXT_CONE_MS : NEXT_ADD_MS), nc.t, now)!;
                const label = t.nextCast(nc.name, cd.leftMs);
                const tu = nc.target ? data.units.get(nc.target) : undefined;
                const dir = nc.cone ? coneDirection(nc.facing, false, truePos, tu ? posAt(tu, now) : null) : undefined;
                // no lugar do ícone do cast (em cima, à direita); com outro cast em andamento, embaixo dele
                const iy = curCast ? by + 4 : by - 21;
                return (
                  <g>
                    {nc.cone && dir != null && (
                      <>
                        <path d={sector(bx, by, dir, (nc.cone.halfAngle * Math.PI) / 180, nc.cone.range * scale)} className="replay-cone next">
                          <title>{label}</title>
                        </path>
                        {/* nome e segundos dentro do cone, perto da borda */}
                        <IconTag spellId={nc.spellId} x={bx + Math.cos(dir) * nc.cone.range * scale * 0.62} y={by - Math.sin(dir) * nc.cone.range * scale * 0.62} className="replay-cone-tag" text={label} />
                      </>
                    )}
                    {!nc.cone && (
                      <>
                        <g opacity={0.75}>
                          <SvgSpellIcon spellId={nc.spellId} x={bx + side} y={iy} size={14} title={label} />
                        </g>
                        <TimerTag x={bx + side + 16} y={iy + 11} cd={cd} />
                      </>
                    )}
                  </g>
                );
              })()}
              {shown && (
                <UnitStatus x={sx(p[0])} y={sy(p[1])} r={mr} auras={(data.unitAuras ?? []).filter((a) => a.guid === e.guid && !hiddenAreas.has('unit:' + a.key))} now={now} hp={stackHp.length ? stackHp.reduce((s, v) => s + v, 0) / stackHp.length : null} />
              )}

            </g>
          );
        })}
        {/* nomes dos bosses (numa pílula) e dos grupos de adds, onde couberem */}
        {[...labels.placed.values()]
          .filter((lb) => lb.key.startsWith('e:') || lb.key.startsWith('a:'))
          .map((lb) =>
            lb.key.startsWith('e:') ? (
              <g key={`lb-${lb.key}`} className="replay-boss-pill">
                <rect x={lb.box.x0} y={lb.box.y0} width={lb.box.x1 - lb.box.x0} height={lb.box.y1 - lb.box.y0} rx={(lb.box.y1 - lb.box.y0) / 2} />
                <text x={(lb.box.x0 + lb.box.x1) / 2} y={(lb.box.y0 + lb.box.y1) / 2 + fsBoss * 0.36} textAnchor="middle" style={{ fontSize: fsBoss }}>
                  {enemyText.get(lb.key)}
                </text>
              </g>
            ) : (
              <text key={`lb-${lb.key}`} x={lb.x} y={lb.y} textAnchor={lb.anchor} className="posmap-label replay-add-label">
                {enemyText.get(lb.key)}
              </text>
            ),
          )}
        {near && fp[0] && (
          <g>
            <line x1={sx(fp[0][0])} y1={sy(fp[0][1])} x2={sx(near.p[0])} y2={sy(near.p[1])} className="replay-gap" />
            <text x={(sx(fp[0][0]) + sx(near.p[0])) / 2 - 8} y={(sy(fp[0][1]) + sy(near.p[1])) / 2} className="posmap-label" textAnchor="end">
              {t.distance(near.d.toFixed(0))}
              {!enemyNamed(near.e.guid) && ` · ${near.e.name}`}
            </text>
          </g>
        )}
        {ghostLayer.map((g) => {
          const p = posAt(g, now);
          if (!p) return null;
          const c = color(g.owner ?? '');
          const owner = g.owner ? data.units.get(g.owner) : undefined;
          const op = owner ? posAt(owner, now) : null;
          const est = g.estimatedFrom ?? Infinity;
          const xy = (x: number, y: number) => `${sx(x)},${sy(y)}`;
          const here = xy(p[0], p[1]);
          const sure = [...g.pts.filter(([pt]) => pt <= Math.min(now, est)).map(([, x, y]) => xy(x, y)), ...(now <= est ? [here] : [])];
          const guess = now > est ? [...g.pts.filter(([pt]) => pt >= est && pt <= now).map(([, x, y]) => xy(x, y)), here] : [];
          return (
            <g key={g.guid} className="replay-ghost" opacity={focus.length > 0 && !keyGhosts.has(g.guid) ? 0.45 : 1}>
              {op && <line x1={sx(p[0])} y1={sy(p[1])} x2={sx(op[0])} y2={sy(op[1])} stroke={c} className="replay-ghost-tether" />}
              {sure.length > 1 && <polyline points={sure.join(' ')} stroke={c} className="replay-ghost-trail" />}
              {guess.length > 1 && <polyline points={guess.join(' ')} stroke={c} className="replay-ghost-trail guess" />}
              <path d={GHOST_PATH} transform={`translate(${sx(p[0])} ${sy(p[1])})`} fill={c} stroke={c} className={`replay-ghost-body ${ghostMoving(g) ? 'moving' : ''}`}>
                <title>{t.ghostTitle(g.name, ghostOwner(g))}</title>
              </path>
            </g>
          );
        })}
        {data.orbs &&
          data.orbs.carries.map(([g, from, to, k], i) => {
            if (now < from || now >= to || hiddenAreas.has(`orb:${k}`)) return null;
            const u = data.units.get(g);
            const q = u && posAt(u, now);
            if (!q) return null;
            const c = ORB_COLORS[k] ?? ORB_COLORS[1];
            return <circle key={`carry-${i}`} cx={sx(q[0])} cy={sy(q[1])} r={Math.max(9, CARRY_YD * scale)} fill="none" stroke={c} strokeWidth={2.5} className="replay-carry" />;
          })}
        {shownPlayers.map((u) => {
            const p = posAt(u, now);
            if (!p) return null;
            const line = stacks.get(u.guid);
            const n = line ? valueAt(line, now) : null;
            const dim = focus.length > 0 || (line && (n == null || n === 0));
            const dead = deadNow(u.guid);
            const b = !dead && badge?.(u.guid, now);
            return (
              <g key={u.guid} opacity={dead ? 0.3 : dim ? (line && (n == null || n === 0) ? 0.3 : 0.55) : 1} className={onSelect ? 'replay-pickable' : undefined}>
                <circle cx={sx(p[0])} cy={sy(p[1])} r={dot} fill={color(u.guid)} className="posmap-player">
                  <title>{shortName(u.name)}</title>
                </circle>
                {dead ? (
                  <text x={sx(p[0])} y={sy(p[1]) + 4} className="replay-dead small" textAnchor="middle">
                    ✕
                  </text>
                ) : (
                  <text x={sx(p[0])} y={sy(p[1]) + 3} className="replay-dot-num" textAnchor="middle">
                    {stackLabel(n)}
                  </text>
                )}
                {b && <SvgSpellIcon spellId={b.spellId} x={sx(p[0]) + dot - 2} y={sy(p[1]) - dot - 12} size={12} title={b.name} stacks={b.stacks} />}
                {/* visão geral (ninguém em foco): o nome fixo embaixo de cada player */}
                {!focus.length && names && (
                  <text x={sx(p[0])} y={sy(p[1]) + dot + 2 * tk + fsName} className="posmap-label replay-name" textAnchor="middle" style={{ fill: color(u.guid) }}>
                    {shortName(u.name)}
                  </text>
                )}
              </g>
            );
          })}
        {/* adds iguais num ícone só: o número no canto, por cima dos players que estão em volta */}
        {enemies.map((e) => {
          const mk = markAt.get(e.guid);
          if (!mk || mk.rep !== e.guid || mk.members.length < 2) return null;
          const [bx, by] = [mk.x + markR(e) * 0.8, mk.y - markR(e) * 0.8];
          return (
            <g key={`stack-${e.guid}`} className="replay-stack-count" role="img" aria-label={t.stackCount(mk.members.length, e.name)}>
              <title>{t.stackCount(mk.members.length, e.name)}</title>
              <circle cx={bx} cy={by} r={5.5 * ik} />
              <text x={bx} y={by + 3.1 * ik} textAnchor="middle" style={{ fontSize: 8.5 * ik }}>
                {mk.members.length}
              </text>
            </g>
          );
        })}
        {pills.map((p) => (
          <g key={`pill-${p.key}`} className="replay-tag-pill" style={{ color: p.color }}>
            <rect x={p.box.x0} y={p.box.y0} width={p.box.x1 - p.box.x0} height={p.box.y1 - p.box.y0} rx={(p.box.y1 - p.box.y0) / 2} />
            {p.spellId != null && <SvgSpellIcon spellId={p.spellId} x={p.box.x0 + p.fs * 0.55} y={(p.box.y0 + p.box.y1) / 2 - p.fs * 0.6} size={p.fs * 1.2} title={p.name} />}
            <text x={p.box.x0 + p.fs * 0.65 + p.icon} y={(p.box.y0 + p.box.y1) / 2 + p.fs * 0.36} className="num" style={{ fontSize: p.fs }}>
              {p.text}
            </text>
          </g>
        ))}
        {focus.map((u) => {
          const p = posAt(u, now);
          const tail = p ? [[sx(p[0]), sy(p[1])]] : [];
          const line = (from: number) => [...u.pts.filter(([pt]) => pt <= now && pt >= from).map(([, x, y]) => [sx(x), sy(y)]), ...tail];
          const old = line(Math.max(r.from, now - TRAIL_MS));
          const recent = line(Math.max(r.from, now - TRAIL_RECENT_MS));
          const pts = (d: number[][]) => d.map((q) => q.join(',')).join(' ');
          return (
            <g key={`trail-${u.guid}`} fill="none" stroke={color(u.guid)} strokeLinejoin="round" strokeLinecap="round">
              {old.length > 1 && <polyline points={pts(old)} strokeWidth={1.5} strokeOpacity={0.3} />}
              {recent.length > 1 && <polyline points={pts(recent)} strokeWidth={2.5} strokeOpacity={0.85} />}
            </g>
          );
        })}
        {gap != null && gap >= SHOW_GAP_YD && fp[0] && fp[1] && (
          <g>
            <line x1={sx(fp[0][0])} y1={sy(fp[0][1])} x2={sx(fp[1][0])} y2={sy(fp[1][1])} className="replay-gap" />
            <text x={(sx(fp[0][0]) + sx(fp[1][0])) / 2 + 8} y={(sy(fp[0][1]) + sy(fp[1][1])) / 2} className="posmap-label">
              {t.distance(gap.toFixed(0))}
            </text>
          </g>
        )}
        {focus.map((u, i) => {
          const p = fp[i];
          if (!p) return null;
          const line = stacks.get(u.guid);
          const n = line ? valueAt(line, now) : null;
          const hit = (r.marks ?? []).some((m) => m.guid === u.guid && now >= m.t && now - m.t <= MARK_MS);
          const dead = (dies === u.guid && after) || deadNow(u.guid);
          const b = !dead && badge?.(u.guid, now);
          // nomes para fora do par: o de cima em cima, o de baixo embaixo
          const other = fp[1 - i];
          const below = other ? sy(p[1]) >= sy(other[1]) : true;
          const nameY = below ? sy(p[1]) + focusDot + 3 + 10 * tk : sy(p[1]) - focusDot - 5;
          return (
            <g key={u.guid}>
              {hit && <circle cx={sx(p[0])} cy={sy(p[1])} r={focusDot + 5} className="replay-hit" />}
              {after && moment === 'touch' && <circle cx={sx(p[0])} cy={sy(p[1])} r={focusDot + 4} className="posmap-mark culprit" />}
              <circle cx={sx(p[0])} cy={sy(p[1])} r={focusDot} fill={color(u.guid)} className="posmap-player replay-focus" opacity={dead ? 0.5 : 1} />
              {dead ? (
                <text x={sx(p[0])} y={sy(p[1]) + 5} className="replay-dead" textAnchor="middle">
                  ✕
                </text>
              ) : (
                <text x={sx(p[0])} y={sy(p[1]) + 4} className="replay-dot-num strong" textAnchor="middle">
                  {stackLabel(n)}
                </text>
              )}
              {b && <SvgSpellIcon spellId={b.spellId} x={sx(p[0]) + focusDot - 2} y={sy(p[1]) - focusDot - 16} size={16} title={b.name} stacks={b.stacks} />}
              <text x={sx(p[0])} y={nameY} className="posmap-label strong" textAnchor="middle" style={{ fill: color(u.guid) }}>
                {shortName(u.name)}
              </text>
              {i === 0 &&
                shownHits
                  .filter((h) => (h.big || h.cause) && now - h.t <= HIT_SHOW_MS)
                  .slice(-3)
                  .map((h, k, arr) => (
                    <text key={`${h.t}-${k}`} x={sx(p[0]) + 14} y={sy(p[1]) - 10 - (arr.length - 1 - k) * 13} className={`replay-dmg ${h.cause ? 'cause' : ''}`}>
                      -{num(h.amount)}
                    </text>
                  ))}
              {i === 0 && hpNow != null && !dead && (
                // barra de vida embaixo do nome (em cima, quando o nome vai para cima)
                <g className="replay-hpbar" role="img" aria-label={t.hp(Math.round(hpNow))}>
                  <title>{t.hp(Math.round(hpNow))}</title>
                  <rect x={sx(p[0]) - HPBAR_W / 2} y={nameY + (below ? 3 * tk : -13 * tk - HPBAR_H)} width={HPBAR_W} height={HPBAR_H} rx={HPBAR_H / 2} className="replay-hpbar-bg" />
                  <rect
                    x={sx(p[0]) - HPBAR_W / 2}
                    y={nameY + (below ? 3 * tk : -13 * tk - HPBAR_H)}
                    width={Math.max(0, Math.min(1, hpNow / 100)) * HPBAR_W}
                    height={HPBAR_H}
                    rx={HPBAR_H / 2}
                    className={`replay-hpbar-fill ${hpNow >= 60 ? 'good' : hpNow >= 30 ? 'mid' : 'low'}`}
                  />
                </g>
              )}
            </g>
          );
        })}
        <g className="replay-scale" transform={`translate(${full ? (W - scaleBarPx) / 2 : PAD} ${H - PAD})`}>
          <line x1={0} y1={0} x2={scaleBarPx} y2={0} />
          <line x1={0} y1={-4} x2={0} y2={4} />
          <line x1={scaleBarPx} y1={-4} x2={scaleBarPx} y2={4} />
          <text x={scaleBarPx + 6} y={4} className="posmap-label">
            {t.distance(String(GRID_YD))}
          </text>
        </g>
        {/* crédito da imagem da arena (raidplan.io): no canto, e no clipe também (ele copia este SVG) */}
        {map?.image && (
          <text x={W - PAD} y={H - PAD + 4} textAnchor="end" className="posmap-label replay-credit">
            {t.mapCredit}
          </text>
        )}
      </svg>
      {mapTools}
      {overlay}
      </div>
      {/* controles colados no mapa e, embaixo, a linha do tempo na mesma grade: o trilho dela tem a largura do slider */}
      <div className={belowMap ? 'replay-dock' : undefined}>
      {belowMap && (
        <div className="replay-topbar">
          {aboveDock}
          {rightControls}
        </div>
      )}
      <div className="replay-controls">
        <span className="replay-left">
        <button className="btn sm" onClick={() => (now >= r.to ? restart() : setPlaying(!playing))} aria-label={playing ? t.pause : t.play} title={playing ? t.pause : t.play}>
          {playing ? <Pause size={14} strokeWidth={1.75} aria-hidden /> : <Play size={14} strokeWidth={1.75} aria-hidden />}
        </button>
        <button className="btn sm ghost" onClick={restart} aria-label={t.restart} title={t.restart}>
          <RotateCcw size={14} strokeWidth={1.75} aria-hidden />
        </button>
        {full ? (
          focus.length > 0 && (
            <button className="btn sm ghost" onClick={centerOnFocus} aria-label={t.centerFocus} title={t.centerFocus}>
              <Crosshair size={14} strokeWidth={1.75} aria-hidden />
            </button>
          )
        ) : (
          <button
            className="btn sm ghost"
            onClick={() => {
              setPlaying(false);
              setNow(r.t);
            }}
            aria-label={t.toMoment}
            title={t.toMoment}
          >
            <Crosshair size={14} strokeWidth={1.75} aria-hidden />
          </button>
        )}
        {belowMap && (
          <span className="num replay-clock replay-clock-big">
            <strong>{mmss(now)}</strong>
            <span className="muted"> / {mmss(r.to)}</span>
          </span>
        )}
        </span>
        <input
          type="range"
          min={range?.[0] ?? r.from}
          max={range?.[1] ?? r.to}
          className={range && (now < range[0] || now > range[1]) ? 'outside' : undefined}
          step={50}
          value={now}
          aria-label={t.slider}
          aria-valuetext={full ? clock : `${mmss(now)} · ${clock}`}
          onChange={(e) => {
            setPlaying(false);
            setNow(Number(e.target.value));
          }}
        />
        {!belowMap && rightControls}
      </div>
      {belowMap}
      </div>
      <PanelsWrap label={panelsLabel}>
        {casters.length > 0 && !full && (
          <div className="replay-casts">
            <span className="muted small">{t.castsTitle}</span>
            {casters.map((e) => (
              <div key={e.guid} className="replay-cast-row">
                <span className="small muted replay-cast-boss">{e.name}</span>
                <div className="replay-cast-track">
                  <span className="replay-cast-moment" style={{ left: `${pctOf(r.t)}%` }} aria-hidden />
                  {castsByGuid
                    .get(e.guid)
                    ?.map((c, i) => (
                      <span
                        key={`${c.t}-${i}`}
                        className={`replay-cast-mark ${c.t <= now ? 'past' : ''}`}
                        style={{ left: `${pctOf(c.t)}%`, width: `max(16px, ${pctOf(castEnd(c)) - pctOf(c.t)}%)` }}
                      >
                        <SpellIcon spellId={c.spellId} size={16} title={t.castTitle(c.name, e.name, `${mmss(c.t)} · ${t.relTime(c.t - r.t)}`)} />
                      </span>
                    ))}
                  <span className="replay-cast-now" style={{ left: `${pctOf(now)}%` }} aria-hidden />
                </div>
              </div>
            ))}
            {recentCasts.length > 0 && (
              <ul className="plain small replay-cast-list">
                {recentCasts.map((c, i) => (
                  <li key={`${c.t}-${i}`}>
                    <span className="muted num">{mmss(c.t)} · {t.relTime(c.t - r.t)}</span>
                    <span className="muted">{bossName(c.guid)}</span>
                    <SpellName spellId={c.spellId} name={c.name} size={16} />
                    {c.interrupted && <span className="chip">{t.interrupted}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {shownGhosts.length > 0 && !full && (
          <div className="replay-ghosts">
            <span className="muted small">
              {t.ghostsTitle}
              <Hint label={t.ghostsHow}>{t.ghostsHint}</Hint>
            </span>
            <ul className="plain small">
              {shownGhosts.map((g) => {
                const alive = !!posAt(g, now);
                const state = now < g.pts[0][0] ? t.ghostNotYet : !alive ? t.ghostGone : ghostMoving(g) ? t.ghostWalking : t.ghostStill;
                return (
                  <li key={g.guid} className={alive ? '' : 'muted'}>
                    <span className="replay-ghost-swatch" style={{ background: color(g.owner ?? '') }} aria-hidden />
                    <span style={{ color: color(g.owner ?? '') }}>{ghostOwner(g)}</span>
                    <span className="num">{t.ghostMoved(Math.round(movedUntil(g, now)), Math.round(movedUntil(g, Infinity)))}</span>
                    <span className="muted">{state}</span>
                    {g.estimatedFrom != null && now >= g.estimatedFrom && alive && <span className="chip">{t.ghostEstimated}</span>}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {hits && !full && (
          <div className="replay-feed">
            <span className="muted small">{t.hitsTitle}</span>
            {feed.length === 0 ? (
              <span className="muted small">{t.noHits}</span>
            ) : (
              <ul className="plain small">
                {feed.map((h, i) => (
                  <li key={`${h.t}-${i}`} className={h.cause ? 'cause' : ''}>
                    <span className="muted num">{mmss(h.t)} · {t.relTime(h.t - r.t)}</span>
                    <SpellName spellId={h.spellId} name={h.name} size={16} />
                    <span className="num">-{num(h.amount)}</span>
                    {h.cause && <span className="chip bad">{t.cause}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </PanelsWrap>
    </div>
  );
}

/** Os painéis de baixo do replay: abertos, ou recolhidos num "mais" (o detalhe da morte). */
function PanelsWrap({ label, children }: { label?: string; children: ReactNode }) {
  if (!label) return <div className="replay-panels">{children}</div>;
  return (
    <details className="replay-more">
      <summary className="small">{label}</summary>
      <div className="replay-panels">{children}</div>
    </details>
  );
}
