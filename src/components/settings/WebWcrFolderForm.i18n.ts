import { defineMessages } from '../../i18n';

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export const webWcrFolderMsg = defineMessages(
  {
    none: 'Escolha a pasta de gravações do Warcraft Recorder. Os vídeos tocam direto do seu PC, sem enviar nada pela internet.',
    sessionOnly: 'nesta sessão',
    sessionHint: 'Neste navegador, será preciso escolher a pasta novamente ao recarregar a página.',
    needsPermission: 'O navegador pede confirmação para ler esta pasta novamente.',
    allow: 'Permitir acesso',
    pick: 'Escolher pasta…',
    change: 'Trocar pasta…',
    remove: 'Remover',
    found: (n: number) => `${n} ${plural(n, 'vídeo de encontro encontrado', 'vídeos de encontros encontrados')}`,
  },
  {
    none: 'Choose your Warcraft Recorder recordings folder. Videos play directly from your PC without uploading anything.',
    sessionOnly: 'this session',
    sessionHint: 'In this browser, you will need to choose the folder again after reloading the page.',
    needsPermission: 'The browser asks you to confirm read access to this folder again.',
    allow: 'Allow access',
    pick: 'Choose folder…',
    change: 'Change folder…',
    remove: 'Remove',
    found: (n: number) => `${n} encounter video${n === 1 ? '' : 's'} found`,
  },
);
