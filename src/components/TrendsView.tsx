import { useMemo, useState } from 'react';
import { RefreshCw, RotateCw } from 'lucide-react';
import { inWeb, type HistoryEntry } from '../lib/api';
import { loadNights, nightsKey, useCached, useKept, useSticky } from '../lib/pageCache';
import { reanalyzeTargets } from '../lib/reanalyzeTargets';
import { buildTrends, byGroup, trendBosses, type NightInput } from '../lib/trends';
import { scopeNights, tierLabel, useTier } from '../lib/tierScope';
import { bossKey } from '../lib/night';
import { useViewedNights } from '../lib/mechanicView';
import { withErrorBoundary } from './ErrorBoundary';
import { BossName } from './Names';
import { messagesOf, useMessages } from '../i18n';
import { trendsViewMsg } from './TrendsView.i18n';
import { TrendsBody } from './TrendsPanels';
import { ShareMenu } from './share/ShareMenu';
import { evolutionPosts } from '../lib/sharePosts';

/**
 * Evolução entre noites de um boss: progresso, causas de wipe por noite e o que se repete com
 * cada player. Usa todas as análises salvas no histórico.
 */
interface TrendsViewProps {
  /** noites salvas: o "Reanalisar as noites deste boss" usa o logPath de cada uma */
  history?: HistoryEntry[];
  /** roda o lote do "Analisar todos" (no app e no site) */
  onReanalyzeAll?: (paths: string[]) => Promise<void>;
  busy?: boolean;
  /** false no link de visualização, que não analisa nada */
  canReanalyzeAll?: boolean;
}

