import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FirstRun, type Acl, type FolderWay } from './FirstRun';
import { SetupContext, type SetupStatus } from '../lib/setup';
import type { LogsScan } from '../lib/api';
import { messagesOf } from '../i18n';
import { firstRunMsg } from './FirstRun.i18n';

const t = messagesOf(firstRunMsg);
const noFolder: LogsScan = { dir: null, source: 'none', files: [], warning: null };
const folder: LogsScan = { dir: 'Logs', source: 'settings', files: [{ path: 'a.txt', name: 'a.txt', size: 1, modifiedMs: 1, folder: null, peek: null }], warning: null };
const status = (user: string | null): SetupStatus => ({
  logsDir: null,
  logsSource: 'none',
  wcrDir: null,
  discord: null,
  ai: null,
  wcl: { configured: !!user, clientId: null, loginAvailable: true, user: user ? { name: user, guilds: [] } : null } as SetupStatus['wcl'],
  openWithWow: false,
  wcrCloud: null,
});

function render(scan: LogsScan, acl: Acl, way: FolderWay, user: string | null) {
  return renderToStaticMarkup(
    <SetupContext.Provider value={{ status: status(user), reload: async () => {}, openSettings: () => {} }}>
      <FirstRun scan={scan} acl={acl} way={way} onChooseFolder={() => {}} onContinueFolder={() => {}} onOpenFile={() => {}} />
    </SetupContext.Provider>,
  );
}
const primaries = (html: string) => html.match(/class="btn primary"/g)?.length ?? 0;

describe('primeira visita no site', () => {
  it('nada pronto (Chrome): os 3 passos, um primário só (a pasta), o opcional embaixo', () => {
    const html = render(noFolder, 'unknown', 'pick', null);
    expect(html).toContain(t.title);
    expect(html.match(/class="first-run-step /g)).toHaveLength(3);
    expect(html).toContain(`btn primary">`);
    expect(primaries(html)).toBe(1);
    expect(html).toMatch(new RegExp(`btn primary">.*?${t.chooseFolder}`));
    expect(html).toContain(t.optional);
    expect(html).not.toContain(t.dropTarget);
  });

  it('Firefox: o alvo de soltar no lugar do botão de escolher', () => {
    const html = render(noFolder, 'unknown', 'drop', null);
    expect(html).toContain(t.dropTarget);
    expect(html).not.toContain(t.chooseFolder);
  });

  it('com a pasta: o passo 2 recolhe com o número de logs e o primário passa para o Warcraft Logs', () => {
    const html = render(folder, 'on', 'pick', null);
    expect(html.match(/first-run-step done/g)).toHaveLength(2);
    expect(html).toContain(t.folderReady(1));
    expect(primaries(html)).toBe(1);
    expect(html).toMatch(new RegExp(`btn primary">.*?${t.wclSignIn}`));
  });

  it('a pasta pedindo permissão de novo: o passo 2 mostra Continuar', () => {
    const html = render({ ...folder, access: 'prompt', files: [] }, 'unknown', 'pick', null);
    expect(html).toContain(t.continueFolder('Logs'));
  });

  it('os três prontos: uma linha de status; log sem o Advanced mostra o aviso e o caminho', () => {
    const ok = render(folder, 'on', 'pick', 'Vine');
    expect(ok).toContain('first-run-strip');
    expect(ok).not.toContain(t.title);
    expect(ok).toContain(t.wclReady('Vine'));
    const off = render(folder, 'off', 'pick', 'Vine');
    expect(off).toContain(t.aclOff);
    expect(off).toContain('Advanced Combat Logging</kbd>');
  });
});
