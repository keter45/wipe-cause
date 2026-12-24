// Leitura da resposta de uma página de eventos do Warcraft Logs. Fica fora do worker para ser testada
// sem o núcleo em WASM.

export type Page = { errors: string[] } | { next: number | null; data: unknown[] };

/** A lista de eventos e o começo da próxima página, ou os erros da API. */
export function readPage(text: string): Page {
  const json = JSON.parse(text);
  const errors: string[] = (json.errors ?? []).map((e: { message?: string }) => e.message).filter(Boolean);
  if (errors.length) return { errors };
  const events = json.data?.reportData?.report?.events ?? {};
  // sem a lista (report nulo, sem `errors`) não é uma página vazia: o fight iria para o cache como completo
  if (!Array.isArray(events.data)) return { errors: ['answer without events'] };
  return { next: events.nextPageTimestamp ?? null, data: events.data };
}