function TrendsViewInner({ history = [], onReanalyzeAll, busy = false, canReanalyzeAll = false }: TrendsViewProps) {
  const t = useMessages(trendsViewMsg);
  // as noites ficam guardadas: voltar para a Evolução não relê o histórico (src/lib/pageCache.ts);
  // relê quando o histórico muda ou no Atualizar
  const [reload, setReload] = useState(0);
  const loaded = useCached<NightInput[]>(nightsKey(history), loadNights, reload);
  const viewed = useViewedNights(loaded.data);
  // só o tier do escopo (docs/designs/raid-tiers.md), sem os pulls de PTR depois do lançamento
  const tier = useTier(history);
  const nights = useKept('trends:tier', [viewed, tier], () => (viewed ? scopeNights(viewed, tier) : null));
  const error = loaded.error;
  const [boss, setBoss] = useSticky<string | null>('trends:boss', null);
  const [confirming, setConfirming] = useState(false);

  async function reanalyzeAll() {
    setConfirming(false);
    if (!onReanalyzeAll || reanalyze.paths.length === 0) return;
    await onReanalyzeAll(reanalyze.paths);
    setReload((n) => n + 1);
  }

  // a Evolução é da raid da guilda; noites com outros personagens e gente aleatória ficam à parte
  const [withPug, setWithPug] = useSticky('trends:pug', false);
  const grouped = useKept('trends:grouped', [nights, withPug], () => (nights ? byGroup(nights, withPug ? 'all' : 'guild') : null));
  const bosses = useKept('trends:bosses', [grouped], () => (grouped ? trendBosses(grouped.nights) : []));
  // sem escolha: o boss com mais pulls entre os que têm duas noites (a progressão do momento)
  const busiest = [...bosses].sort((a, b) => b.pulls - a.pulls);
  // o boss escolhido fica lembrado; se sumiu do histórico, volta para o padrão
  const chosen = boss && bosses.some((b) => b.key === boss) ? boss : null;
  const selected = chosen ?? busiest.find((b) => b.nights >= 2)?.key ?? busiest[0]?.key ?? null;
  const bossName = bosses.find((b) => b.key === selected)?.name ?? selected ?? '';
  // reports do WCL e logs que ainda dá para ler (no site, só os abertos na página); o resto fica de fora.
  // Só entram as noites salvas que têm pulls do boss + dificuldade selecionados
  const reanalyze = useMemo(() => {
    const ids = new Set<string>();
    if (selected && nights) {
      for (const n of nights) {
        if (n.pulls.some((p) => bossKey(p) === selected)) ids.add(n.id);
      }
    }
    return reanalyzeTargets(history, ids);
  }, [history, nights, selected]);
  const noneReadable = reanalyze.paths.length === 0;
  // uma linha por dificuldade (Mythic, Heroic...), cada uma na ordem da raide
  const rows = useMemo(() => {
    const out: { id: number; name: string; bosses: typeof bosses }[] = [];
    for (const b of bosses) {
      const row = out.find((r) => r.id === b.difficultyId);
      if (row) row.bosses.push(b);
      else out.push({ id: b.difficultyId, name: b.difficultyName, bosses: [b] });
    }
    return out;
  }, [bosses]);
  const trends = useKept('trends:build', [grouped, selected], () => (grouped && selected ? buildTrends(grouped.nights, selected) : null));

  return (
    <div className="night trends">
      <header className="night-head">
        <h2>{t.title}</h2>
        <span className="night-head-scope">{tierLabel(tier)}</span>
        <span className="muted small">{t.subtitle}</span>
        <span className="topbar-spacer" />
        {canReanalyzeAll && onReanalyzeAll && (!noneReadable || reanalyze.skipped > 0) && (
          <button
            className="btn sm"
            disabled={busy || noneReadable}
            onClick={() => setConfirming(true)}
            title={noneReadable ? t.reanalyzeBossNone(reanalyze.skipped, inWeb) : t.reanalyzeBossTitle(bossName)}
          >
            <RotateCw size={14} strokeWidth={1.5} aria-hidden /> {t.reanalyzeBoss}
          </button>
        )}
        <button className="icon-btn" onClick={() => setReload((n) => n + 1)} disabled={loaded.state === 'loading'} title={t.refreshTitle} aria-label={t.refresh}>
          <RefreshCw size={16} strokeWidth={1.5} aria-hidden className={loaded.state === 'loading' && nights ? 'spin' : undefined} />
        </button>
        {trends && trends.nights.length > 0 && <ShareMenu posts={(detail) => evolutionPosts(trends, selected ?? bossName, detail)} />}
        {grouped && grouped.pugPulls > 0 && (
          <label className="trends-pug small" title={t.withPugTitle}>
            <input type="checkbox" checked={withPug} onChange={(e) => setWithPug(e.target.checked)} /> {t.withPug(grouped.pugPulls)}
          </label>
        )}
      </header>

      {confirming && (
        <div className="night-confirm trends-reanalyze-confirm">
          <p className="small">{t.reanalyzeBossConfirm(bossName, reanalyze.paths.length, reanalyze.skipped, inWeb)}</p>
          <div className="night-actions">
            <button className="btn primary sm" disabled={busy} onClick={reanalyzeAll}>
              <RotateCw size={14} strokeWidth={1.5} aria-hidden /> {t.reanalyzeAllConfirm}
            </button>
            <button className="btn ghost sm" onClick={() => setConfirming(false)}>
              {t.cancel}
            </button>
          </div>
        </div>
      )}

      {error && <div className="error">{t.error(error)}</div>}
      {!nights && !error && <p className="muted">{t.reading}</p>}
      {nights && bosses.length === 0 && <p className="muted">{viewed && viewed.length > 0 ? t.emptyTier(tierLabel(tier)) : t.empty}</p>}

      {rows.length > 0 && (
        <div className="trends-bosses" role="tablist" aria-label={t.boss}>
          {rows.map((r) => (
            <div key={r.id} className="trends-difficulty">
              <span className="tile-label">{[14, 15, 16, 17].includes(r.id) ? r.name : t.otherDifficulty}</span>
              <div className="chips">
                {r.bosses.map((b) => (
                  <button key={b.key} role="tab" aria-selected={b.key === selected} className={b.key === selected ? 'active' : ''} onClick={() => setBoss(b.key)} title={b.key}>
                    <BossName encounterId={b.encounterId} name={b.name} size={16} />
                    <span className="muted">{t.nights(b.nights)}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {trends && trends.nights.length < 2 && (
        <p className="muted">{t.oneNight(selected ?? '')}</p>
      )}
      {trends && trends.nights.length >= 1 && <TrendsBody tr={trends} />}
    </div>
  );
}

export const TrendsView = withErrorBoundary(TrendsViewInner, () => messagesOf(trendsViewMsg).errorScope);
