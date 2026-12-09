import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DirEntry, FileEntry } from './folder';

const db = new Map<string, unknown>();
vi.mock('./store', () => ({
  idbGet: async (k: string) => db.get(k),
  idbSet: async (k: string, v: unknown) => void db.set(k, v),
  idbDel: async (k: string) => void db.delete(k),
  idbKeys: async (p: string) => [...db.keys()].filter((k) => k.startsWith(p)),
}));

const { chooseFolder, allowFolder, folderScan, folderFile, newestLiveLog, isCombatLog, setDroppedFolder, setPickedFolder, folderIsSnapshot, forgetDroppedFolder } = await import('./folder');
type DropDir = Parameters<typeof setDroppedFolder>[0];
const { reopenFile } = await import('./files');

/** Arquivo de mentira: `text()` é lido de novo a cada getFile (o log pode crescer). */
const file = (name: string, text: () => string, modified: number): FileEntry => ({
  kind: 'file',
  name,
  getFile: async () => new File([text()], name, { lastModified: modified }),
});

/** Pasta de mentira: `state` = permissão atual; `ask` = resposta ao pedido. */
function folder(name: string, entries: (FileEntry | DirEntry)[], state: PermissionState = 'granted', ask: PermissionState = 'granted'): DirEntry & { state: PermissionState } {
  const d = {
    kind: 'directory' as const,
    name,
    state,
    async *values() {
      yield* entries;
    },
    queryPermission: async () => d.state,
    requestPermission: async () => (d.state = ask),
  };
  return d;
}

let picked: DirEntry | Error | null = null;
const pick = vi.fn(async () => {
  if (picked instanceof Error) throw picked;
  return picked;
});
vi.stubGlobal('window', { showDirectoryPicker: pick });

const peek = { firstMs: 1, lastMs: 2, encounters: [{ encounterId: 3492, name: "Ula'tek", difficultyId: 16, difficultyName: 'Mythic', dungeon: false, pulls: 1, kills: 0, starts: [1] }] };

