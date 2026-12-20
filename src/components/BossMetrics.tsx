import { Fragment, useCallback, useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Check, FlaskConical, Plus, Shield, Swords, X } from 'lucide-react';
import type { Pull } from '../types';
import { damagePhases, damageTargets, damageWindowKey, metricNight, metricOptions, moveMetric, saveBossMetrics, savedBossMetrics, type MetricItem, type MetricNight, type MetricOption, type MetricPlayer } from '../lib/bossMetrics';
import { num } from '../lib/format';
import { PlayerName } from './Names';
import { Popover } from './Popover';
import { SpellIcon, SpellName } from './SpellIcon';
import { tr, useMessages } from '../i18n';
import { bossMetricsMsg } from './BossMetrics.i18n';
import { readOnly } from '../lib/api';
import { Hint } from './ui/Hint';
import { Clamp } from './ui/Clamp';
import { CollapseButton, useCollapsed } from './CollapsiblePanel';
import { useStill } from './ui/Still';
import { ShareSlot } from './share/ShareSlot';
import { metricSectionId } from '../lib/pageShare';

/** Quantas pessoas cada lista mostra antes do "+ N". */
const TOP = 5;
/** Sugestões quando ainda não há métrica escolhida. */
const SUGGEST = 3;

/** A escolha de métricas de um boss (salva por boss; a mesma no resumo do boss e na Evolução). */
export function useMetricKeys(encounterId: number) {
  const [keys, setKeysState] = useState<string[]>(() => savedBossMetrics(encounterId));
  const [loadedFor, setLoadedFor] = useState(encounterId);
  // outro boss na mesma tela: carrega a escolha dele
  if (loadedFor !== encounterId) {
    setLoadedFor(encounterId);
    setKeysState(savedBossMetrics(encounterId));
  }
  const setKeys = (k: string[]) => {
    setKeysState(k);
    saveBossMetrics(encounterId, k);
  };
  const toggleKey = (k: string) => setKeys(keys.includes(k) ? keys.filter((x) => x !== k) : [...keys, k]);
  return { keys, setKeys, toggleKey };
}

/** Botões de um cartão de métrica: subir, descer, tirar. */
export type MetricEdit = { onRemove: () => void; onMove: (dir: -1 | 1) => void; first: boolean; last: boolean };

/**
 * O painel de Métricas do grupo: escolher (Adicionar, sugestões), ordenar e tirar; cada métrica
 * vira um cartão de `card`. O resumo do boss (a noite) e a Evolução (noite a noite) usam este.
 * No link de visualização (`readOnly`), só as métricas de quem compartilhou, sem editar.
 */
