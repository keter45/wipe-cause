import { defineMessages } from '../../i18n';
import { glossary as G } from '../../i18n/glossary';

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export const settingsMsg = defineMessages(
  {
    title: 'Configurações',
    intro: 'O essencial para analisar e as integrações opcionais. Tudo fica só neste PC.',
    introWeb: 'O essencial para analisar e as integrações opcionais. Tudo fica só neste navegador.',
    language: 'Idioma',
    languageDesc: 'Muda na hora, em todas as telas.',
    actions: { setUp: 'Configurar', edit: 'Editar', how: 'Como ligar', close: 'Fechar' },
    systemLanguage: (name: string) => `Do sistema: ${name}`,
    logsMissing: 'Falta a pasta de logs',
    wclMissing: 'Falta entrar no Warcraft Logs',
    essentialReady: 'Essencial pronto',
    integrationsOn: (done: number, total: number) => (
      <>
        <span className="tabular">
          {done} de {total}
        </span>{' '}
        integrações ligadas
      </>
    ),
    logsFound: (n: number) => `${n} combat log${n === 1 ? '' : 's'} na pasta`,
    videosFound: (n: number) => `${n} ${plural(n, 'vídeo de encontro encontrado', 'vídeos de encontros encontrados')}`,
    groups: {
      general: 'Geral',
      essential: 'Logs do WoW',
      essentialHint: 'Obrigatório: é daqui que vem a análise.',
      essentialWeb: 'Essencial',
      essentialWebHint: 'A pasta de logs e a conta do Warcraft Logs.',
      integrations: 'Integrações',
      integrationsHint: 'Opcionais: cada uma liga um recurso a mais.',
      about: 'Sobre',
    },
    logs: {
      title: G.pt.logsFolder,
      desc: 'Onde o jogo grava os WoWCombatLog*.txt.',
      missing: 'Falta configurar',
      detected: 'Detectada',
      configured: 'Configurada',
      pickTitle: 'Pasta de logs do WoW (World of Warcraft\\_retail_\\Logs)',
      detectedLabel: 'instalação do WoW',
      descWeb: 'A pasta Logs do WoW: a lista de noites e o ao vivo, sem abrir log por log.',
      webOptional: 'Opcional',
      webNeedsClick: 'Precisa de um clique',
      webCount: (n: number) => `${n} ${n === 1 ? 'log' : 'logs'}`,
      webChoose: 'Escolher a pasta Logs',
      webChange: 'Trocar pasta',
      webContinue: 'Continuar com a pasta',
      webDragIt: 'Arraste a pasta',
      webDropHint: 'Arraste World of Warcraft\\_retail_\\Logs do Explorer para a página. Neste navegador a pasta vale até recarregar; o site só lê a pasta e nenhum log sai do seu PC.',
      webDropTarget: 'Solte a pasta Logs em qualquer lugar da página',
      webHint: 'Escolha World of Warcraft\\_retail_\\Logs. O site só lê a pasta, neste navegador; nenhum log sai do seu PC.',
    },
    game: {
      title: 'Combat log no jogo',
      desc: 'Ligar o log e o Advanced Combat Logging no jogo.',
      on: 'Ligado no log aberto',
      off: 'Desligado no log aberto',
      check: 'Confira no jogo',
      step1: () => (
        <>
          No jogo: <em>Opções → Rede → Advanced Combat Logging</em> ligado (uma vez só). Sem ele, HP, recap das mortes e posições ficam incompletos.
        </>
      ),
      step2: () => (
        <>
          Antes do primeiro pull da noite, digite <code>/combatlog</code> no chat (ou use um addon que liga sozinho na raid).
        </>
      ),
      step3: 'O log vai para a pasta acima; depois é só abrir em “Nova análise” ou ligar o modo ao vivo.',
    },
    startup: {
      title: 'Ao vivo quando o WoW abrir',
      desc: 'Abriu o jogo, o app abre na bandeja e já acompanha a raid.',
    },
    on: 'Ligado',
    off: 'Desligado',
    cutoff: {
      title: 'Corte de mortes',
      desc: 'Depois da N-ésima morte, o resto do pull não conta.',
      stepper: 'Padrão para logs novos. 0 = conta tudo.',
      note: 'Vale para os próximos logs. Para mudar só o log aberto, use o contador no topo (ele reanalisa na hora).',
    },
    wcl: {
      desc: 'Noites da guilda sem o log no PC, os tops da spec e o parse de cada um.',
      connectedAs: (name: string) => `Conectado: ${name}`,
      connected: 'Conectado',
      notConnected: 'Não conectado',
    },
    videos: {
      title: 'Vídeos do Warcraft Recorder',
      desc: 'O gatilho do wipe e cada morte no vídeo — o seu e o da guilda.',
      folderFound: 'Pasta encontrada',
      needsPermission: 'Permitir acesso',
      cloud: (guild: string) => `Nuvem: ${guild}`,
      noFolder: 'Sem pasta',
      pickTitle: 'Pasta de vídeos do Warcraft Recorder',
      detectedLabel: 'pasta do Warcraft Recorder',
    },
    discord: {
      desc: 'O resumo de cada pull no canal da raid.',
      descWeb: 'Envie pelo menu Compartilhar. O envio de cada pull é só no app.',
    },
    ai: {
      title: 'Perguntar à IA',
      desc: 'Perguntas sobre o pull a um provedor gratuito ou local.',
      configured: 'Configurada',
      notConfigured: 'Não configurada',
    },
    about: {
      checking: 'Procurando…',
      latest: G.pt.latestVersion,
      availableLong: (v: string) => `Versão ${v} disponível: instale pela faixa no topo`,
      downloading: 'Baixando atualização…',
      version: 'Versão',
      browserDev: 'modo navegador (desenvolvimento)',
      check: 'Procurar atualizações',
      rules: 'Regras de boss',
      rulesNote: () => (
        <>
          Arquivos <code>.yaml</code> nesta pasta substituem as regras embutidas (mecânicas, dicas e quem deveria fazer o quê).
        </>
      ),
      reveal: 'Mostrar no Explorador',
    },
    onlyInApp: 'Configurar integrações funciona só no app instalado (no navegador a UI é só de exemplo).',
    onlyInAppShort: 'Só no app instalado',
  },
  {
    title: 'Settings',
    intro: 'What you need to analyze, plus optional integrations. Everything stays on this PC.',
    introWeb: 'What you need to analyze, plus optional integrations. Everything stays in this browser.',
    language: 'Language',
    languageDesc: 'Changes right away, on every screen.',
    actions: { setUp: 'Set up', edit: 'Edit', how: 'How to', close: 'Close' },
    systemLanguage: (name: string) => `System: ${name}`,
    logsMissing: 'Logs folder missing',
    wclMissing: 'Warcraft Logs sign-in missing',
    essentialReady: 'Essentials ready',
    integrationsOn: (done: number, total: number) => (
      <>
        <span className="tabular">
          {done} of {total}
        </span>{' '}
        integrations on
      </>
    ),
    logsFound: (n: number) => `${n} combat log${n === 1 ? '' : 's'} in the folder`,
    videosFound: (n: number) => `${n} encounter video${n === 1 ? '' : 's'} found`,
    groups: {
      general: 'General',
      essential: 'WoW logs',
      essentialHint: 'Required: the analysis comes from here.',
      essentialWeb: 'Essential',
      essentialWebHint: 'The logs folder and your Warcraft Logs account.',
      integrations: 'Integrations',
      integrationsHint: 'Optional: each one turns on an extra feature.',
      about: 'About',
    },
    logs: {
      title: G.en.logsFolder,
      desc: 'Where the game writes the WoWCombatLog*.txt files.',
      missing: 'Not set up',
      detected: 'Detected',
      configured: 'Configured',
      pickTitle: 'WoW logs folder (World of Warcraft\\_retail_\\Logs)',
      detectedLabel: 'WoW installation',
      descWeb: "WoW's Logs folder: the list of nights and live mode, without opening log by log.",
      webOptional: 'Optional',
      webNeedsClick: 'Needs a click',
      webCount: (n: number) => `${n} ${n === 1 ? 'log' : 'logs'}`,
      webChoose: 'Choose the Logs folder',
      webChange: 'Change folder',
      webContinue: 'Continue with the folder',
      webDragIt: 'Drag the folder in',
      webDropHint: 'Drag World of Warcraft\\_retail_\\Logs from Explorer onto the page. In this browser the folder lasts until the page reloads; the site only reads the folder and no log leaves your PC.',
      webDropTarget: 'Drop the Logs folder anywhere on the page',
      webHint: 'Choose World of Warcraft\\_retail_\\Logs. The site only reads the folder, in this browser; no log leaves your PC.',
    },
    game: {
      title: 'Combat log in game',
      desc: 'Turning on the log and Advanced Combat Logging in the game.',
      on: 'On in the open log',
      off: 'Off in the open log',
      check: 'Check in game',
      step1: () => (
        <>
          In game: turn on <em>Options → Network → Advanced Combat Logging</em> (once). Without it, HP, death recaps and positions are incomplete.
        </>
      ),
      step2: () => (
        <>
          Before the first pull of the night, type <code>/combatlog</code> in chat (or use an addon that turns it on in raids).
        </>
      ),
      step3: 'The log goes to the folder above; then just open it in “New analysis” or turn on live mode.',
    },
    startup: {
      title: 'Live when WoW opens',
      desc: 'Open the game and the app opens in the tray, already following the raid.',
    },
    on: 'On',
    off: 'Off',
    cutoff: {
      title: 'Death cutoff',
      desc: 'After the Nth death, the rest of the pull doesn’t count.',
      stepper: 'Default for new logs. 0 = count everything.',
      note: 'Applies to the next logs. To change only the open log, use the counter at the top (it re-analyzes right away).',
    },
    wcl: {
      desc: 'Guild nights without the log on this PC, the spec’s tops and everyone’s parse.',
      connectedAs: (name: string) => `Connected: ${name}`,
      connected: 'Connected',
      notConnected: 'Not connected',
    },
    videos: {
      title: 'Warcraft Recorder videos',
      desc: 'The wipe trigger and every death on video — yours and the guild’s.',
      folderFound: 'Folder found',
      needsPermission: 'Allow access',
      cloud: (guild: string) => `Cloud: ${guild}`,
      noFolder: 'No folder',
      pickTitle: 'Warcraft Recorder videos folder',
      detectedLabel: 'Warcraft Recorder folder',
    },
    discord: {
      desc: 'Each pull’s summary in the raid channel.',
      descWeb: 'Send it from the Share menu. Each pull’s automatic summary is app-only.',
    },
    ai: {
      title: 'Ask the AI',
      desc: 'Questions about the pull to a free or local provider.',
      configured: 'Configured',
      notConfigured: 'Not configured',
    },
    about: {
      checking: 'Checking…',
      latest: G.en.latestVersion,
      availableLong: (v: string) => `Version ${v} available: install it from the banner at the top`,
      downloading: 'Downloading update…',
      version: 'Version',
      browserDev: 'browser mode (development)',
      check: 'Check for updates',
      rules: 'Boss rules',
      rulesNote: () => (
        <>
          <code>.yaml</code> files in this folder replace the built-in rules (mechanics, tips and who should do what).
        </>
      ),
      reveal: 'Show in Explorer',
    },
    onlyInApp: 'Setting up integrations only works in the installed app (in the browser the UI is just an example).',
    onlyInAppShort: 'Installed app only',
  },
);
