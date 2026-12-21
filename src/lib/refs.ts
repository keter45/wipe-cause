// As referências dos tops (src/data/bench) e dos healers (src/data/heal-refs), um arquivo por spec,
// baixadas só quando uma tela as usa: juntas eram dois terços do JavaScript da abertura. Quem compara
// (bench.ts, healer.ts) lê daqui na hora; a tela espera a spec com <RefsGate>.

import type { SpecBench } from './bench';
import type { SpecRefs } from './healer';
import { SPEC_NAMES } from './specs';

const benchFiles = import.meta.glob<SpecBench>('../data/bench/*.json', { import: 'default' });
const healFiles = import.meta.glob<SpecRefs>('../data/heal-refs/*.json', { import: 'default' });

const benches = new Map<number, SpecBench>();
const heals = new Map<number, SpecRefs>();

type SpecId = number | null | undefined;

export const specBench = (specId: SpecId): SpecBench | undefined => (specId != null ? benches.get(specId) : undefined);
export const specHealRefs = (specId: SpecId): SpecRefs | undefined => (specId != null ? heals.get(specId) : undefined);

/** Os arquivos da spec: "hunter-beast-mastery.json" (classe junta, spec com traço; em SPEC_NAMES é "BeastMastery"). */
function filesOf(specId: number) {
  const s = SPEC_NAMES[specId];
  if (!s) return { bench: undefined, heal: undefined };
  const file = `${s.class.toLowerCase()}-${s.spec.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()}.json`;
  return { bench: benchFiles[`../data/bench/${file}`], heal: healFiles[`../data/heal-refs/${file}`] };
}

/** A spec já está na memória (ou não tem referência nenhuma para baixar). */
export function refsReady(specId: SpecId): boolean {
  if (specId == null) return true;
  const f = filesOf(specId);
  return (!f.bench || benches.has(specId)) && (!f.heal || heals.has(specId));
}

const loading = new Map<number, Promise<void>>();

/** Baixa as referências das specs. Falhou (sem rede, versão nova no ar): rejeita, e chamar de novo tenta outra vez. */
export async function loadRefs(specIds: SpecId[]): Promise<void> {
  await Promise.all(
    [...new Set(specIds)].map((id) => {
      if (id == null || refsReady(id)) return;
      const f = filesOf(id);
      const p =
        loading.get(id) ??
        Promise.all([f.bench?.().then((b) => void benches.set(id, b)), f.heal?.().then((h) => void heals.set(id, h))])
          .then(() => {})
          .finally(() => loading.delete(id));
      loading.set(id, p);
      return p;
    }),
  );
}

/** Todas as specs com referência (calibração e testes). */
export async function loadAllRefs(): Promise<{ benches: SpecBench[]; heals: SpecRefs[] }> {
  await loadRefs(Object.keys(SPEC_NAMES).map(Number));
  return { benches: [...benches.values()], heals: [...heals.values()] };
}

/** Quantos arquivos existem, para o teste conferir que nenhum ficou sem dono. */
export const refFileCount = { benches: Object.keys(benchFiles).length, heals: Object.keys(healFiles).length };