export function MetricsPanel<T>({
  pulls,
  hint,
  className = '',
  collapseKey,
  build,
  card,
}: {
  pulls: Pull[];
  hint: string;
  className?: string;
  collapseKey: string;
  /** cada métrica escolhida com os dados do painel; null se sumiu (mecânica que não existe mais) */
  build: (keys: string[]) => { key: string; value: T | null }[];
  card: (value: T, edit: MetricEdit | undefined) => ReactNode;
}) {
  const t = useMessages(bossMetricsMsg);
  const [open, toggle] = useCollapsed(collapseKey);
  const { keys, setKeys, toggleKey } = useMetricKeys(pulls[0]?.encounterId ?? 0);
  const options = useMemo(() => metricOptions(pulls), [pulls]);
  const metrics = useMemo(() => build(keys), [build, keys]);

  if (!options.length) return null;
  // as que mais falharam e, com fantasmas, as jardas que eles andaram
  const suggestions = [
    ...options.filter((o) => !o.unit && o.failures > 0 && !keys.includes(o.key)).slice(0, SUGGEST),
    ...options.filter((o) => o.unit && o.amount && !keys.includes(o.key)),
  ];

  return (
    <section className={`panel boss-metrics ${className}`}>
      <header className="boss-metrics-head">
        <div>
          <h3>{t.title} <Hint>{hint}</Hint></h3>
        </div>
        <span className="panel-head-actions">
          {/* link de visualização: as métricas são as que quem compartilhou escolheu */}
          {!readOnly && <AddMetric options={options} chosen={keys} onToggle={toggleKey} pulls={pulls} />}
          <CollapseButton open={open} onToggle={toggle} />
        </span>
      </header>
      {open && (
        <>
          {!readOnly && keys.length === 0 && suggestions.length > 0 && (
            <div className="metric-suggest">
              <span className="muted small">{t.empty}</span>
              <div className="chips">
                {suggestions.map((o) => (
                  <button key={o.key} onClick={() => toggleKey(o.key)}>
                    <Plus size={12} strokeWidth={2} aria-hidden /> <SpellName spellId={o.spellId} name={o.name} size={14} />
                    {o.unit && <span className="muted">· {t.walked}</span>}
                    <span className="muted tabular">{o.unit ? t.yards(o.amount ?? 0) : o.failures}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {metrics.length > 0 && (
            <div className="metric-grid">
              {metrics.map(({ key, value }, i) =>
                value != null ? (
                  <Fragment key={key}>
                    {card(
                      value,
                      readOnly
                        ? undefined
                        : {
                            onRemove: () => toggleKey(key),
                            onMove: (dir) => setKeys(moveMetric(keys, key, dir)),
                            first: i === 0,
                            last: i === metrics.length - 1,
                          },
                    )}
                  </Fragment>
                ) : (
                  <article key={key} className="metric-card gone">
                    <span className="muted small">{t.gone(key)}</span>
                    {!readOnly && (
                      <button className="icon-btn" onClick={() => toggleKey(key)} title={t.remove(key)} aria-label={t.remove(key)}>
                        <X size={14} strokeWidth={1.5} aria-hidden />
                      </button>
                    )}
                  </article>
                ),
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** Resumo do boss: as mecânicas que o grupo escolheu acompanhar, cada uma somada na noite. */
export function BossMetrics({ pulls, onSelectPull }: { pulls: Pull[]; onSelectPull: (id: number) => void }) {
  const t = useMessages(bossMetricsMsg);
  const build = useCallback((keys: string[]) => keys.map((key) => ({ key, value: metricNight(pulls, key) })), [pulls]);
  return (
    <MetricsPanel
      pulls={pulls}
      hint={t.hint}
      collapseKey="summary.boss-metrics"
      build={build}
      card={(m, edit) => (
        <ShareSlot id={metricSectionId(m.perPull[0]?.pull.encounterId ?? 0, m.key)}>
          <MetricCard m={m} edit={edit} onSelectPull={onSelectPull} />
        </ShareSlot>
      )}
    />
  );
}

/** Subir, descer e tirar uma métrica (no cartão do resumo do boss e no da Evolução). */
export function MetricTools({ edit, name }: { edit: MetricEdit; name: string }) {
  const t = useMessages(bossMetricsMsg);
  return (
    <span className="metric-tools">
      <button className="icon-btn" disabled={edit.first} onClick={() => edit.onMove(-1)} title={t.moveUp} aria-label={t.moveUp}>
        <ArrowUp size={14} strokeWidth={1.5} aria-hidden />
      </button>
      <button className="icon-btn" disabled={edit.last} onClick={() => edit.onMove(1)} title={t.moveDown} aria-label={t.moveDown}>
        <ArrowDown size={14} strokeWidth={1.5} aria-hidden />
      </button>
      <button className="icon-btn" onClick={edit.onRemove} title={t.remove(name)} aria-label={t.remove(name)}>
        <X size={14} strokeWidth={1.5} aria-hidden />
      </button>
    </span>
  );
}

export function AddMetric({ options, chosen, onToggle, pulls }: { options: MetricOption[]; chosen: string[]; onToggle: (key: string) => void; pulls?: Pull[] }) {
  const t = useMessages(bossMetricsMsg);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const shown = options.filter((o) => o.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Popover
      open={open}
      onClose={() => setOpen(false)}
      label={t.addTitle}
      trigger={
        <button className={`btn sm ${open ? 'pressed' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open}>
          <Plus size={14} strokeWidth={2} aria-hidden /> {t.add}
        </button>
      }
    >
      <h4>{t.addTitle} <Hint>{t.addHint}</Hint></h4>
      {options.length > 8 && <input className="text-input sm" autoFocus placeholder={t.search} aria-label={t.search} value={q} onChange={(e) => setQ(e.target.value)} />}
      <ul className="plain metric-options">
        {shown.map((o) => {
          const on = chosen.includes(o.key);
          return (
            <li key={o.key}>
              <button className={`metric-option ${on ? 'on' : ''}`} role="checkbox" aria-checked={on} onClick={() => onToggle(o.key)}>
                <span className="metric-check" aria-hidden>
                  {on && <Check size={12} strokeWidth={2.5} />}
                </span>
                <SpellIcon spellId={o.spellId} size={16} />
                <span className="metric-option-name">
                  {o.name}
                  {o.unit && <span className="muted"> · {t.walked}</span>}
                </span>
                <span className={`sev-dot ${o.severity}`} title={t.severities[o.severity]} aria-label={t.severities[o.severity]} />
                {o.unit ? (
                  <span className="small tabular">{t.yards(o.amount ?? 0)}</span>
                ) : (
                  <span className={`small tabular ${o.failures ? '' : 'muted'}`}>{t.failuresShort(o.failures)}</span>
                )}
              </button>
            </li>
          );
        })}
        {!shown.length && <li className="muted small">{t.noMatch}</li>}
      </ul>
      {pulls && <DamageWindowForm pulls={pulls} chosen={chosen} onAdd={onToggle} />}
    </Popover>
  );
}

/**
 * Cartão de uma métrica. No resumo do boss, com os botões de ordem e de tirar (`edit`) e as barras
 * que abrem o pull. No modo parado (compartilhar a página), sem botões, com as listas abertas só se o
 * usuário abriu na tela.
 */
export function MetricCard({
  m,
  edit,
  onSelectPull,
}: {
  m: MetricNight;
  edit?: MetricEdit;
  onSelectPull?: (id: number) => void;
}) {
  const still = useStill();
  if (still) {
    edit = undefined;
    onSelectPull = undefined;
  }
  const t = useMessages(bossMetricsMsg);
  // o "+N" aberto fica salvo por boss e métrica
  const openKey = `${m.perPull[0]?.pull.encounterId ?? 0}.${m.key}`;
  const peak = Math.max(1, ...m.perPull.map((x) => x.failures));
  const stack = m.kind === 'stack_limit';
  const yd = m.unit === 'yd';
  const noDef = m.kind === 'no_defensive';
  const dmg = m.unit === 'dmg';
  const tried = m.perPull.length;
  const baseStats = dmg
    ? t.dmgStats(num(tried ? m.total / tried : 0), num(Math.max(0, ...m.perPull.map((x) => x.failures))), tried)
    : noDef
    ? m.total === 0
      ? t.cleanNoDefensive
      : t.statsNoDefensive(m.total, m.pullsWithFailure, m.perPull.length)
    : yd
    ? m.total === 0
      ? t.cleanYards
      : t.statsYards(m.total, m.pullsWithFailure, m.perPull.length)
    : m.total === 0
      ? t.clean
      : stack
        ? t.statsStack(m.players.length, m.pullsWithFailure, m.perPull.length)
        : t.stats(m.total, m.pullsWithFailure, m.perPull.length);
  const stats = m.damage ? `${baseStats} · ${t.damageTaken(num(m.damage))}` : baseStats;
  return (
    <article className={`metric-card ${m.severity}`}>
      <header className="metric-head">
        <strong className="metric-name">
          {dmg ? (
            <span className="metric-dmg-name">
              <Swords size={16} strokeWidth={1.75} aria-hidden /> {m.name}
            </span>
          ) : (
            <SpellName spellId={m.spellId} name={m.name} size={18} />
          )}
          {yd && <span className="muted small"> · {t.walked}</span>}
        </strong>
        {edit && <MetricTools edit={edit} name={m.name} />}
      </header>

      <p className={`small metric-stats ${m.total || dmg ? '' : 'good'}`}>
        {!dmg && <span className={`sev-tag ${m.severity}`}>{t.severities[m.severity] ?? m.severity}</span>}
        {stats}
      </p>

      <div className={`metric-bars ${dmg ? 'dmg' : ''}`} role="img" aria-label={dmg ? t.dmgAria(m.name) : yd ? t.perPullYardsAria(m.name) : t.perPullAria(m.name)}>
        {m.perPull.map(({ pull, failures, damage }) => {
          const label = dmg
            ? t.dmgBar(pull.pullNumber, num(failures))
            : yd
            ? t.barYards(pull.pullNumber, failures)
            : damage != null
              ? t.barDamage(pull.pullNumber, failures, num(damage))
              : t.barTitle(pull.pullNumber, failures);
          const bar = { className: `metric-bar ${failures ? 'hit' : ''} ${pull.success ? 'kill' : ''}`, style: { height: `${failures ? 18 + (failures / peak) * 82 : 6}%` }, title: label };
          return onSelectPull ? <button key={pull.id} {...bar} aria-label={label} onClick={() => onSelectPull(pull.id)} /> : <span key={pull.id} {...bar} />;
        })}
      </div>

      {/* nas falhas do raid a lista é de quem foi atingido; em failure_event, de quem causou */}
      {dmg && m.players.length > 0 && <PeopleList title={t.dmgWho} people={m.players} openKey={`${openKey}.who`} damageDone tone="good" />}
      {!dmg && m.players.length > 0 && (
        <PeopleList title={noDef ? t.whoNoDefensive : yd ? t.whoYards : m.collective && m.kind !== 'failure_event' ? t.hit : t.who} people={m.players} openKey={`${openKey}.who`} stack={stack} yards={yd} damage={m.damage != null} noDef={noDef} tone="bad" />
      )}
      {m.helpers.length > 0 && <PeopleList title={noDef ? t.helpersNoDefensive : t.helpers} people={m.helpers} openKey={`${openKey}.helpers`} noDef={noDef} tone="good" />}
      {tr(m.tip) && <p className="muted small metric-tip">{still ? tr(m.tip) : <Clamp>{tr(m.tip)}</Clamp>}</p>}
    </article>
  );
}

/** O que o player tinha livre e não usou: um ícone de pot e um de defensivo, com o detalhe no tooltip. */
export function UnusedItems({ player }: { player: Pick<MetricPlayer, 'items' | 'potDeaths' | 'defensiveDeaths'> }) {
  const t = useMessages(bossMetricsMsg);
  const items = player.items ?? [];
  const pot = items.filter((i) => i.kind === 'potion' || i.kind === 'healthstone');
  const defensive = items.filter((i) => i.kind === 'defensive');
  const detail = (xs: MetricItem[]) => xs.map((i) => t.unusedItem(i.name, i.count)).join(' · ');
  const pots = player.potDeaths ?? 0;
  const defensives = player.defensiveDeaths ?? 0;
  return (
    // duas casas fixas (pot, defensivo): mesmo vazia, a casa fica, para os números alinharem em coluna
    <span className="metric-items">
      {pots > 0 ? (
        <span className="metric-item" role="img" title={t.unusedPot(detail(pot))} aria-label={t.unusedPot(detail(pot))}>
          <FlaskConical size={14} strokeWidth={1.75} aria-hidden />
          <span className="tabular">{pots}×</span>
        </span>
      ) : (
        <span aria-hidden />
      )}
      {defensives > 0 ? (
        <span className="metric-item" role="img" title={t.unusedDefensives(detail(defensive))} aria-label={t.unusedDefensives(detail(defensive))}>
          <Shield size={14} strokeWidth={1.75} aria-hidden />
          <span className="tabular">{defensives}×</span>
        </span>
      ) : (
        <span aria-hidden />
      )}
    </span>
  );
}

/**
 * Quem errou (ou ajudou) numa métrica, com "+N" para abrir o resto. `value`/`note` = o número
 * forte e o texto ao lado de cada um (o resumo do boss conta pulls; a Evolução, noites).
 * `full`: tudo aberto, sem botão (o cartão de compartilhar).
 */
export function MetricPeople<P extends Pick<MetricPlayer, 'guid' | 'name' | 'class' | 'damage' | 'items' | 'potDeaths' | 'defensiveDeaths'>>({
  title,
  people,
  value,
  note,
  spell,
  yards = false,
  damage = false,
  tone,
  full = false,
  still = false,
  openKey,
}: {
  title: string;
  people: P[];
  value: (p: P) => string;
  note: (p: P) => string;
  /** a linha por extenso (tooltip e leitor de tela), quando `note` é curto como "14/14" */
  spell?: (p: P) => string;
  yards?: boolean;
  damage?: boolean;
  tone: 'bad' | 'good';
  full?: boolean;
  /** sem botão (o cartão de compartilhar): os primeiros e "+N" */
  still?: boolean;
  /** guarda o "+N" aberto (`summary.people.<boss>.<openKey>`), para a imagem da página abrir igual */
  openKey?: string;
}) {
  const t = useMessages(bossMetricsMsg);
  const [local, setLocal] = useState(false);
  const [saved, toggleSaved] = useCollapsed(`summary.people.${openKey ?? ''}`, false, true);
  const open = openKey ? saved : local;
  const setAll = (v: boolean) => (openKey ? v !== saved && toggleSaved() : setLocal(v));
  const stillMode = useStill();
  still = still || stillMode;
  const all = open || full;
  const shown = all ? people : people.slice(0, TOP);
  return (
    <div className={`metric-people ${yards ? 'metric-people-yards' : ''} ${damage ? 'metric-people-damage' : ''}`}>
      <span className="tile-label">{title}</span>
      <ul className="plain">
        {shown.map((p) => (
          <li key={p.guid} title={spell?.(p)} className={p.items && p.items.length > 0 ? 'with-items' : undefined}>
            <PlayerName name={p.name} guid={p.guid} cls={p.class} />
            <strong className={`tabular ${tone}`}>{value(p)}</strong>
            <span className="muted small tabular" aria-hidden={spell ? true : undefined}>{note(p)}</span>
            {spell && <span className="sr-only">{spell(p)}</span>}
            {damage && <span className="muted small tabular">{t.playerDamage(num(p.damage ?? 0))}</span>}
            {p.items && p.items.length > 0 && <UnusedItems player={p} />}
          </li>
        ))}
      </ul>
      {people.length > TOP && !all && still && <span className="muted small">{t.more(people.length - TOP)}</span>}
      {people.length > TOP && !full && !still && (
        <button className="btn ghost sm" onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? '−' : t.more(people.length - TOP)}
        </button>
      )}
    </div>
  );
}

function PeopleList({ title, people, openKey, stack = false, yards = false, damage = false, damageDone = false, noDef = false, tone }: { title: string; people: MetricPlayer[]; openKey: string; stack?: boolean; yards?: boolean; damage?: boolean; damageDone?: boolean; noDef?: boolean; tone: 'bad' | 'good' }) {
  const t = useMessages(bossMetricsMsg);
  // "81× · 14/14": a base é quantos pulls da métrica a pessoa jogou (jardas ficam como antes)
  const base = (p: MetricPlayer) => p.played ?? p.pulls;
  return (
    <MetricPeople
      title={title}
      people={people}
      tone={tone}
      openKey={openKey}
      yards={yards}
      damage={damage}
      value={(p) => (damageDone ? num(p.count) : yards ? t.yards(p.count) : stack ? t.ofPlayed(p.count, base(p)) : t.times(p.count))}
      note={(p) => (yards ? t.ghosts(p.max, p.count) : stack ? t.maxStacks(p.max) : t.ofPlayed(p.pulls, base(p)))}
      spell={
        yards
          ? undefined
          : (p) =>
              damageDone
                ? t.damageIn(p.pulls, base(p))
                : stack
                  ? t.stackIn(p.count, base(p), p.max)
                  : noDef
                    ? t.deathsIn(p.count, p.pulls, base(p))
                    : tone === 'good'
                      ? t.helpedIn(p.count, p.pulls, base(p))
                      : t.hitsIn(p.count, p.pulls, base(p))
      }
    />
  );
}

/** "m:ss" ou "ss" em segundos; null se não der. */
function parseClock(v: string): number | null {
  const m = v.trim().match(/^(?:(\d+):)?(\d{1,2})$/);
  if (!m) return null;
  return Number(m[1] ?? 0) * 60 + Number(m[2]);
}

/**
 * "Dano em alvo": escolhe o alvo (os mais batidos primeiro), de onde contar (início do pull ou de uma
 * fase) e a janela; cada combinação vira uma métrica (pode adicionar várias).
 */
function DamageWindowForm({ pulls, chosen, onAdd }: { pulls: Pull[]; chosen: string[]; onAdd: (key: string) => void }) {
  const t = useMessages(bossMetricsMsg);
  const targets = useMemo(() => damageTargets(pulls), [pulls]);
  const phases = useMemo(() => damagePhases(pulls), [pulls]);
  const [target, setTarget] = useState('');
  const [base, setBase] = useState('pull');
  const [from, setFrom] = useState('0:00');
  const [to, setTo] = useState('0:30');
  const a = parseClock(from);
  const b = parseClock(to);
  const valid = a != null && b != null && b > a;
  const pick = target || targets[0]?.target || '';
  const key = valid && pick ? damageWindowKey({ target: pick, base, from: a!, to: b! }) : null;
  return (
    <div className="dmg-form">
      <h4>
        {t.dmgTitle} <Hint>{t.dmgHint}</Hint>
      </h4>
      {targets.length === 0 ? (
        <p className="muted small">{t.dmgNoData}</p>
      ) : (
        <>
          <label className="dmg-field">
            <span className="small muted">{t.dmgTarget}</span>
            <select className="text-input sm" value={pick} onChange={(e) => setTarget(e.target.value)}>
              {targets.slice(0, 30).map((x) => (
                <option key={x.target} value={x.target}>
                  {x.target}
                </option>
              ))}
            </select>
          </label>
          <label className="dmg-field">
            <span className="small muted">{t.dmgBase}</span>
            <select className="text-input sm" value={base} onChange={(e) => setBase(e.target.value)}>
              <option value="pull">{t.dmgPull}</option>
              {phases.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <div className="dmg-window">
            <label className="dmg-field">
              <span className="small muted">{t.dmgFrom}</span>
              <input className="text-input sm tabular" inputMode="numeric" value={from} onChange={(e) => setFrom(e.target.value)} aria-invalid={a == null} />
            </label>
            <label className="dmg-field">
              <span className="small muted">{t.dmgTo}</span>
              <input className="text-input sm tabular" inputMode="numeric" value={to} onChange={(e) => setTo(e.target.value)} aria-invalid={b == null || !valid} />
            </label>
            <button className="btn sm" disabled={!key || chosen.includes(key)} onClick={() => key && onAdd(key)}>
              <Plus size={14} strokeWidth={2} aria-hidden /> {t.dmgAdd}
            </button>
          </div>
          {!valid && <p className="small bad">{t.dmgInvalid}</p>}
        </>
      )}
    </div>
  );
}
