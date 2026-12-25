import { useState } from 'react';
import type { GearItem, StartAura } from '../../types';
import { compareItems, combatPotions, SECONDARY, slotName, statLabel, talentDiff, type ItemRow, type Sample } from '../../lib/performance';
import { BLOODLUST_IDS, POWER_INFUSION } from '../../lib/cooldowns';
import { isFlask, isFood } from '../../lib/simProfile';
import { mmss } from '../../lib/format';
import { useTalentTree, type TalentTree } from '../../lib/talents';
import { useTooltip } from '../../lib/wowhead';
import { intlLocale, useMessages } from '../../i18n';
import { SpellIcon, SpellName } from '../SpellIcon';
import { PairBars } from '../ui/CompareBar';
import { causesMsg } from './causes.i18n';
import { perfViewMsg } from './perf.i18n';

/** O que cada um vestia e recebeu: itens diferentes, status em barras, buffs, consumíveis e talentos. `expanded`: sem botão (imagem de compartilhar). */
export function Character({ me, ref_, expanded = false }: { me: Sample; ref_: Sample; expanded?: boolean }) {
  const t = useMessages(causesMsg);
  return (
    <div className="character">
      <Items me={me} ref_={ref_} expanded={expanded} />
      <div className="char-side">
        <Stats me={me} ref_={ref_} />
        <Received me={me} ref_={ref_} />
      </div>
      <Talents me={me} ref_={ref_} />
      {!(me.player.setup && ref_.player.setup) && <p className="muted small">{t.noSetup}</p>}
    </div>
  );
}

const differs = (r: ItemRow) => r.mine?.itemId !== r.ref?.itemId || r.mine?.ilvl !== r.ref?.ilvl || r.missingEnchant || r.missingGems > 0;

/** Quem é cada número da coluna da direita. */
function Pair() {
  const v = useMessages(perfViewMsg);
  return (
    <span className="char-key muted small">
      {v.you} │ {v.refShort}
    </span>
  );
}

