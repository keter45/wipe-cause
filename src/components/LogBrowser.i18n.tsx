import { defineMessages } from '../i18n';

const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;

export const logsMsg = defineMessages(
  {
    browserNoFolders: 'No navegador não dá para escolher pastas: use o app.',
    pickTitle: 'Pasta de logs do WoW (World of Warcraft\\_retail_\\Logs)',
    browserMode: () => (
      <>
        Modo navegador: gere o relatório com <code>wipe-cli analyze log.txt --json</code> e abra o JSON pela barra lateral (ou use <code>?demoLogs=1</code> para ver
        esta tela).
      </>
    ),
    title: 'Escolha a noite',
    detected: '· detectada automaticamente',
    chosen: '· escolhida por você',
    noFolder: 'Pasta de logs ainda não definida.',
    guild: 'Guilda',
    wclRange: '· Warcraft Logs, últimos 30 dias',
    searching: 'buscando',
    refresh: 'Atualizar a lista',
    detectTitle: 'Voltar para a pasta do WoW detectada automaticamente',
    detect: 'Detectar',
    changeFolder: 'Trocar pasta',
    chooseFolder: 'Escolher pasta',
    openFileTitle: 'Abrir um arquivo de log de outro lugar',
    groupAria: 'Raid da guilda ou pug',
    group: { guild: 'Guilda', pug: 'Pug', all: 'Todos' },
    groupTitle: {
      guild: 'Raids com o núcleo da sua raid (quem aparece noite após noite nos seus logs)',
      pug: 'Raids com outros personagens e gente que quase não se repete nos seus logs',
      all: 'Tudo da pasta de logs',
    },
    mixed: 'Guilda + pug',
    pugTitle: 'A maioria dos players destes pulls não aparece nas suas outras noites: raid com outros personagens ou gente aleatória',
    analyzeAll: (n: number) => `Analisar todos (${n})`,
    analyzeAllTitle: 'Analisa um por um os logs desta lista que ainda não foram analisados e salva no histórico (para a Evolução), sem abrir cada um. A noite que está sendo gravada agora fica de fora.',
    openFile: 'Abrir arquivo…',
    error: (e: string) => `Erro: ${e}`,
    readingLogs: (k: number) => `lendo os encontros de ${n(k, 'log', 'logs')}…`,
    setupText: (example: string) => (
      <>
        Escolha a pasta <code>Logs</code> da instalação do WoW, por exemplo <code>{example}</code>. Os logs aparecem aqui, com os bosses de cada noite.
      </>
    ),
    chooseLogsFolder: 'Escolher pasta de logs',
    webOpenText: () => (
      <>
        Abra o combat log da raid: o <code>WoWCombatLog-….txt</code> na pasta <code>World of Warcraft\_retail_\Logs</code>. A análise roda neste navegador; o arquivo não é
        enviado para lugar nenhum.
      </>
    ),
    webOpenButton: 'Abrir combat log',
    webDrop: 'Ou arraste o arquivo para esta página.',
    webFolderText: () => (
      <>
        Escolha a pasta <code>World of Warcraft\_retail_\Logs</code> uma vez: os logs aparecem aqui com os bosses de cada noite, e o site acompanha a raid enquanto a
        aba estiver aberta.
      </>
    ),
    webChooseFolder: 'Escolher a pasta Logs',
    webDropFolderText: () => (
      <>
        Escolha ou arraste para esta página a pasta <code>World of Warcraft\_retail_\Logs</code>: os logs aparecem aqui com os bosses de cada noite, e o site
        acompanha a raid enquanto a aba estiver aberta.
      </>
    ),
    webDropFolderTarget: 'Solte a pasta Logs em qualquer lugar da página',
    webDropFolderNote: 'Neste navegador a pasta vale até recarregar a página. Para acompanhar a raid ao vivo, arraste a pasta: a escolhida pelo botão não vê o log crescer. O site só lê a pasta; nenhum log sai do seu PC.',
    followNeedsDrag: 'Para acompanhar a raid ao vivo neste navegador, arraste a pasta Logs para a página (a escolhida pelo botão não vê o log crescer).',
    webFolderPrivacy: 'O site só lê a pasta; nenhum log sai do seu PC.',
    webFolderUnsupported: 'No Chrome e no Edge dá para escolher a pasta Logs uma vez e acompanhar a raid ao vivo. Este navegador não permite escolher pastas (no Brave, ligue em brave://flags a opção File System Access API).',
    continueText: (name: string) => `O navegador pede um clique para ler a pasta ${name} de novo.`,
    continueFolder: 'Continuar com a pasta Logs',
    followRaid: 'Acompanhar a raid',
    followRaidTitle: 'Analisa cada pull assim que ele termina. Deixe esta aba aberta durante a raid.',
    readingEncounters: 'lendo encontros…',
    noRaidBosses: 'sem bosses de raid',
    onlyWclTitle: 'Só no Warcraft Logs: não está no log do seu PC',
    missingTitle: (k: number) => `${n(k, 'pull', 'pulls')} só no Warcraft Logs`,
    needsDownload: 'precisa baixar',
    pulls: (k: number) => n(k, 'pull', 'pulls'),
    plusWcl: (k: number) => ` · +${k} no WCL`,
    dungeons: (k: number) => n(k, 'chefe de masmorra (M+)', 'chefes de masmorra (M+)'),
    notOnPc: 'não está no seu PC',
    wclReports: (k: number) => `Warcraft Logs: ${n(k, 'report', 'reports')}`,
    from: (list: string) => ` de ${list}`,
    gap: (bosses: number, pulls: number) =>
      `O log do seu PC não tem ${bosses > 0 ? `${n(bosses, 'boss', 'bosses')} (${n(pulls, 'pull', 'pulls')})` : n(pulls, 'pull', 'pulls')} desta noite: estão no Warcraft Logs.`,
    confirm: (pulls: number, min: number, local: boolean) =>
      `Baixar ${n(pulls, 'pull', 'pulls')} do Warcraft Logs — cerca de ${min} min. ${local ? 'O resto vem do log do seu PC.' : 'Esta noite não está no seu PC.'} Depois do primeiro download, reabrir é rápido.`,
    downloadAnalyze: 'Baixar e analisar',
    cancel: 'Cancelar',
    inProgress: 'em andamento',
    live: 'ao vivo',
    analyzed: 'analisado',
    analyzeTitle: 'Analisar o log do seu PC (rápido, sem baixar nada)',
    analyze: 'Analisar',
    completeTitle: 'Completar com os pulls que só estão no Warcraft Logs',
    downloadTitle: 'Baixar a noite do Warcraft Logs',
    complete: 'Completar',
    download: 'Baixar',
    filterAria: 'Filtrar as noites por boss',
    allBosses: 'Todos os bosses',
    bossNights: (k: number) => n(k, 'noite', 'noites'),
    difficultyAria: 'Dificuldade',
    allDifficulties: 'Todas',
    showing: (k: number, total: number) => `${n(k, 'noite', 'noites')} de ${total}`,
    clearFilter: 'Limpar filtro',
  },
  {
    browserNoFolders: "Folders can't be picked in the browser: use the app.",
    pickTitle: 'WoW logs folder (World of Warcraft\\_retail_\\Logs)',
    browserMode: () => (
      <>
        Browser mode: generate the report with <code>wipe-cli analyze log.txt --json</code> and open the JSON from the sidebar (or use <code>?demoLogs=1</code> to see
        this screen).
      </>
    ),
    title: 'Pick the night',
    detected: '· detected automatically',
    chosen: '· chosen by you',
    noFolder: 'Logs folder not set yet.',
    guild: 'Guild',
    wclRange: '· Warcraft Logs, last 30 days',
    searching: 'searching',
    refresh: 'Refresh the list',
    detectTitle: 'Go back to the automatically detected WoW folder',
    detect: 'Detect',
    changeFolder: 'Change folder',
    chooseFolder: 'Choose folder',
    openFileTitle: 'Open a log file from somewhere else',
    groupAria: 'Guild raid or pug',
    group: { guild: 'Guild', pug: 'Pug', all: 'All' },
    groupTitle: {
      guild: 'Raids with your raid\'s core (whoever shows up night after night in your logs)',
      pug: 'Raids with other characters and people who rarely repeat in your logs',
      all: 'Everything in the logs folder',
    },
    mixed: 'Guild + pug',
    pugTitle: "Most players in these pulls don't show up on your other nights: a raid with other characters or random people",
    analyzeAll: (n: number) => `Analyze all (${n})`,
    analyzeAllTitle: "Analyzes one by one the logs in this list that haven't been analyzed yet and saves them in the history (for Progress), without opening each one. The night being recorded right now is left out.",
    openFile: 'Open file…',
    error: (e: string) => `Error: ${e}`,
    readingLogs: (k: number) => `reading the encounters of ${n(k, 'log', 'logs')}…`,
    setupText: (example: string) => (
      <>
        Choose the <code>Logs</code> folder of your WoW installation, for example <code>{example}</code>. The logs show up here, with each night's bosses.
      </>
    ),
    chooseLogsFolder: 'Choose logs folder',
    webOpenText: () => (
      <>
        Open the raid's combat log: the <code>WoWCombatLog-….txt</code> in the <code>World of Warcraft\_retail_\Logs</code> folder. The analysis runs in this browser; the file
        isn't sent anywhere.
      </>
    ),
    webOpenButton: 'Open combat log',
    webDrop: 'Or drag the file onto this page.',
    webFolderText: () => (
      <>
        Choose the <code>World of Warcraft\_retail_\Logs</code> folder once: the logs show up here with each night's bosses, and the site follows the raid while
        the tab stays open.
      </>
    ),
    webChooseFolder: 'Choose the Logs folder',
    webDropFolderText: () => (
      <>
        Choose the <code>World of Warcraft\_retail_\Logs</code> folder, or drag it onto this page: the logs show up here with each night's bosses, and the site
        follows the raid while the tab is open.
      </>
    ),
    webDropFolderTarget: 'Drop the Logs folder anywhere on the page',
    webDropFolderNote: "In this browser the folder lasts until the page reloads. To follow the raid live, drag the folder: the one chosen with the button doesn't see the log grow. The site only reads the folder; no log leaves your PC.",
    followNeedsDrag: "To follow the raid live in this browser, drag the Logs folder onto the page (the one chosen with the button doesn't see the log grow).",
    webFolderPrivacy: 'The site only reads the folder; no log leaves your PC.',
    webFolderUnsupported: "In Chrome and Edge you can choose the Logs folder once and follow the raid live. This browser doesn't allow picking folders (in Brave, turn on File System Access API in brave://flags).",
    continueText: (name: string) => `The browser needs a click to read the ${name} folder again.`,
    continueFolder: 'Continue with the Logs folder',
    followRaid: 'Follow the raid',
    followRaidTitle: 'Analyzes each pull as soon as it ends. Keep this tab open during the raid.',
    readingEncounters: 'reading encounters…',
    noRaidBosses: 'no raid bosses',
    onlyWclTitle: "Only on Warcraft Logs: it's not in your PC's log",
    missingTitle: (k: number) => `${n(k, 'pull', 'pulls')} only on Warcraft Logs`,
    needsDownload: 'needs download',
    pulls: (k: number) => n(k, 'pull', 'pulls'),
    plusWcl: (k: number) => ` · +${k} on WCL`,
    dungeons: (k: number) => n(k, 'dungeon boss (M+)', 'dungeon bosses (M+)'),
    notOnPc: 'not on your PC',
    wclReports: (k: number) => `Warcraft Logs: ${n(k, 'report', 'reports')}`,
    from: (list: string) => ` by ${list}`,
    gap: (bosses: number, pulls: number) =>
      `Your PC's log doesn't have ${bosses > 0 ? `${n(bosses, 'boss', 'bosses')} (${n(pulls, 'pull', 'pulls')})` : n(pulls, 'pull', 'pulls')} from this night: they're on Warcraft Logs.`,
    confirm: (pulls: number, min: number, local: boolean) =>
      `Download ${n(pulls, 'pull', 'pulls')} from Warcraft Logs — about ${min} min. ${local ? 'The rest comes from your PC’s log.' : "This night isn't on your PC."} After the first download, reopening is fast.`,
    downloadAnalyze: 'Download and analyze',
    cancel: 'Cancel',
    inProgress: 'in progress',
    live: 'live',
    analyzed: 'analyzed',
    analyzeTitle: "Analyze your PC's log (fast, no download)",
    analyze: 'Analyze',
    completeTitle: 'Complete it with the pulls that are only on Warcraft Logs',
    downloadTitle: 'Download the night from Warcraft Logs',
    complete: 'Complete',
    download: 'Download',
    filterAria: 'Filter the nights by boss',
    allBosses: 'All bosses',
    bossNights: (k: number) => n(k, 'night', 'nights'),
    difficultyAria: 'Difficulty',
    allDifficulties: 'All',
    showing: (k: number, total: number) => `${n(k, 'night', 'nights')} of ${total}`,
    clearFilter: 'Clear filter',
  },
);