describe('pasta de logs no site', () => {
  beforeEach(() => {
    db.clear();
    picked = null;
    forgetDroppedFolder();
  });

  it('o mesmo filtro de combat log do app', () => {
    expect(isCombatLog('WoWCombatLog-120926_203000.txt')).toBe(true);
    expect(isCombatLog('Archive-WoWCombatLog-120226_203000.txt')).toBe(true);
    expect(isCombatLog('Split-2026-12-09T21.txt')).toBe(true);
    expect(isCombatLog('WoWCombatLog.zip')).toBe(false);
    expect(isCombatLog('Config.wtf')).toBe(false);
  });

  it('sem pasta escolhida: a tela de abrir arquivo', async () => {
    expect(await folderScan()).toEqual({ dir: null, source: 'none', files: [], warning: null });
  });

  it('cancelar o seletor não guarda nada', async () => {
    picked = new DOMException('cancelado', 'AbortError');
    expect(await chooseFolder()).toBeNull();
    expect(db.has('log-folder')).toBe(false);
  });

  it('lista os logs da pasta e da warcraftlogsarchive, do mais novo, com o peek guardado', async () => {
    const archive = folder('warcraftlogsarchive', [file('Archive-WoWCombatLog-120226_203000.txt', () => 'a', 100)]);
    picked = folder('Logs', [file('WoWCombatLog-120926_203000.txt', () => 'bb', 300), file('Config.txt', () => 'x', 400), file('WoWCombatLog-120726_203000.txt', () => 'c', 200), archive]);
    expect(await chooseFolder()).toBe('Logs');
    db.set("log-peek:WoWCombatLog-120726_203000.txt", { size: 1, modifiedMs: 200, peek });
    db.set("log-peek:WoWCombatLog-120926_203000.txt", { size: 1, modifiedMs: 300, peek }); // cresceu: ler de novo

    const scan = await folderScan();
    expect(scan.dir).toBe('Logs');
    expect(scan.warning).toBeNull();
    expect(scan.files.map((f) => [f.path, f.folder, f.size])).toEqual([
      ['WoWCombatLog-120926_203000.txt', null, 2],
      ['WoWCombatLog-120726_203000.txt', null, 1],
      ['Archive-WoWCombatLog-120226_203000.txt', 'warcraftlogsarchive', 1],
    ]);
    expect(scan.files.map((f) => f.peek != null)).toEqual([false, true, false]);
  });

  it('pasta que não é a Logs: avisa, sem bloquear', async () => {
    picked = folder('_retail_', [file('WoWCombatLog-1.txt', () => 'a', 1)]);
    await chooseFolder();
    const scan = await folderScan();
    expect(scan.files).toHaveLength(1);
    expect(scan.warning).toMatch(/_retail_/);
  });

  it('voltar outro dia sem "permitir sempre": pede um clique e depois lista', async () => {
    const logs = folder('Logs', [file('WoWCombatLog-1.txt', () => 'a', 1)], 'prompt', 'granted');
    db.set('log-folder', logs);
    expect(await folderScan()).toMatchObject({ dir: 'Logs', files: [], access: 'prompt' });
    // sem a permissão, nada é lido nem pedido por baixo
    expect(await folderFile('WoWCombatLog-1.txt')).toBeNull();
    expect(await allowFolder()).toBe(true);
    expect((await folderScan()).files).toHaveLength(1);
  });

  it('o log da raid é lido de novo a cada vez (cresce durante a raid)', async () => {
    let text = 'a';
    db.set('log-folder', folder('Logs', [file('WoWCombatLog-2.txt', () => text, 5), file('WoWCombatLog-1.txt', () => 'old', 1)]));
    expect((await folderFile('WoWCombatLog-2.txt'))?.size).toBe(1);
    text = 'abc';
    expect((await folderFile('WoWCombatLog-2.txt'))?.size).toBe(3);
    // reanalisar e o replay usam a pasta, sem abrir o arquivo de novo
    expect((await reopenFile('WoWCombatLog-2.txt'))?.size).toBe(3);
  });

  it('o log ao vivo é o WoWCombatLog mais novo da pasta, nunca o da warcraftlogsarchive', async () => {
    const archive = folder('warcraftlogsarchive', [file('Archive-WoWCombatLog-9.txt', () => 'z', 999)]);
    db.set('log-folder', folder('Logs', [file('WoWCombatLog-1.txt', () => 'a', 1), file('Split-x.txt', () => 's', 50), file('WoWCombatLog-2.txt', () => 'b', 10), archive]));
    expect((await newestLiveLog())?.name).toBe('WoWCombatLog-2.txt');
  });

  it('Firefox: a pasta arrastada lista os logs e vê o log crescer e log novo (relida a cada vez)', async () => {
    let live = 'abc';
    const names = ['WoWCombatLog-120926_203000.txt', 'Config.wtf'];
    let reads = 0;
    // entradas de mentira como as do Firefox: cada createReader lê a pasta como ela está agora, em lotes
    const fileEntry = (name: string, modified: number) => ({
      isFile: true as const,
      isDirectory: false as const,
      name,
      file: (ok: (f: File) => void) => ok(new File([name.endsWith('203000.txt') ? live : 'x'], name, { lastModified: modified })),
    });
    const dir = {
      isFile: false as const,
      isDirectory: true as const,
      name: 'Logs',
      createReader: () => {
        reads++;
        const batches = [names.slice(0, 1).map((n) => fileEntry(n, 100)), names.slice(1).map((n) => fileEntry(n, 200)), []];
        return { readEntries: (ok: (b: ReturnType<typeof fileEntry>[]) => void) => ok(batches.shift() ?? []) };
      },
    };
    expect(setDroppedFolder(dir as DropDir)).toBe('Logs');

    const scan = await folderScan();
    expect(scan.dir).toBe('Logs');
    expect(scan.access).toBeUndefined();
    expect(scan.files.map((f) => [f.path, f.size])).toEqual([['WoWCombatLog-120926_203000.txt', 3]]);

    live = 'abcdef';
    expect((await newestLiveLog())?.size).toBe(6);
    names.push('WoWCombatLog-121026_200000.txt');
    // log novo (data 200, o de antes é 100): vira o log ao vivo
    expect((await newestLiveLog())?.name).toBe('WoWCombatLog-121026_200000.txt');
    expect(reads).toBeGreaterThanOrEqual(3);
    expect((await folderFile('WoWCombatLog-121026_200000.txt'))?.size).toBe(1);

    // escolher pelo seletor troca a arrastada
    picked = folder('Logs2', []);
    await chooseFolder();
    expect((await folderScan()).dir).toBe('Logs2');
  });

  it('Firefox: a pasta do botão (webkitdirectory) lista a pasta e a subpasta, marcada como cópia', async () => {
    const at = (path: string, text: string, modified: number) => Object.assign(new File([text], path.split('/').pop()!, { lastModified: modified }), { webkitRelativePath: path });
    expect(
      setPickedFolder([
        at('Logs/WoWCombatLog-120926_203000.txt', 'abc', 300),
        at('Logs/Config.wtf', 'x', 400),
        at('Logs/warcraftlogsarchive/Archive-WoWCombatLog-120226_203000.txt', 'a', 100),
      ]),
    ).toBe('Logs');
    expect(folderIsSnapshot()).toBe(true);
    const scan = await folderScan();
    expect(scan.snapshot).toBe(true);
    expect(scan.files.map((f) => [f.path, f.folder])).toEqual([
      ['WoWCombatLog-120926_203000.txt', null],
      ['Archive-WoWCombatLog-120226_203000.txt', 'warcraftlogsarchive'],
    ]);
    expect((await folderFile('WoWCombatLog-120926_203000.txt'))?.size).toBe(3);
    // arrastar depois troca para a pasta que serve ao ao vivo
    setDroppedFolder(folder('Logs', []));
    expect(folderIsSnapshot()).toBe(false);
    expect((await folderScan()).snapshot).toBeUndefined();
  });
});
