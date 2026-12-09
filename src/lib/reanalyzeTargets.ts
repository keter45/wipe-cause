/**
 * Noites que dá para reanalisar: as do Warcraft Logs (`wcl:<códigos>`) e os logs locais que
 * ainda podem ser lidos (`logExists`). No site, um log local só entra enquanto o arquivo está
 * aberto na página; os outros ficam de fora e são contados em `skipped`.
 */
export function reanalyzeTargets(entries: { id: string; logPath: string; logExists: boolean }[], ids: Set<string>) {
  const paths: string[] = [];
  let skipped = 0;
  for (const e of entries) {
    if (!ids.has(e.id)) continue;
    if (e.logExists || e.logPath.startsWith('wcl:')) paths.push(e.logPath);
    else skipped++;
  }
  return { paths, skipped };
}