function Items({ me, ref_, expanded }: { me: Sample; ref_: Sample; expanded: boolean }) {
  const t = useMessages(causesMsg);
  const v = useMessages(perfViewMsg);
  const [all, setAll] = useState(false);
  const [a, b] = [me.player.setup, ref_.player.setup];
  if (!a || !b) return null;
  const rows = compareItems(a.items, b.items);
  const diff = rows.filter(differs).sort((x, y) => lack(y) - lack(x));
  const shown = all ? rows : diff;
  return (
    <section className="char-items">
      <h4>
        {t.items} <span className="muted small tabular">{diff.length}</span>
        {!expanded && diff.length < rows.length && (
          <button className="link small char-all" onClick={() => setAll(!all)} aria-pressed={all}>
            {all ? t.onlyDifferent : t.allItems}
          </button>
        )}
      </h4>
      {shown.length === 0 && <p className="muted small">{t.sameItems}</p>}
      {shown.length > 0 && (
        <ul className="plain char-gear">
          <li className="char-item muted small" aria-hidden>
            <span />
            <span>{v.you}</span>
            <span />
            <span className="char-item-ref">{v.reference}</span>
          </li>
          {shown.map((r) => {
            const d = r.mine && r.ref ? r.mine.ilvl - r.ref.ilvl : 0;
            return (
              <li key={r.slot} className="char-item">
                <span className="muted small">{slotName(r.slot)}</span>
                <ItemCell item={r.mine} missingEnchant={r.missingEnchant} missingGems={r.missingGems} />
                <strong className={`char-diff small tabular ${d <= -10 ? 'serious' : d < 0 ? 'warn' : d > 0 ? 'ok-text' : 'muted'}`} title={d !== 0 ? t.ilvlDiff(d) : undefined}>
                  {d === 0 ? '=' : `${d > 0 ? '+' : '−'}${Math.abs(d)}`}
                </strong>
                <span className="char-item-ref">
                  <ItemCell item={r.ref} />
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const lack = (r: ItemRow) => (r.ref?.ilvl ?? 0) - (r.mine?.ilvl ?? 0) + (r.missingEnchant ? 3 : 0) + r.missingGems * 3;

/** Status por inteiro: "1 mil" ao lado de 791 não dá para comparar. */
const whole = (n: number) => Math.round(n).toLocaleString(intlLocale());

function Stats({ me, ref_ }: { me: Sample; ref_: Sample }) {
  const t = useMessages(causesMsg);
  const [a, b] = [me.player.setup?.stats, ref_.player.setup?.stats];
  if (!a || !b) return null;
  const max = Math.max(1, ...SECONDARY.flatMap((s) => [a[s.key], b[s.key]]));
  return (
    <section>
      <h4>
        {t.stats} <Pair />
      </h4>
      {SECONDARY.map((s) => (
        <div key={s.key} className="char-stat">
          <span className="small">{statLabel(s.key)}</span>
          <PairBars you={a[s.key]} other={b[s.key]} max={max} label={t.count(statLabel(s.key), a[s.key], b[s.key])} />
          <span className="small tabular">
            {whole(a[s.key])} <span className="muted">│ {whole(b[s.key])}</span>
          </span>
        </div>
      ))}
    </section>
  );
}

const aura = (s: Sample, is: (a: StartAura) => boolean) => s.player.setup?.auras?.find(is);

/** Quantas vezes cada um recebeu ou usou, no tempo em que os dois estavam vivos; amarelo quando você tem menos. */
function Received({ me, ref_ }: { me: Sample; ref_: Sample }) {
  const t = useMessages(causesMsg);
  const v = useMessages(perfViewMsg);
  const until = Math.min(...[me, ref_].map((s) => s.player.aliveMs ?? s.pull.analyzedMs));
  const uses = (s: Sample, ids: number[]) => (s.player.buffsReceived ?? []).filter((b) => ids.includes(b.spellId) && b.t < until);
  const [mp, rp] = [me, ref_].map((s) => combatPotions(s).map((c) => ({ ...c, times: c.times.filter((x) => x < until) })));
  const count = (list: { times: number[] }[]) => list.reduce((n, c) => n + c.times.length, 0);
  const lust = uses(ref_, BLOODLUST_IDS)[0] ?? uses(me, BLOODLUST_IDS)[0];
  const rows: { name: string; spellId: number | null; you: number; ref: number; title?: string; has?: boolean }[] = [
    { name: lust?.name ?? 'Bloodlust', spellId: lust?.spellId ?? BLOODLUST_IDS[0], you: uses(me, BLOODLUST_IDS).length, ref: uses(ref_, BLOODLUST_IDS).length },
    { name: 'Power Infusion', spellId: POWER_INFUSION, you: uses(me, [POWER_INFUSION]).length, ref: uses(ref_, [POWER_INFUSION]).length },
    {
      name: rp[0]?.name ?? mp[0]?.name ?? v.potions,
      spellId: rp[0]?.spellId ?? mp[0]?.spellId ?? null,
      you: count(mp),
      ref: count(rp),
      title: [mp, rp].map((p, i) => `${i ? v.reference : v.you}: ${p.flatMap((c) => c.times).sort((a, b) => a - b).map(mmss).join(', ') || v.none}`).join(' · '),
    },
  ];
  // as auras do começo do pull: sem a lista de um dos dois, não dá para dizer que faltou
  if (me.player.setup?.auras?.length && ref_.player.setup?.auras?.length)
    for (const [is, label] of [
      [isFlask, t.flask],
      [isFood, t.food],
    ] as const) {
      const [a, b] = [aura(me, is), aura(ref_, is)];
      rows.push({ name: b?.name ?? a?.name ?? label, spellId: b?.spellId ?? a?.spellId ?? null, you: a ? 1 : 0, ref: b ? 1 : 0, has: true });
    }
  const shown = rows.filter((r) => r.you + r.ref > 0);
  const show = (n: number, has?: boolean) => (has ? (n ? '✓' : '—') : n);
  if (!shown.length) return null;
  return (
    <section>
      <h4>
        {t.received} <Pair />
      </h4>
      <ul className="plain char-have">
        {shown.map((r) => (
          <li key={r.name} title={r.title ?? t.count(r.name, r.you, r.ref)}>
            {r.spellId != null ? <SpellName spellId={r.spellId} name={r.name} size={18} /> : r.name}
            <span className="small tabular">
              <strong className={r.you < r.ref ? 'warn' : ''}>{show(r.you, r.has)}</strong> <span className="muted">│ {show(r.ref, r.has)}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Talents({ me, ref_ }: { me: Sample; ref_: Sample }) {
  const { tree, error } = useTalentTree(me.player.specId);
  const c = useMessages(causesMsg);
  const t = useMessages(perfViewMsg);
  const [a, b] = [me.player.setup, ref_.player.setup];
  if (!a || !b) return null;
  const d = talentDiff(a.talents, b.talents);
  const same = d.onlyMine.length + d.onlyRef.length + d.rank.length === 0;
  return (
    <section className="char-talents">
      <h4>{c.talents}</h4>
      {same && <p className="muted small">{t.sameTalents}</p>}
      <div className="talent-diff">
        {d.onlyMine.length > 0 && <TalentList title={t.onlyYou} list={d.onlyMine} tree={tree} />}
        {d.onlyRef.length > 0 && <TalentList title={t.onlyRef} list={d.onlyRef} tree={tree} />}
        {d.rank.length > 0 && (
          <div>
            <span className="muted small">{t.rankDiff}</span>
            <ul className="plain talent-list">
              {d.rank.map(([m, r]) => {
                const tl = tree?.get(m[1]);
                return (
                  <li key={m[1]}>
                    {tl ? <SpellName spellId={tl.spellId} icon={tl.icon} name={tl.name} size={18} /> : <span className="muted">{t.talentN(m[1])}</span>}
                    <span className="small tabular">
                      {m[2]} → {r[2]}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
      {error && <p className="muted small">{t.noTalentNames(error)}</p>}
    </section>
  );
}

function TalentList({ title, list, tree }: { title: string; list: [number, number, number][]; tree: TalentTree | null }) {
  const m = useMessages(perfViewMsg);
  return (
    <div>
      <span className="muted small">{title}</span>
      <ul className="plain talent-list">
        {list.map(([node, entry, rank]) => {
          const t = tree?.get(entry);
          return (
            <li key={`${node}:${entry}`}>
              {t ? <SpellName spellId={t.spellId} icon={t.icon} name={t.name} size={18} /> : <span className="muted">{m.talentN(entry)}</span>}
              {t && t.maxRanks > 1 && <span className="muted small tabular">{rank}/{t.maxRanks}</span>}
              {t?.tree === 'hero' && <span className="chip mech">{m.hero}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ItemCell({ item, missingEnchant, missingGems }: { item: GearItem | null; missingEnchant?: boolean; missingGems?: number }) {
  const tip = useTooltip(item?.itemId ?? -1, !!item, 'item');
  const m = useMessages(perfViewMsg);
  if (!item) return <span className="muted">—</span>;
  return (
    <span className="item-cell">
      <SpellIcon spellId={item.itemId} kind="item" size={20} />
      <span className={`item-name q${tip?.quality ?? ''}`} title={tip?.name}>
        {tip?.name ?? m.itemN(item.itemId)}
      </span>
      {missingEnchant && <span className="chip">{m.noEnchant}</span>}
      {!!missingGems && <span className="chip">{m.missingGems(missingGems)}</span>}
      <span className="item-ilvl small tabular">{item.ilvl}</span>
    </span>
  );
}
