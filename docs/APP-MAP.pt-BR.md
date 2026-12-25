# Wipe Cause — mapa do aplicativo

Documentação funcional e técnica das telas, componentes e conexões entre funcionalidades.

**Referência:** navegação na versão `0.37.0` em **21/10/2026**, com as alterações locais da
árvore de trabalho daquela data; texto conferido contra o código da versão `0.70.0` em
**16/12/2026** (o Replay, seção 3.14, na `0.73.0` em **17/12/2026**; o tier do escopo e a doação, e a conferência das seções 1–8 por amostragem, na `0.74.0` em **19/12/2026**; o Desempenho, o detalhe da morte e o cabeçalho do pull na `0.75.0` em **20/12/2026**; o que mudou, na `0.79.0` em **24/12/2026** e na `0.80.0` em **25/12/2026**), só pelo código, sem abrir as telas (a tela Tier foi aberta no navegador de desenvolvimento,
seção 8).

## Como ler

Este documento explica onde cada recurso aparece, de quais dados depende e que outras partes do app ele afeta. O [guia de uso](USAGE.pt-BR.md) explica a operação cotidiana; o [guia de contribuição](CONTRIBUTING.pt-BR.md) cobre desenvolvimento e manutenção.

Foram percorridas as telas no navegador local, usando relatórios do projeto, a interface de desenvolvimento e o build de desenvolvimento web com backend WASM. O código React, as funções de domínio, os comandos Tauri e o adaptador web foram consultados para conferir as conexões. A [cobertura da inspeção](#8-cobertura-da-inspeção) distingue navegação observada de operações confirmadas somente no código.

## 1. Visão do produto

O app transforma eventos de combate em três níveis de leitura: **noite → boss e dificuldade → pull**. A partir do pull, é possível investigar mortes, erros de mecânica, interrupts, desempenho e posições; depois, voltar aos resumos para enxergar repetição e progresso.

O foco **Guilda** responde o que aconteceu com o grupo. O foco **Solo** reaproveita a mesma análise para mostrar o que um personagem pode corrigir. Trocar de foco altera as apresentações de noite, boss, pull e evolução; não exige importar novamente o log.

Existem três ambientes distintos:

| Ambiente | Dados e execução | Consequência para a interface |
| --- | --- | --- |
| Desktop Tauri | Núcleo Rust, arquivos do PC e integrações nativas | Análise, histórico, ao vivo, Warcraft Recorder, SimulationCraft, bandeja e atualizações |
| Site, com `VITE_TARGET=web` (`npm run dev:web` para desenvolver, `npm run build:web` para gerar) | O mesmo núcleo compilado para WASM em Worker; armazenamento do navegador; `vite.config.ts` (`webSiteAssets`) empacota também as páginas estáticas `/about/` (EN) e `/pt-br/` (PT-BR) e os ativos de SEO/manifesto de `site/` | Análise local de arquivo, histórico, Warcraft Logs, regras, IA e compartilhamento; sem os recursos que exigem programas e monitoramento do PC |
| Desenvolvimento da UI, `npm run dev` fora do Tauri | Relatórios JSON e dados de demonstração; `hasBackend=false` | Permite percorrer a UI; várias integrações são exemplos ou exibem aviso de indisponibilidade |

O site também tem um modo só para ver: com `?g=<guilda>#k=<chave>`, os dados vêm da API das análises da guilda e não do WASM local, e nada analisa nem configura (3.25).

Um aviso de “disponível no app instalado” visto no terceiro ambiente não prova que o recurso falta no site. A versão web tem seu próprio backend. As condições estão em [backend.ts](../src/lib/backend.ts), [api.ts](../src/lib/api.ts) e [commands.ts](../src/web/commands.ts).

## 2. Navegação e estrutura das telas

```mermaid
flowchart TD
    Inicio[Primeira abertura desktop] --> Config[Configurações e primeiros passos]
    Config --> Nova[Nova análise / escolha da noite]
    Nova --> Relatorio[Análise carregada]
    Historico[Noites salvas na lateral] --> Relatorio
    Relatorio --> Noite[Resumo da noite]
    Noite --> Boss[Resumo do boss e dificuldade]
    Boss --> Pull[Detalhes do pull]
    Relatorio --> Pull
    Pull --> Abas[Mortes / mecânicas / interrupts / jogadores / desempenho / replay / IA]
    Noite --> Exportar[Compartilhar]
    Boss --> Exportar
    Pull --> Exportar
    Historico --> Evolucao[Evolução entre noites]
    Historico --> Tier[Resumo do tier]
    Foco[Guilda / Solo] -. altera as visões .-> Noite
    Foco -.-> Boss
    Foco -.-> Pull
    Foco -.-> Evolucao
```

### Estado de navegação

A navegação principal é controlada por estado em [App.tsx](../src/App.tsx), sem um roteador de páginas para cada tela:

| Estado | Significado |
| --- | --- |
| `page` | `analysis`, `browse`, `trends`, `tier`, `settings` ou `donate` (a tela de doação); `home` só no modo de visualização; `tier` só no foco Guilda; no link de visualização também, e o link com `#tier` abre nele (seção 3.19b) |
| `report` | `LogReport` aberto; fica disponível ao visitar configurações e evolução |
| `summary` | `NIGHT` para noite, chave de boss para resumo do boss, `null` para pull |
| `selected` | ID do pull selecionado dentro do relatório |
| `mode` | Foco Guilda ou Solo, mantido por `lib/mode.ts` |
| `deathCutoff` | Corte usado na análise aberta |
| `wclCode` e `videos` | Contexto adicional de Warcraft Logs e POVs associados aos pulls |
| `settingsFocus` | Seção de Configurações que um atalho mandou abrir |
| `firstRun` | Primeira abertura no desktop: Configurações com os primeiros passos abertos |

Sem relatório, a área de análise apresenta a entrada para escolher uma noite (com backend ou com `?demoLogs=1`; no `npm run dev` sem backend, um aviso de modo navegador). Abrir um relatório começa no resumo da noite; o último wipe de raid, ou o último pull disponível, fica preparado como seleção. Bosses são agrupados por encontro e dificuldade, evitando misturar Heroic e Mythic.

Os parâmetros `?report=<código>&fight=<id>` são uma entrada direta para reports do Warcraft Logs quando o app pode analisar (há backend e não é o link de visualização). Sem `fight`, abre-se a noite. Os parâmetros de demonstração descritos no fim deste documento são exclusivos de desenvolvimento; entre eles, `?report=<json>&videos=<scan.json>` abre um relatório gerado pelo `wipe-cli` e casa os vídeos de um scan do Warcraft Recorder, só sem backend. Entradas por URL que valem também no site publicado: `?g=<guilda>#k=<chave>` abre as noites publicadas da guilda (3.25), `?v=<id>` abre o link fixo de visualização (3.24), `?settings=guild` abre direto Configurações → Guilda (fora do modo só para ver), e `/about/` e `/pt-br/` servem as páginas estáticas de apresentação (`site/`).

### Estrutura compartilhada

| Componente | Responsabilidade | Conexão com o restante do app |
| --- | --- | --- |
| `App` | Carregar análise, coordenar seleção, histórico, páginas e eventos ao vivo | Distribui relatório e callbacks para as telas |
| `Header` | Foco Guilda/Solo, noite aberta (pulls, quantos pulls curtos foram ignorados, as fontes e o aviso de Advanced Logging desligado; o chip abre a lista das noites salvas), reanálise, corte e integrações da noite, entre elas o botão do Warcraft Logs (acha sozinho o report pelo horário dos pulls e aceita um link colado), o botão **Publicar para a guilda** (só **Publicar** na barra mais estreita; no ao vivo, o indicador de quem publica, 3.25), o botão do Discord (**Fulano envia** quando a vez é de outro), o botão que abre a lateral em telas estreitas e, no link `?g=`, o selo da guilda (3.25) | Troca o contexto global e associa WCL e vídeos |
| `Sidebar` | Nova análise em botão largo (sem backend, “Abrir relatório JSON”); embaixo, o menu de páginas com ícone, Evolução e Tier (só Guilda, também no link de visualização), separado da lista; noites fixadas/recentes, árvore de bosses e pulls, configurações, o coração que abre a tela de doação (`DonateView`: Buy me a coffee e Pix) e, no desktop, o indicador de versão que confere atualizações | Selecionar um item atualiza a área principal |
| `PullList` | Árvore noite → boss/dificuldade → resumo e pulls | Mostra resultado, progresso, duração e gatilho/mortes antes de abrir o pull; a barrinha de cada pull usa as cores do gráfico “Progresso por pull” ([pullColors](../src/lib/pullColors.ts)) |
| `SetupContext` | Status das integrações e atalhos até uma seção de configurações | Salvar um formulário recarrega os indicadores compartilhados |
| `PlayerClassesContext` | Relação entre jogadores e classes | Mantém cores e apresentação dos nomes consistentes |
| `SpellHoverLayer`, `SpellIcon`, `Names` | Habilidades, tooltips e nomes destacados | Reutilizados nas análises, mapas, tabelas e respostas da IA |
| `ErrorBoundary` | Conter erros de renderização em uma área | Um problema num pull ou painel pode preservar o restante da navegação |

Fontes: [App](../src/App.tsx), [Header](../src/components/Header.tsx), [Sidebar](../src/components/Sidebar.tsx), [PullList](../src/components/PullList.tsx), [setup](../src/lib/setup.ts), [players](../src/lib/players.ts).

### Endereço de cada tela

No site e no link de visualização, cada tela tem o seu endereço no `#` ([viewRoute](../src/lib/viewRoute.ts)): `view` (a página), `night` (id da noite no histórico), `pull` (o começo do pull, que não muda ao reanalisar) e `boss` (resumo do boss). O voltar e o avançar do navegador passam pelas telas; `historyStep` decide o que vira entrada no histórico: escolha da pessoa, sim; setas de pull em pull e o que o app faz sozinho só atualizam o endereço. No Início acompanhando a última raide o endereço fica limpo, para o link aberto de novo mostrar a mais nova. Uma noite que não está mais ali dá um aviso; no link de visualização, ao abrir o endereço, abre também a última raide. `#tier` e a chave da guilda (`#k=`) continuam valendo. No app instalado não há barra de endereço e nada disso roda.

## 3. Tela por tela

### 3.1 Configuração inicial e “Como funciona”

Na primeira abertura desktop, sem análises salvas e sem a marca de onboarding, o app abre Configurações com os primeiros passos. `FirstSteps` lista quatro passos, cada um com um atalho para um cartão: pasta de logs do WoW, ligar o combat log no jogo, entrar com o Warcraft Logs (recomendado) e os opcionais (ao vivo quando o WoW abrir, vídeos, Discord e IA), cujo atalho leva só à linha “Ao vivo quando o WoW abrir” (grupo Geral). O botão “Começar: escolher uma noite” fica desabilitado enquanto falta a pasta de logs. Depois dos quatro passos vem o bloco “No dia a dia”, com o uso de toda noite (Nova análise, os pulls que só estão no Warcraft Logs). Depois da primeira vez, os mesmos passos ficam recolhidos em “Como funciona”. Os cartões indicam o essencial e as integrações opcionais.

A pasta de logs é essencial ao fluxo desktop; no site, o arquivo é escolhido diretamente e esse requisito não se aplica. O indicador de Advanced Combat Logging usa o relatório aberto: sem relatório, o app pede conferência no jogo, sem afirmar que a opção está ligada.

**Saída:** começar leva à escolha da noite. Atalhos espalhados pelo app podem abrir Configurações já na seção necessária.

Fontes: [SettingsView](../src/components/settings/SettingsView.tsx), [FirstSteps](../src/components/settings/FirstSteps.tsx).

### 3.2 Nova análise / escolha da noite

Acima da lista, o bloco `Intro` traz o título, o texto de entrada (no site, uma nota a mais) e, enquanto falta alguma integração opcional, o botão “N de M integrações ligadas”, que abre as Configurações. `LogBrowser` reúne fontes locais e reports do Warcraft Logs em noites. No desktop, a pasta pode ser detectada ou configurada. A lista apresenta encontros, dificuldade, número de pulls, se houve kill, fonte e situação da análise. Há atualização da lista, abertura de outro arquivo, análise em lote e filtros, guardados em localStorage:

- **Guilda / Pug / Todos**, só quando há noites de pug: separa as raids com o núcleo que se repete nos seus logs das raids com outros personagens.
- **Boss**, e, depois de escolher um boss com mais de uma dificuldade, a **dificuldade**.
- **Guilda do Warcraft Logs**: com login em mais de uma guilda, um seletor escolhe de qual vêm as noites remotas (últimos 30 dias).

| Ação | O que faz | Resultado |
| --- | --- | --- |
| Analisar | Analisa o log local disponível | Abre o relatório e atualiza o histórico |
| Completar | Busca pulls ausentes nos reports do WCL, aproveitando dados locais quando possível | Forma uma análise com as fontes da noite |
| Baixar | Noite que só está no WCL; como Completar, pede confirmação com o número de pulls e o tempo estimado do download (“Baixar e analisar”) | Analisa a noite inteira pelo WCL; reabrir depois é rápido |
| Analisar todos | Processa em sequência os logs elegíveis ainda não analisados; deixa a noite em gravação de fora | Alimenta o histórico e a Evolução sem abrir cada noite |
| Abrir arquivo | Escolhe um combat log fora da lista | Inicia o mesmo fluxo de análise |
| Colar report externo | Recebe um link/código WCL, inclusive fora da guilda | Analisa conforme a disponibilidade da conexão |

No site, a pasta `Logs` do WoW entra de dois jeitos ([design](designs/web-logs-folder.md), [folder.ts](../src/web/folder.ts)): no Chrome e no Edge, o botão **Escolher a pasta Logs** (File System Access API), com o acesso guardado no IndexedDB para as próximas visitas (sem a permissão permanente do navegador, o painel **Continuar com a pasta** pede um clique); no Firefox, a pasta arrastada para qualquer lugar da página, que vale até recarregar. Com a pasta, a lista é a mesma do app: os bosses de cada log vêm de `peekFile` (o `peek.rs` no WASM) e ficam guardados até o arquivo mudar. No site, o topo da Nova análise é o `FirstRun` ([design](designs/web-first-run.md)): enquanto falta o essencial, o cartão **Comece em 3 passos** (entrar com o Warcraft Logs, em destaque e com o maior botão da tela, ligar o Advanced Combat Logging no jogo e a pasta Logs), só o botão do primeiro passo pendente como primário (dá para seguir sem o login), os passos prontos recolhidos com ✓, e Discord e IA numa linha **Opcional**; com os três prontos, uma linha de status. O passo 2 é conferido nos primeiros 4 KB do log mais novo da pasta (`logs_acl`, a linha `COMBAT_LOG_VERSION`). Sem a pasta, o passo 3 também abre um `.txt`; arrastar um log continua abrindo o log. Com a pasta, o botão **Acompanhar a raid** liga o ao vivo (3.22). A integração WCL acrescenta as noites remotas. Durante a análise, `App` mostra progresso, inclusive a posição no lote; falhas aparecem como mensagem e não transformam automaticamente o resultado em sucesso. Uma análise que não pôde ser salva no histórico abre com um aviso (o lote lista as que ficaram de fora), não apaga as entradas antigas e, no ao vivo, não é publicada para a guilda.

**Conexão principal:** a normalização de noites e fontes evita que “log local” e “report remoto” precisem ser dois caminhos de navegação independentes.

Fontes: [LogBrowser](../src/components/LogBrowser.tsx), [guildNights](../src/lib/guildNights.ts), [nights](../src/lib/nights.ts), [web/files](../src/web/files.ts), [web/folder](../src/web/folder.ts).

### 3.3 Noites salvas e barra lateral

O histórico permite reabrir análises sem repetir o processamento original. Noites fixadas e recentes aparecem na lateral, com ações para fixar/desafixar e excluir. Existe exclusão conjunta das não fixadas, com confirmação na própria UI.

**Telas de até 760 px** (fora do link de visualização, que esconde a lateral): a lateral é uma gaveta por cima do conteúdo ([navDrawer](../src/lib/navDrawer.ts)), aberta pelo botão de menu no topo. Fecha ao escolher uma tela, noite ou pull, no fundo escuro ou com Esc, e o foco volta ao botão; expandir uma noite não fecha. Com uma noite aberta, o topo passa a duas linhas: a noite em cima, as ações dela embaixo.

Expandir uma noite não equivale a abri-la na área principal. Para uma noite fechada, a lateral pode carregar os pulls apenas para montar a árvore; escolher um resumo ou pull efetiva a troca. O destino de um pull entre relatórios é recuperado pelo instante de início, pois o ID pode mudar numa reanálise.

A exclusão do histórico remove a análise salva, não é uma ação de apagar o combat log original. A interface também sinaliza quando o arquivo de origem não está disponível: o resumo salvo e a possibilidade de reler o arquivo são capacidades distintas.

**Tier do escopo** ([design](designs/raid-tiers.md)): o `TierPicker` no topo da lateral escolhe o tier que a Evolução, o Tier e os chips de boss da Nova análise usam; **Automático** é o tier da última noite salva fora do PTR (`useTier` em [tierScope](../src/lib/tierScope.ts)), e a escolha fica em `wipe-cause:tier-scope` (vai no link de visualização, `SHARED_KEYS`). O registro dos tiers, das raides e dos bosses é [data/raids.json](../data/raids.json), lido por [raids.ts](../src/lib/raids.ts); o status (PTR, Atual, Anterior) sai da data de lançamento. A lista de noites ganha uma linha com o nome do tier a cada troca (só com mais de um tier no histórico), e noite com pull antes do lançamento da raide leva o selo PTR (também no chip do cabeçalho e, no pull, o aviso de regras de PTR).

Fontes: [Sidebar](../src/components/Sidebar.tsx), [TierPicker](../src/components/TierPicker.tsx), [history.rs](../src-tauri/src/history.rs), [web/history](../src/web/history.ts).

### 3.4 Resumo da noite — Guilda

`NightOverview` é a visão ampla da sessão. Mostra número de bosses, pulls e kills; tempo de raid; tempo em combate; downtime; intervalos médios/medianos e maiores pausas. O card **Tempo da noite** agrupa esses números. Cards de boss apresentam resultado, melhor progresso e principal causa dos wipes. A linha do tempo reúne pulls e intervalos. O card **Gravidade das mortes: DPS** mostra o que cada DPS ainda tinha livre ao morrer. Recolhem e expandem, com o estado salvo (ver 3.5), os painéis Tempo da noite, Linha do tempo e Gravidade das mortes; os cards de boss ficam sempre à mostra.

**Entradas:** pulls do relatório, com filtro de conteúdo de raid. Masmorras podem existir nos dados, mas não entram nas métricas de tempo e nos cards de raid.

**Saídas:** card abre o resumo daquele boss; elementos da linha do tempo abrem pulls; Compartilhar gera a imagem com os cartões marcados da tela ou a página inteira (ver 3.21).

Fontes: [NightSummary](../src/components/NightSummary.tsx), [SummaryPanels](../src/components/SummaryPanels.tsx), [night](../src/lib/night.ts), [content](../src/lib/content.ts).

### 3.5 Resumo do boss — Guilda

`BossSummary` restringe a noite ao mesmo boss e dificuldade. É o ponto de ligação entre diagnóstico de um pull e evolução do grupo dentro da sessão.

| Bloco | Conteúdo e conexão |
| --- | --- |
| Resumo | Quantidade de pulls/wipes/kills, melhor tentativa e ritmo entre pulls |
| Maior causa | Card “Maior causa dos wipes”: a mecânica que mais disparou wipes, com gatilhos, mortes e falhas ligadas (bloco `summary.top-cause`) |
| Progresso | Fase e vida do boss por pull; clicar permite investigar a tentativa |
| Métricas do grupo | Mecânicas escolhidas para acompanhar, sugestões pelo que falhou, totais e contribuição individual ("81× · 14/14": hits e, ao lado, em quantos pulls tomou dos pulls da métrica em que a pessoa estava, `MetricPlayer.played`); nas métricas de hit (dano evitável, alcance do tank, posicionamento), mostra o dano tomado (total, por player e por pull); abre os pulls relacionados; a métrica “Mortes sem pot/defensivo” lista mortes com defensivo, poção de vida e healthstone livres e não usados (um ícone de pot e um de defensivo por player) e quem morreu usando tudo; métrica "dano em alvo" (chave `:dmg` com alvo, base, de e até; base = pull ou chave da fase), várias por boss, do `damageByTarget` de cada player (dano por inimigo por segundo, gravado pelo núcleo; fora da versão compacta da Evolução) |
| Tempos de fase | Compara transições quando os dados e as regras de fase existem |
| CDs de cura | No fim do resumo, recolhe e expande. A note de CDs colada pelo líder (NSRT): versões, casamento de fases com o desvio do relógio do addon e, por linha de cada versão, quantos pulls foram na hora e o Δ mediano, golpe e uso, overheal da noite contra as referências e empilhado; a note sugerida por versão (adicionar e mover, com caixas e Copiar) |
| Origem de stacks | Acrescenta contexto de stacks nos bosses que produzem esses dados |
| Causas dos wipes | Agrega gatilhos, mortes ligadas e falhas por mecânica |
| Linha do tempo | Mostra combate e intervalos daquele boss |
| Vilões / mocinhos | Destaca problemas recorrentes, ajudas, interrupts e notas |
| Robô para a raide | Simula DPS e tanks elegíveis em fila e mostra potencial dos resultados salvos |
| Placar | Consolida nota, mortes, erros, recursos e produção por jogador |

Os cards do resumo do boss e da noite usam `CollapsiblePanel`/`useCollapsed`: recolhem e expandem, e o estado fica no localStorage (chaves `wipe-cause:summary.*`; o card CDs de cura usa `wipe-cause:heal-note-open`). Não recolhem o bloco Resumo do boss (`StatGrid`) e os cards de boss da noite. Métricas escolhidas são preferências por encontro; não são novas regras de detecção. Escolher uma métrica muda o acompanhamento exibido. Alterar uma regra muda a análise e exige reprocessamento.

Os painéis ficam em `SummaryPanels.tsx`, que também monta a lista de cartões de cada tela (`nightSections`, `bossSections`) usada pela tela e pelo Compartilhar (ver 3.21).

Fontes: [NightSummary](../src/components/NightSummary.tsx), [SummaryPanels](../src/components/SummaryPanels.tsx), [HealNotePanel](../src/components/HealNotePanel.tsx), [BossMetrics](../src/components/BossMetrics.tsx), [PhaseTimes](../src/components/PhaseTimes.tsx), [StackOrigins](../src/components/StackOrigins.tsx), [RaidBot](../src/components/perf/RaidBot.tsx).

### 3.6 Pull — estrutura e diagnóstico

`PullView` contém o cabeçalho do encontro, dificuldade, horário, duração, resultado, vida dos bosses e informações de corte/call de wipe. Na vida dos bosses, o número grande com barra é o progresso (`headerProgress`: a mesma vida da lista de pulls e do Início, a do corte quando há; o rótulo é a fase num boss de várias fases ou quando a vida da fase soma mais de um boss, senão o boss vivo com menos vida; se a cascata depois do corte mudou o número, a linha dos fatos diz como o boss estava no fim); os outros bosses vão numa linha menor, e os adds, agrupados por nome com ×N e a menor vida, numa linha menor ainda ([bossHeader.ts](../src/lib/bossHeader.ts): nome repetido com a mesma vida máxima é add; com vida máxima diferente, o mesmo boss em outra unidade). A barra de ações reúne anotação, marcação manual, compartilhamento e, quando associados, vídeo e link WCL.

O bloco **O que mais pesou** usa o veredito para destacar a causa e as mortes decisivas; outros avisos ficam recolhidos. Cada achado com habilidade tem **▶ Replay m:ss** (com replay completo): abre a aba Replay 3 s antes da primeira falha de quem foi culpado, senão da primeira falha registrada, senão da primeira morte decisiva por aquela habilidade (`findingMoment`). Com vídeo do Warcraft Recorder no pull, o achado também tem **Vídeo**, que abre o player no mesmo momento (5 s antes, como os outros ▶ de vídeo). Em Solo, o diagnóstico da raid é reduzido a uma linha e pode ser expandido, deixando a leitura individual em destaque.

As abas são preservadas em memória por foco: Guilda começa em Mortes; Solo, em Você. Trocar de pull mantém a última aba daquele modo. `PullView` fecha vídeo e recolhe avisos ao mudar o pull. As abas técnicas secundárias (`Interrupts`, `CDs de cura` — mantida visível no perfil `Healer` do modo visitante — e `Habilidades do boss`; no foco Solo, também `Jogadores`) ficam recolhidas no menu **Mais ▾** tanto para quem analisa log quanto no modo visitante. No modo visitante (`readOnly`), o topo também exibe **← Voltar ao resumo (pull N)** (lembrando o pull visto no `ViewerHome`) e aceita uma aba inicial pedida pelos atalhos contextuais (`initialTab`).

| Aba | Componente principal | Dados e ações |
| --- | --- | --- |
| Mortes | `DeathList` | Abre a investigação de cada morte, recursos, recap e posição |
| Mecânicas | `MechanicsView` | Expande falhas e participantes, replays, eventos e dispels; nível e apelido por mecânica (menu ⋯) e a tela Mecânicas do boss |
| Interrupts | `InterruptsView` e `AssignmentsPanel` | Cortes, tentativas, casts que passaram e escala |
| CDs de cura | `HealNotePanel`, `HealTimeline` | Só no foco Guilda. Em cima, a timeline do pull (dano da raide, raide baixa, golpes, barras dos CDs por player com cura útil × overheal, losangos da note, buracos numerados com os CDs livres), também sem note; cartões dos buracos do pull. Em "Detalhes": cada linha da note de CDs no pull: na hora, adiantado, atrasado, não usou e os estados sem culpa; Δ com e sem o desvio da fase; golpe e uso (no golpe, sem dano, uso de ciclo, overheal do uso com a faixa das referências e a noite ao lado, empilhado); golpes do boss com e sem CD; raide baixa sem golpe; ▶ abre o Replay no instante |
| Jogadores | `PlayersTable` | Nota, produção, dano tomado, mortes, defensivos, consumíveis e dados complementares |
| Desempenho / Comparação detalhada | `PerformanceView` | Rotação e comparação com tops, própria raid ou simulação, conforme papel |
| Replay | `FightReplay` | Luta completa, mapa, quadros da raid, medidores, fases e eventos |
| Habilidades do boss | `EnemySpellsTable` | Casts, hits, dano, IDs, menu **Níveis** (`LevelsMenu`) e criação de regra |
| Perguntar à IA | `AskView` | Dossiê, sugestões e conversa contextual |
| Você, no foco Solo | `SoloPullView` | Sobrevivência, perdas, rotação/cura, cooldowns e próximos ajustes |

Fonte: [PullView](../src/components/PullView.tsx).

### 3.7 Mortes

A lista mantém a ordem temporal e distingue mortes consideradas, decisivas e ignoradas. Uma morte ignorada pode continuar visível para contexto mesmo sem entrar nas contas.

Ao expandir uma morte, o essencial vem junto no topo, em três blocos: **Como caiu** (tipo da morte, a vida dos últimos 10 s em linha, os golpes que pesaram numa faixa embaixo, em vermelho os da causa, e os 3 maiores golpes), **Dano × cura (10s)** (duas barras na mesma escala) e **Na hora** (a mecânica que pesou, com a % do dano, e defensivo, healthstone e poção com ✓/✗ e texto). Embaixo ficam os debuffs, o "marcar como erro" e o replay; os casts do boss, os fantasmas e os golpes do replay e a lista completa dos últimos 15 segundos (com os filtros de dano, cura e defensivos/debuffs) ficam recolhidos, para quem quiser ver mais. Posição, distâncias e vizinhos dependem da captura do log; há fallback de mapa estático quando não existe replay adequado.

**Conexões:** o replay curto posiciona a morte no espaço; `PlayAt` abre o vídeo associado no momento relevante; a ação de marcar erro permite registrar uma interpretação manual que o log não prova. Essa marca depois entra no veredito, na nota e no dossiê.

Fontes: [DeathList](../src/components/DeathList.tsx), [replay](../src/lib/replay.ts), [marks](../src/lib/marks.ts).

### 3.8 Mecânicas, pares e dispels

Cada card de `MechanicsView` reúne resultado, gravidade, explicação, dica, participantes, contagens e momentos. A tela diferencia falhas, mecânicas sem falha e itens que ainda não são avaliados automaticamente. Ausência de avaliação não equivale a execução correta.

Quando disponíveis, o detalhe apresenta:

- Replays por jogador ou ocorrência, snapshots de posição e linha do tempo.
- Créditos de quem ajudou, interrompeu ou dispelou.
- Tempo até o dispel, alvo, responsável e ausência de dispel.
- Falhas envolvendo pares, fantasmas e colisões, com os participantes e trajetórias.

`PairingFaults`, `ReplayView` e `PositionMap` reaproveitam os dados da mecânica. A atribuição de culpa é determinada pelo tipo da regra e pelo contexto; a simples presença de um nome num evento não significa sempre penalidade individual.

**Saída adicional:** **Mecânicas do boss: nível e apelido** abre a tela `BossMechanics` no lugar do conteúdo das mecânicas. O menu ⋯ (`MechanicQuickMenu`) de cada cartão e de cada achado do veredito troca o nível e o apelido daquela mecânica, desfaz e leva para a tela inteira. Com apelido, o cartão mostra o nome do jogo ao abrir.

Fontes: [MechanicsView](../src/components/MechanicsView.tsx), [PairingFaults](../src/components/PairingFaults.tsx), [blame](../src/lib/blame.ts).

### 3.9 Mecânicas do boss e criação de regras

`BossMechanics` ([design](designs/mechanic-customization.md)) abre pela aba Mecânicas e pelo botão **Mecânicas** do resumo do boss. Mostra uma linha por mecânica, agrupada pelo nível da abertura da tela (a linha não pula ao mudar), com busca e filtros (com falha nesta noite, todas, ajustadas, escondidas). Cada linha tem o ícone, o apelido editável com o nome do jogo embaixo, a barra "falhou em X de Y" da noite, os cinco níveis (Causa do wipe, Grave, Leve, Só dados, Escondida), a estrela de foco e o ↺ para voltar ao padrão do boss. A tabela "o que cada nível muda" fica recolhível em cima.

Nível, apelido e foco valem na hora e em todas as noites já salvas, sem reanalisar: a camada de leitura [mechanicView](../src/lib/mechanicView.ts) reescreve a gravidade, o nome e o foco de cada pull ao desenhar (`useViewedPulls`, `useViewedPull`, `useViewedNights`) e tira as escondidas; o que fica salvo no histórico não muda. O nome mostrado é o apelido do usuário, senão o `callout` da regra, senão o `name`. O **Avançado** de cada linha guarda os campos que mudam a análise (medir ou não a mecânica, tolerância, stacks, tempos, papéis e textos) e só eles reanalisam, com **Aplicar e reanalisar**. Exportar, importar e restaurar valem para o boss inteiro. **Acompanhar outra habilidade** abre a lista de habilidades inimigas com a regra nova começando em Só dados.

**Boss sem regras.** Um boss de raide sem regra do app e sem regra do usuário (só as regras gerais, `_global/`) mostra o guia da primeira regra ([RulesGuide](../src/components/RulesGuide.tsx), [rulesGuide](../src/lib/rulesGuide.ts)): um cartão no veredito e na aba Mecânicas com o que falta, três passos (escolher a habilidade, dizer o que ela significa, salvar) e as três habilidades por onde começar (mais dano na raide e uma cortável, sem o corpo a corpo). **Criar a primeira regra** abre a aba Habilidades do boss com os passos no topo, o passo da vez em destaque e as sugeridas primeiro; a tela Mecânicas do boss abre nesse mesmo modo. **Agora não** tira o cartão do veredito daquele boss (`wipe-cause:rules-guide-dismissed`); a aba Mecânicas continua com o guia. Fica fora de masmorra e do link de visualização.

`EnemySpellsTable` é a entrada para descobrir uma habilidade ainda não coberta: apresenta nome, ID, origem, casts, hits e dano. **Criar regra** abre `CreateRule` com o contexto da habilidade: o tipo da regra em palavras simples (tomar é erro, tem que ser cortada, stack que mata…), a prévia do que ela marcaria neste pull, a gravidade e a dica para a raide.

**Efeito ao salvar:** nível, apelido e foco gravam o ajuste e redesenham as telas; o Avançado, a importação, a restauração e a regra nova gravam e solicitam reanálise. Com ao vivo ativo, reinicia o acompanhamento com as regras novas. No desenvolvimento sem backend, os ajustes são demonstrativos e não reprocessam o JSON já aberto.

As regras distribuídas ficam em `encounters/`; o desktop pode carregar YAMLs do usuário por cima das embutidas e aplicar os ajustes. O site aplica os ajustes locais ao núcleo WASM. Configuração de replay e rotação são dados relacionados, mas têm seus próprios processos de manutenção.

Fontes: [BossMechanics](../src/components/BossMechanics.tsx), [MechanicLevel](../src/components/MechanicLevel.tsx), [mechanicView](../src/lib/mechanicView.ts), [mechanicLevels](../src/lib/mechanicLevels.ts), [CreateRule](../src/components/CreateRule.tsx), [EnemySpellsTable](../src/components/EnemySpellsTable.tsx), [rules](../src/lib/rules.ts), [rule_tuning.rs](../src-tauri/src/rule_tuning.rs).

### 3.10 Interrupts e escala

`InterruptsView` mostra casts inimigos cortados ou concluídos, percentual interrompido, tentativas e resultados por jogador. Expansões detalham a participação individual. Quando não há cast interrompível, apresenta um estado vazio específico.

`AssignmentsPanel` recebe uma escala colada de MRT/NSRT ou escrita à mão, na mesma caixa (`NoteBox`) da note de CDs de cura. Numa note NSRT, a escala sai só do bloco `intstart`…`intend`; sem o bloco, não há escala. O parser identifica habilidade por nome ou `{spell:ID}`, reconhece jogadores e organiza grupos por add. A checagem percorre os casts em ordem para mostrar quem tinha a vez, quem cortou e quem cobriu outra pessoa.

**Conexão com o diagnóstico:** perder a própria vez pode afetar veredito e nota. Não ter cortes, isoladamente, não demonstra que alguém descumpriu uma escala. Os detalhes de dispel ficam nos cards de mecânica, não numa aba principal independente.

Fontes: [InterruptsView](../src/components/InterruptsView.tsx), [AssignmentsPanel](../src/components/AssignmentsPanel.tsx), [assignments](../src/lib/assignments.ts).

### 3.11 Jogadores e notas

`PlayersTable` permite comparar o grupo dentro do pull: nota, parse WCL quando disponível, DPS/HPS, dano tomado, mortes, defensivos e poções/healthstones. Dados de potencial do robô podem complementar a apresentação quando existem simulações salvas.

A nota geral em `scorePull` parte de 100 e considera gravidade das falhas, foco, responsabilidade individual, escala de interrupts, mortes decisivas, defensivos disponíveis e tempo vivo. Há tratamento próprio para mortes em massa. No kill, o parse WCL pode reduzir a nota; wipes não têm esse parse de kill.

**Distinções necessárias:** nota geral do jogador, nota de rotação, parse WCL e percentual do potencial simulado são medidas diferentes. Os resumos reutilizam as notas dos pulls; não se deve interpretar um número de rotação como nota global da raid.

Fontes: [PlayersTable](../src/components/PlayersTable.tsx), [score](../src/lib/score.ts), [massDeaths](../src/lib/massDeaths.ts), [wclParses](../src/lib/wclParses.ts).

### 3.12 Desempenho e comparação detalhada

No foco Guilda, `PerformanceView` começa com um seletor de personagem por papel. No foco Solo, recebe o personagem selecionado em Você. Desde a remodelagem do Desempenho ([design](designs/performance-redesign.md)), a tela tem três níveis; as causas, os bursts e a noite vieram depois ([design](designs/burst-comparison.md)):

1. **Cabeçalho e placar.** Uma linha com *Comparar com* (Tops, Na raide ou Robô), a referência numa pílula que abre a lista, o menu do Warcraft Logs e Compartilhar. Embaixo, a faixa **Noite** (`NightStrip`: um pull por barra contra a mesma referência; clicar troca de pull; só com 2 ou mais pulls comparáveis, e não para healer nem no Robô) e as causas da diferença (`CauseCards`, conta em `causes.ts`): Força do golpe, Casts, Crítico e Ritmo somam a diferença de dano por segundo (sem críticos de um dos lados, como no Robô, o Crítico não aparece), e a causa aberta mostra os números dela ao lado de **Para o próximo pull**. Quando menos da metade do dano da referência sai de habilidade do guia, Casts e Força viram **Golpes e pets**. Healer, Augmentation e quem está sem referência ficam com o placar (`PerfScore`): dano (ou HPS efetivo) por segundo vivo, tempo parado, cooldowns em dia e nota da rotação, cada número com o link da aba que o explica. Análise antiga, sem críticos nem bursts, mostra o que tem e o botão **Reanalisar o log**.
2. **Para o próximo pull.** Uma lista só, pelo custo estimado (`mergeLosses` em `solo.ts`): os erros do pull, o que a referência mostra (usos de cooldown a menos, primeiro uso atrasado, habilidade castada bem menos, poção, decisões de proc e cooldown, contexto dos tops) sem repetir o mesmo item. Três à vista, o resto em "Mais N", e o que está certo numa linha de ✓. Cada linha tem a barra do custo e, quando há, a barra você × referência.
3. **Abas do detalhe**, com contador onde há o que corrigir: **Onde perdeu dano** (gráfico com o tempo parado, os golpes do boss depois dos quais você parou e um momento escolhido por vez, os mesmos da página Você (`lossMoments`): um trecho, ou um burst com barras, crítico e casts; para healer, **Cura**), **Bursts** (`Bursts`: o mapa com as duas faixas ligadas por ordem e uma linha por burst, com dano, crítico e cooldowns dos dois; o clique abre os casts, e o burst 1 traz a abertura), **Cooldowns** (`CooldownTimeline`: a referência em faixa, seus usos em ponto e o tempo pronto e parado em vermelho; os cooldowns de ocasião ficam atrás de um botão; clicar num uso abre os 20 s seguintes ao lado da referência, com as mesmas barras de dano), **Abertura** (só healer; o que faltou ganha o selo "falta"), **Casts** (barras por minuto, começando só nas diferenças; os casts com o proc ativo e o dano tomado a mais), **Personagem** (`Character`: itens, status, buffs, consumíveis e talentos) e **Guia da spec** (a prioridade marca "você errou aqui"). Os casts de um trecho e da janela do burst ficam em `CastTimeline`: régua com os segundos, uma linha por pessoa com o tempo parado hachurado e a morte, quantos casts cada um fez e o instante nas duas linhas com o mouse; clicar numa habilidade apaga as outras; no teclado, uma parada por faixa e setas entre os casts. A página abre na aba do erro de maior custo; a aba e o modo da referência ficam ao trocar de jogador.

| Referência | Disponibilidade e finalidade |
| --- | --- |
| Top players do WCL | Busca referências da spec no encontro; carrega o fight selecionado e compara produção e decisões |
| Na própria raid | Amostras elegíveis da mesma spec na noite, inclusive outro pull do personagem |
| Robô / SimulationCraft | Para DPS e tanks elegíveis; simula setup e modelo da luta |
| Composição parecida, para healer | Restringe a comparação detalhada a logs externos com composição próxima; não oferece um colega da raid como referência |

Com o Robô, `BotComparison` monta a referência com `botSample` e usa as mesmas causas e abas; o % do potencial fica no lugar da diferença, e a ficha da simulação, recolhida. Enquanto não há simulação, ficam o placar e a lista. A presença de cada bloco depende dos dados e da referência carregada; sem referência, Cooldowns mostra os usos possíveis da rotação.

O top escolhido (DPS e tank) é lido pelo mesmo núcleo: `loadTop` pede ao comando `wcl_reference` só os eventos dele, do boss e do dano de um tank, e recebe o `Pull` com ele. O resultado fica em `refStore`, por boss, dificuldade e spec, até fechar o app: serve aos outros pulls do boss, ao Desempenho e à página Você. Os bursts vêm do núcleo ([bursts.rs](../crates/wipe-core/src/bursts.rs)), pelas habilidades com `burst: true` em `rotations/`.

`RotationPanel` combina resultado calculado pelo núcleo com referências distribuídas dos tops: erros, abertura, usos possíveis de cooldown, prioridades e guia da spec. A referência distribuída pode funcionar sem uma consulta nova ao WCL: ela é baixada por spec quando a tela precisa ([refs](../src/lib/refs.ts) e `RefsGate`, em Desempenho, Você e CDs de cura), com aviso de carregando e, se falhar, a tela sem a comparação e **Tentar de novo**; o comparador interativo de tops depende da integração.

Fontes: [PerformanceView](../src/components/perf/PerformanceView.tsx), [PerfScore](../src/components/perf/PerfScore.tsx), [FixList](../src/components/perf/FixList.tsx), [PerfTabs](../src/components/perf/PerfTabs.tsx), [CauseCards](../src/components/perf/CauseCards.tsx), [NightStrip](../src/components/perf/NightStrip.tsx), [Bursts](../src/components/perf/Bursts.tsx), [DamageCompare](../src/components/perf/DamageCompare.tsx), [Character](../src/components/perf/Character.tsx), [CooldownTimeline](../src/components/perf/CooldownTimeline.tsx), [RotationPanel](../src/components/RotationPanel.tsx), [WclTops](../src/components/WclTops.tsx), [performance](../src/lib/performance.ts), [causes](../src/lib/causes.ts), [bursts](../src/lib/bursts.ts), [refStore](../src/lib/refStore.ts), [bench](../src/lib/bench.ts), [decisions](../src/lib/decisions.ts).

### 3.13 Robô / SimulationCraft

O robô aparece no comparador individual e no resumo do boss para a raide. O fluxo individual escolhe um pull elegível, constrói o perfil a partir do setup/talentos e do modelo da luta, executa o SimulationCraft e salva o resultado. A interface apresenta progresso, cancelamento, erros e opção de simular novamente.

O modelo considera aspectos como duração, movimento, alvos/adds, disponibilidade de alvo, fases/vida e buffs temporários. Desde a v0.40.0 ([notas](releases/v0.40.0.md)), o robô fica na fase de execute (abaixo de 20% e de 35%) pelo mesmo tempo que a luta, medido pela vida do boss em cada fase (`bossEndPct` em `simProfile.ts`); análises antigas, sem essa linha de vida, usam a vida do boss no corte. As suposições e o detalhamento pertencem ao resultado da simulação: a porcentagem de potencial depende desse modelo.

`RaidBot` coloca DPS e tanks com setup/spec em fila, reaproveita os resultados salvos e permite simular os que faltam. `usePotentials` leva esses resultados aos jogadores do pull (`useNightPotentials` existe em `botRaid.ts`, mas a Evolução ainda não o usa), e o próprio `RaidBot` os lê no resumo do boss (`loadPotentials`). Consultar a Evolução não dispara uma simulação nova.

**Disponibilidade:** a execução exige o desktop; há uma ponte opcional de desenvolvimento em `vite.config.ts` (`POST /__simc`), que roda o SimulationCraft de `WIPE_DEV_SIMC_EXE` e guarda os resultados em localStorage. O backend web comum declara o recurso indisponível.

Fontes: [BotComparison](../src/components/perf/BotComparison.tsx), [botSim](../src/lib/botSim.ts), [simProfile](../src/lib/simProfile.ts), [botRaid](../src/lib/botRaid.ts), [simc.rs](../src-tauri/src/simc.rs). Ver também [simulação](simulation.md).

### 3.14 Replay curto, replay completo e clipes

Há três usos relacionados, com necessidades diferentes:

| Recurso | Dados necessários | Onde aparece |
| --- | --- | --- |
| Replay de um erro/morte | Tracks e referências de tempo capturados na análise | Mortes, mecânicas, pares e Solo |
| Replay completo | `Pull.fight`, ou origem e offset/fight ID para carregar a luta inteira | Aba Replay |
| Clipe WebP | Replay e momentos escolhidos; alguns caminhos usam o pull completo | Botão Clipe, Compartilhar e Discord |

`FightReplay` usa `loadFullPull` para obter a luta completa sob demanda. O desktop pode reler o log local ou buscar o fight do WCL; o site usa o arquivo ainda aberto ou a fonte WCL. O replay completo inclui o combate inteiro, sem o corte estatístico de mortes. A sessão guarda um cache limitado de pulls completos para evitar releitura a cada troca de aba.

A tela integra `ReplayView`, quadros da raid (que podem ser recolhidos para deixar o mapa livre), vida dos bosses, medidores de dano/cura (também recolhíveis), linha do tempo com fases/mortes/falhas e painel de eventos da unidade selecionada. Há controles de reprodução, velocidade, zoom e visibilidade de chão, áreas, auras na cabeça, nomes e marcas; no teclado, Espaço toca ou pausa e ← → andam no tempo (com Shift, um passo maior).

As sobreposições usam regras e dados de posição: frontais, áreas, soaks, explosões, orbs, adds/fantasmas, defensivos de área e marcas do grupo, conforme o boss e a captura. A arena é alinhada aos dados por `arenas.ts` e `data/arenas.json`; a imagem do raidplan.io fica no projeto (`public/arenas/`), com o crédito no canto do mapa. O próprio app informa que o replay está em construção e pode ter inconsistências.

Entre a v0.38.0 e a v0.42.0 (notas da [0.38.0](releases/v0.38.0.md), [0.39.0](releases/v0.39.0.md), [0.41.0](releases/v0.41.0.md) e [0.42.0](releases/v0.42.0.md)), o motor do replay passou a desenhar, para qualquer boss cuja regra ou dado descreva a mecânica (os bosses citados são exemplos):

| Capacidade | Como aparece |
| --- | --- |
| Frontal | Setor no tamanho medido, enchendo durante o cast, com o próximo tracejado até 10s antes (Coiled Altar) |
| Poças | Tracejadas quando vêm, com “em Ns”, e cheias no chão (Noxious e Defiled Ground) |
| Contagens | Arco que fecha e segundos até o soak, a explosão, o debuff de quem carrega algo ou o próximo cast (`replayTimers.ts`) |
| Fragmentos | O que alguém tem que pegar no chão, com “faltam N” ao lado de quem pega |
| Escudos | Anel no inimigo, uma marca por stack e quanto já absorveu |
| Área à frente do boss | Círculo onde o golpe cai; o que ninguém pegou fica vazio (Stone Breaker do Twin Fangs) |
| Ondas | Setas em volta de quem foi marcado e, depois, uma barra por direção andando até a borda (Plague Froth do Vashnik); onda de cast de um inimigo na direção de quem ela acertou, saindo de um ponto (fora da arena) com a frente tracejada (Caustic Waves das caudas da Ula'tek) |
| Adds | Cor e ícone por tipo de add; o quadro do boss conta quantos estão vivos |
| CC e portal | Área ou anel do CC dos players, com “quem: o quê”; as pontas do Demonic Gateway (`data/utility.json`) |
| Lugares da sala | Nomes de pontos da arena, como as fontes do Vashnik |
| Sala girada | `rotation` em `data/arenas.json` gira a imagem quando a sala está girada no mundo (Vashnik, -58°) |

O menu **Camadas**, no canto do mapa (`MapLayersMenu` em `ReplayView.tsx`), tem as seções No chão, Debuffs na cabeça, Áreas e Detalhes, com o selo "N ocultos" quando há algo escondido; em Detalhes ficam contagens, próximo frontal e cast, animações, CC dos players, portais do warlock, quem cortou o cast e lugares da sala. CC e portais só existem no replay completo, e lugares da sala só quando a arena tem marcas (`marks`). Ao lado ficam **Nomes** (só no replay completo), **Marcas** (só com marcas de chão) e o enquadramento; tempo, clipe, velocidade e momentos ficam numa linha só em cima do trilho. A escolha fica em `replayPrefs.ts`. O mapa é legível em qualquer tamanho ([replay-methods.md](replay-methods.md), princípio 12): o texto tem tamanho fixo na tela (`--tk`); cada player mostra o próprio nome fixo embaixo do ponto, e bosses/adds posicionam seus rótulos sem se cobrir ([mapLabels.ts](../src/lib/mapLabels.ts)); uma contagem em vários players vira uma etiqueta só; bosses e adds são ícones redondos (`SvgRoundImage` em `SpellIcon.tsx`); adds iguais colados viram um ícone com o número e marcadores colados se afastam com um fio até a posição real (`spreadMarkers`); perigo usa cores quentes, defensivo de raid é verde pontilhado, e a imagem da arena fica apagada. A linha do tempo é uma tabela como a do Warcraft Logs: colunas **Nome** e **Qtd.** (a contagem na cor da gravidade), cada erro um traço alto na cor da gravidade e o que deu certo um traço baixo verde, o cast do boss com duração como barra por baixo, e o botão **Leves** abre as faixas de mecânica leve. Ela pode mostrar **uma faixa por mecânica** ou juntar as falhas numa faixa só. Com um player em foco, um bloco **Em <player>** mostra o uptime de cada debuff da regra e de cada defensivo nele (`auraUptimes` em `fight.ts`); clicar num trecho vai até ele. Desde a v0.56.0, a régua fica colada embaixo do slider, a agulha e a linha do mouse (com o tempo) atravessam todas as faixas, mortes coladas viram uma bolha com a contagem que aproxima ao clicar, e o trecho depois da call de wipe fica hachurado. Em cima dos controles, chips com os **momentos principais** (primeiro erro grave, primeira morte, pico de erros graves em 5 s, call de wipe ou fim da análise) vão para logo antes de cada um, com setas para o anterior e o próximo. O botão **Níveis** troca o nível de cada mecânica, o mesmo da tela Mecânicas do boss (o padrão é a `severity` da regra; só o peso dos orbs fica em `replayPrefs.ts`, e os Pesos antigos passam para os ajustes do boss uma vez): Causa do wipe e Grave ficam à vista, Leve e Só dados ficam num grupo recolhido e as escondidas somem. Com um player em foco, só as mortes e os erros dele ficam acesos. O cálculo fica em `timelineMoments.ts`. As peças do mapa ficam em `replayLayers.tsx`.

**Dependência importante:** uma análise salva pode conter informação suficiente para um replay curto e ainda precisar do arquivo/fonte original para o replay completo. No site, recarregar a página perde o objeto `File` em memória; pode ser necessário reabrir o log.

Fontes: [FightReplay](../src/components/FightReplay.tsx), [ReplayView](../src/components/ReplayView.tsx), [fullReplay](../src/lib/fullReplay.ts), [replayHazards](../src/lib/replayHazards.ts), [replayClip](../src/lib/replayClip.tsx), [ClipButton](../src/components/ClipButton.tsx), [arenas](../src/lib/arenas.ts).

### 3.15 Vídeo do Warcraft Recorder

O vídeo é um painel de gravação real, associado ao pull por `matchVideos`; não é o replay desenhado no mapa. O desktop combina gravações locais e, quando configuradas, gravações da nuvem da guilda. O botão Vídeos no cabeçalho leva à configuração e informa cobertura.

Quando há POV, `PullView` oferece abrir/fechar vídeo. Os botões `PlayAt`, distribuídos pelo diagnóstico, mortes, mecânicas e perdas individuais, usam `SeekContext` para abrir o vídeo no momento do evento com antecedência. Trocar de POV preserva o instante para rever a mesma cena por outro jogador.

Sem vídeo associado, esses botões não aparecem. O painel tem mensagens específicas para arquivo local ausente e falha de vídeo remoto. No desenvolvimento no navegador, o Vite serve os vídeos de `WIPE_DEV_VIDEO_DIR` em `/__video`.

Fontes: [VideoPanel](../src/components/VideoPanel.tsx), [wcr](../src/lib/wcr.ts), [wcr.rs](../src-tauri/src/wcr.rs), [wcr_cloud.rs](../src-tauri/src/wcr_cloud.rs).

### 3.16 Você — Solo, DPS/tank

O app tenta identificar quem gravou o log ou usa o personagem escolhido. Se não encontrar alguém, pede a escolha explicitamente. Reports WCL não oferecem a identidade de quem gravou o arquivo; a seleção fica lembrada por nome.

`SoloPullView` é o resumo do pull: o placar (produção, rotação, sobrevivência, erros de mecânica), **Onde você perdeu dano** (`LossMoments`: até três bursts ou trechos de maior perda contra a referência, cada um com o link que abre o Desempenho nele), a lista **Para o próximo pull** com o mesmo componente do Desempenho (`FixList`), mas só com os erros do pull contra os tops, sem os itens contra uma referência escolhida, e **Sobrevivência e mecânicas**. Rotação, cooldowns e guia ficam em Comparação detalhada: o número da rotação no placar abre essa aba. Mortes e falhas individuais podem abrir replay e vídeo.

A referência resumida é o top escolhido do Warcraft Logs, baixado sozinho quando a conta está ligada; sem ela, uma amostra compatível da mesma spec na noite ou um pull melhor do próprio personagem. Escolher tops e outras referências fica em Comparação detalhada. O personagem selecionado conecta o pull aos resumos Solo e à Evolução Solo.

Fontes: [SoloPullView](../src/components/SoloPullView.tsx), [solo](../src/lib/solo.ts), [mode](../src/lib/mode.ts).

### 3.17 Você — Solo, healer

A mesma tela muda a leitura para cura: o placar mostra o HPS efetivo com a mediana das referências. Contexto de dano recebido pela raid, composição, participação na cura, overheal e uso de habilidades ficam em Comparação detalhada. As referências distribuídas de `src/data/heal-refs/` vêm de logs externos; `HealerPanel` explica a seleção e mostra faixas, em vez de tratar HPS bruto como nota isolada.

Em Comparação detalhada, a aba **Cura** apresenta contexto, ajustes e origem da cura. **Cooldowns** alinha usos a ocorrências de mecânicas, diferenciando uma habilidade não usada de uma mecânica que sequer ocorreu naquele pull. Isso permite relacionar o conselho ao momento da luta, não apenas a um número de usos.

Fontes: [HealerPanel](../src/components/HealerPanel.tsx), [healer](../src/lib/healer.ts), [cdAnchors](../src/lib/cdAnchors.ts). Ver também [análise de healers](healer-analysis.md).

### 3.18 Sua noite e resumo do boss — Solo

`SoloNightView` organiza os bosses em que o personagem aparece. Cada bloco mostra melhor produção, mediana de rotação, erros recorrentes e tabela de pulls com morte, mecânicas e o que mais custou. `SoloBossView` abre esse conteúdo restrito ao boss selecionado.

**Saída:** escolher o pull leva à mesma `PullView` no foco Solo. Não há um segundo conjunto independente de análises individuais.

Fonte: [SoloNight](../src/components/SoloNight.tsx).

### 3.19 Evolução — Guilda e Solo

O insumo é o conjunto de análises salvas, obtido por `historyTrends`; abrir um JSON avulso no modo de desenvolvimento não o adiciona automaticamente a esse conjunto. A leitura fica guardada na memória ([pageCache](../src/lib/pageCache.ts)), a mesma para a Evolução da guilda, a do Solo e o Tier: voltar para a tela não relê; relê quando o histórico muda (noite nova, reanálise ou noite apagada) ou no botão **Atualizar**. O boss escolhido fica como estava. Cada noite vem da versão enxuta (`compact` em [history.rs](../src-tauri/src/history.rs), o mesmo corte em [web/history](../src/web/history.ts)): sem recap, eventos, posições do replay (`tracks`) e, da rotação, só nota, achados (sem os textos de dica), CDs e tempo parado, gravada em `<id>.trends.json` (o corte antigo, `<id>.compact.json`, vira o novo sem abrir o `.gz`). No app, `history_trends_night` manda uma noite por vez, em bytes; as 65 noites de 12/2026 caíram de 514 MB para 140 MB (tudo junto passava do maior texto que a página lê).

| Guilda — `TrendsView` | Solo — `SoloTrendsView` |
| --- | --- |
| Seleção por boss/dificuldade, agrupamento da guilda e opção de incluir pug | Seleção de personagem e bosses em que ele participou |
| Melhor progresso por noite, gatilhos de wipe, evolução das notas e problemas recorrentes | Melhor produção, mediana de rotação, mortes e erros por pull entre noites |
| Tabela de jogadores ordenável (nota média, mortes por pull; quem jogou menos de 30% dos pulls recolhido), painel Destaques da prog (Quem menos/mais morre, Quem mais causou wipes e cards de top 3 com barra, de quem jogou ≥30% dos pulls), cards Gravidade das mortes: DPS e Mortes que viraram wipe, botão Reanalisar as noites deste boss (só desktop) e Compartilhar (o cartão da Evolução, resumo ou completo); painel Métricas do grupo com a escolha por boss do resumo (total das noites, players somados nas noites com quantas repetiram) | Gráficos e tabela da trajetória individual |
| Pode apresentar os parses de kill já salvos | Depende dos campos de análise individual presentes nos relatórios |

A unificação de GUIDs ocorre antes de comparar análises locais e WCL. Sem isso, a mesma pessoa poderia aparecer como identidades separadas. Sem histórico ou sem participação do personagem, há estados vazios. Uma única noite permite leitura parcial, mas não estabelece evolução entre sessões.

Fontes: [TrendsView](../src/components/TrendsView.tsx), [TrendsPanels](../src/components/TrendsPanels.tsx), [SoloNight](../src/components/SoloNight.tsx), [trends](../src/lib/trends.ts), [guids](../src/lib/guids.ts).

### 3.19b Tier — Guilda

`TierView` mostra o tier do escopo inteiro ([design](designs/tier-review.md); várias raides juntas desde o [raid-tiers](designs/raid-tiers.md): os bosses de todas, os reports do WCL de cada zona e o Raider.IO de cada raide, com a colocação do cabeçalho pela raide principal; pulls de PTR ficam de fora; tier ainda em PTR mostra `TierUpcoming`, com a data e os bosses de cada raide); o que lê e baixa (noites, reports do WCL, Raider.IO e progstats.io) e as contas ficam guardados como na Evolução, até o histórico mudar ou o **Atualizar**. Os pulls vêm das análises salvas (`historyTrends`, só a raid da guilda) e, com o login do Warcraft Logs, de todos os reports da guilda na zona da raide (`fetchTierReports`); os dois se juntam sem repetir pull. A colocação, os pulls e as kills das outras guildas do realm vêm do Raider.IO e a faixa típica de cada boss do progstats.io, pelo comando `ext_stats` (hosts fixos, cache de 6 h; no site, direto do navegador). Estrela e nêmesis usam a Evolução de cada boss com corte de 50% dos pulls da prog (`TIER_MIN_SHARE`); os prêmios do tier usam a prog de todos os bosses somada (`tierBoard` em [trends](../src/lib/trends.ts)), com o mesmo corte. O grupo de comparação (realm, ou as guildas 8/8 da região ou do mundo) fica em `wipe-cause:tier-compare`. Fica fora do modo Solo. No link de visualização ([design](designs/tier-share.md)), a guilda, o fuso e os reports enxutos vêm de quem compartilhou (`wipe-cause:tier-shared`, gravado pela `TierView` e mandado pelas escolhas da tela, `SHARED_KEYS`), sem o botão de analisar; o link com `#tier` abre direto nessa tela.

Partes: cabeçalho com colocação; tempo (corrido, noites, em noites, em combate, entre pulls, calendário, dias da semana); linha do tempo da prog contra a mediana das kills do grupo escolhido (realm, região ou mundo); contra as outras guildas (pontos por guilda, ordem da kill, quantas fizeram mais pulls, o melhor boss); cartão por boss com meme por regra (`memeFor`); prêmios, títulos (`tierTitles`: um por jogador, sobre o placar sem corte, [design](designs/tier-titles.md)) e números do tier. Com login, as noites da prog que só estão no WCL (`missingNights`) aparecem num aviso (`TierMissing`) e com contorno no calendário; o botão analisa todas pelo `analyzeAll` do `App.tsx`. Sem login, o tempo usa só as noites salvas, com aviso, e a comparação some. **Compartilhar** usa `tierPosts`: um cartão por seção (`TierCard.tsx`, com os mesmos painéis), 5 no resumo e 7 no completo com os títulos (o vídeo fica com os 4 primeiros); o vídeo (`tierVideo.ts`) junta os cartões do resumo num WebP animado e vai no primeiro post (`video`), como o clipe vai no cartão do wipe.

Fontes: [TierView](../src/components/TierView.tsx), [TierPanels](../src/components/TierPanels.tsx), [tierReview](../src/lib/tierReview.ts), [tierSources](../src/lib/tierSources.ts), [extstats.rs](../src-tauri/src/extstats.rs).

### 3.20 Perguntar à IA

`AskView` monta um dossiê do pull e contexto dos pulls do mesmo boss na noite. O usuário pode ler o dossiê, escolher uma sugestão ou escrever uma pergunta. Sem provedor, a aba mostra um aviso com o botão Configurar, que abre a seção IA das configurações.

Cada pergunta envia o prompt de sistema/dossiê e até dez mensagens recentes. A conversa fica em memória por encontro e instante de início, preservando-a ao trocar de aba na sessão. Isso não é o histórico persistente de análises.

O contexto liga mortes, mecânicas, recursos, posições, notas e marcações manuais. Nomes dos jogadores fazem parte do conteúdo enviado ao provedor escolhido. Na UI de desenvolvimento, pode haver uma configuração e resposta de demonstração; isso não comprova uma chamada externa real.

Fontes: [AskView](../src/components/AskView.tsx), [aiContext](../src/lib/aiContext.ts), [ai](../src/lib/ai.ts), [ai.rs](../src-tauri/src/ai.rs), [web/integrations](../src/web/integrations.ts).

### 3.21 Compartilhar

`ShareMenu` recebe os posts do escopo (`sharePosts`: pull, boss, noite, Evolução, Tier; Solo e comparação de desempenho montam o seu) e produz a representação adequada. Permite alternar Resumo/Completo (na noite e no boss, Marcados (N) / Página inteira). Imagem = o cartão principal (no Tier, `wholeImage`: todos os cartões numa imagem só, a página inteira); HTML/PDF = todos os cartões; Discord = uma mensagem por cartão.

**Noite e boss ([design](designs/page-share.md)):** a imagem é a própria tela. `SummaryPanels.tsx` lista os cartões de cada tela (`PageSection`: id, título, padrão marcado, `group: 'metrics'` nas métricas do grupo, `render`), e `lib/pageShare.tsx` junta os marcados (`summary`, "Marcados (N)") ou todos (`full`, "Página inteira") num `PageCard`: a moldura do `Card` com os mesmos componentes no modo parado (`StillContext`, `ui/Still.tsx`: painel aberto, sem botões; o "+N" das listas segue o que o usuário abriu, salvo em `summary.people.*`). A escolha fica em `wipe-cause:share-pick:<tela>` (só a diferença do padrão). Na tela, cada cartão fica num `ShareSlot` (`share/ShareSlot.tsx`), que no modo **Escolher cartões** ganha a caixinha; a barra embaixo é o `PagePicker`. No Discord, `split` corta a página em imagens de até ~1600 px (`measureParts` + `groupParts`), uma por mensagem.

As ações incluem copiar imagem, salvar PNG, salvar HTML e PDF quando solicitado pelo chamador ou selecionada a versão completa. O pull pode oferecer WebP animado dos momentos relevantes. Ações de Discord dependem de backend e webhook configurado; o menu também pode oferecer mensagem textual quando o chamador fornece o payload.

**Conexão:** o Compartilhar e o envio automático do ao vivo usam os mesmos posts de `lib/sharePosts.tsx` (cartão, título, clipe do wipe respeitando a opção de clipe, cartões extras): mudar um muda os dois. Na noite e no boss, mudar um painel da tela muda a imagem. O cartão da Evolução usa os mesmos painéis da tela (`TrendsPanels.tsx`). Gerar um clipe de replay é distinto de exportar a gravação do Warcraft Recorder.

Um post pode levar `video` (gerado só quando pedem: o item Vídeo do menu e o Discord, junto do cartão), `tone` (a cor da mensagem: vermelho no wipe, verde no kill, azul no resto) e `view` (a tela que a mensagem abre).

**Link da guilda ([discordLink](../src/lib/discordLink.ts)):** `withGuildLink` põe na primeira linha do `content` de toda mensagem (imagem, texto, clipe e teste) um link para a `view` dela no site: `?g=<guilda>#k=<chave>&…`, com a rota de [viewRoute](../src/lib/viewRoute.ts). Usa só a guilda padrão (a mesma em que o app publica), acha a noite publicada pelo começo do pull e, se ela ainda não está no site, manda o link geral. O estado da guilda vale 60 s; sem login, sem noite publicada ou com o site lento (5 s), a mensagem vai sem o link ou com o último conhecido. Imagens seguidas da mesma tela levam o link só na primeira. Liga e desliga em Configurações → Discord (`wipe-cause:discord-guild-link`). Sem o link da guilda, o Tier leva o link de visualização com `#tier`, se ele estiver ligado.

Fontes: [ShareMenu](../src/components/share/ShareMenu.tsx), [sharePosts](../src/lib/sharePosts.tsx), [pageShare](../src/lib/pageShare.tsx), [ShareSlot](../src/components/share/ShareSlot.tsx), [PagePicker](../src/components/share/PagePicker.tsx), [share](../src/lib/share.ts), [cartão de pull](../src/components/share/PullCard.tsx), [discordLive](../src/lib/discordLive.tsx).

### 3.22 Ao vivo, avisos e resumo automático

No desktop, o ao vivo pode seguir o arquivo local ou o report ao vivo da guilda. O log local recente tem preferência; sem ele e com guilda conectada, o app consulta o WCL e reanalisa quando aparecem pulls novos. A primeira leitura estabelece a base: os pulls antigos não são tratados como novos.

No site, com a pasta de logs (Chrome, Edge ou Firefox com a pasta arrastada), o ao vivo segue o `WoWCombatLog` mais novo da pasta enquanto a aba fica aberta ([web/live](../src/web/live.ts)): a cada 3 s lê só o trecho novo, e no `ENCOUNTER_END` espera 2 s e reanalisa o log inteiro (o app espera 1,5 s); os dois continuam de onde a análise começou, e um pull que termina durante ela entra na olhada seguinte. No site o ao vivo só atualiza a tela: o envio ao Discord, o resumo da noite e a publicação para a guilda a cada pull ficam no app.

```mermaid
sequenceDiagram
    participant Fonte as Log local / Warcraft Logs
    participant Live as useLive + backend
    participant App as App
    participant UI as Pull / histórico / aviso
    participant Discord as Canal configurado
    Fonte->>Live: Novo pull disponível
    Live->>Live: Analisar e distinguir pulls novos
    Live->>App: Relatório atualizado + fresh pulls
    App->>UI: Atualizar dados, histórico e LiveToast
    App->>UI: Abrir novo pull se o usuário acompanha o mais recente
    opt Autoenvio configurado para esse resultado
        App->>Discord: Cartão e clipe, conforme configuração
    end
```

O usuário pode continuar examinando um pull antigo, outra noite, a Evolução, o Tier ou Configurações: a atualização não desloca seu foco (`followsLive` em [follow](../src/lib/follow.ts)), e o **Ver** do aviso leva ao pull novo. O mesmo vale para uma análise que a pessoa pediu e deixou rodando enquanto foi para outra tela: aparece o aviso **Análise pronta**, com **Abrir**. Apenas novos pulls de raid geram o aviso e o fluxo de envio; conteúdo de masmorra não provoca a mesma abertura automática.

Há dois gatilhos automáticos adicionais: abertura do WoW, quando configurada no desktop, e detecção de report ao vivo da guilda. A descoberta automática da guilda é distinta do polling de um ao vivo já ligado.

O Discord respeita webhook, pausa global e as opções de cada wipe, cada kill, resumo da noite e clipe (todas ligadas por padrão). Com a opção do resumo da noite ligada, `useNightRecap` envia o resumo quando o acompanhamento é desligado ou após 30 minutos sem pull novo. O resumo da noite leva os cartões marcados da noite e, de cada boss sem kill na noite, os cartões marcados do boss (`nightPosts(..., { withBosses: true })`); o boss com kill já foi no kill. O cabeçalho oferece pausar/retomar o autoenvio sem apagar a configuração. Com mais de uma pessoa no ao vivo, cada pull e o resumo saem de um app só (**A vez de enviar**, em "Análises da guilda").

Fontes: [live](../src/lib/live.ts), [autoLive](../src/lib/autoLive.ts), [live.rs](../src-tauri/src/live.rs), [LiveControls](../src/components/LiveControls.tsx), [LiveToast](../src/components/LiveToast.tsx), [discordLive](../src/lib/discordLive.tsx).

### 3.23 Configurações, idioma e atualização

A tela tem quatro grupos (mais Experimentais, no desktop, depois de destravado): **Geral** (linhas com o controle à direita, que vale na hora: idioma, ao vivo quando o WoW abrir e corte de mortes), **Logs do WoW** e **Integrações** (cartões com o status ao lado do nome e um botão que diz o que faz; as integrações vão duas por linha, e a aberta ocupa a linha inteira) e **Sobre**, sempre aberto no fim. Interruptores salvam na hora; campos de texto têm botão de salvar. Fontes: [SettingsView](../src/components/settings/SettingsView.tsx).

| Seção | Conteúdo | Recursos que dependem dela |
| --- | --- | --- |
| Pasta de logs do WoW | Detectar, escolher e conferir diretório, no desktop | Lista local e acompanhamento |
| Combat log no jogo | Orientação de `/combatlog` e Advanced Combat Logging | Qualidade de HP, recap, setup e posições |
| Ao vivo quando o WoW abrir (Geral) | Interruptor: abertura na bandeja e início do acompanhamento | Fluxo desktop automático |
| Corte de mortes | Preferência para novas análises | Limites estatísticos de cada wipe |
| Warcraft Logs | Login; conectado, a chave para ligar o ao vivo sozinho quando a guilda começa a raid (ligada por padrão). O cliente próprio da API fica em “Avançado”, ou é a única opção num build sem o login embutido | Noites remotas, complemento local/WCL, parses, tops e ao vivo da guilda |
| Guilda | O status (noites publicadas, ou "Precisa do Warcraft Logs") vem sem abrir o cartão. Em blocos separados: link da guilda (copiar, abrir, **Gerar link novo** só para oficiais e GM), **Publicar sozinho no ao vivo** (interruptor que vale na hora, só no desktop), **Ajustes da tela** (de quem são; **Usar os meus** só para oficiais e GM), as noites publicadas com o uso da guilda (**parte N de M** nas que chegaram em partes) e **Noites do seu histórico** | Análises da guilda (3.25) |
| Vídeos do Warcraft Recorder | Pasta de vídeos e conta/nuvem da guilda, no desktop | POVs e atalhos temporais |
| Discord | Webhook (com Salvar e teste) e os envios automáticos em interruptores que valem na hora (cada wipe, clipe, cada kill, resumo da noite); **Link da guilda antes do cartão**, em toda mensagem | Compartilhar no canal e autoenvio ao vivo |
| IA | Provedor, URL, modelo, chave e teste | Dossiê e perguntas |
| Sobre | Versão, atualizações e diretório de regras quando disponível; 7 toques na versão destravam os recursos experimentais | Manutenção desktop, regras do usuário e grupo Experimentais |
| Experimentais → Link de visualização | Só no desktop e só depois de destravar (opção `experimental` do `settings.json`): liga e desliga o link, mostra o endereço para copiar e desliga os recursos experimentais | Link de visualização (3.24) |

No site, o grupo do essencial se chama **Essencial** e tem a pasta, o combat log no jogo e o Warcraft Logs (que sai de Integrações); o selo do topo diz o que falta (a pasta ou a conta do Warcraft Logs), e a contagem de opcionais inclui Vídeos do Warcraft Recorder, Discord e IA. O cartão Pasta de logs do WoW escolhe a pasta pelo seletor (Chrome, Edge) ou mostra onde soltar a pasta arrastada (Firefox), a mesma da Nova análise; o cartão Vídeos do Warcraft Recorder permite escolher a pasta local (File System Access API / `webkitdirectory`) e conectar a nuvem da guilda; não aparece a linha Ao vivo quando o WoW abrir. No desenvolvimento sem backend, a linha Ao vivo quando o WoW abrir e os cartões Warcraft Logs, Guilda, Discord e IA mostram que só existem no app instalado.

O idioma pode seguir o sistema ou ser escolhido entre português e inglês. A troca remonta as telas para atualizar textos construídos em memória, preservando o relatório aberto; o backend também recebe a escolha.

`UpdateBanner` e o indicador de versão apresentam checagem, versão disponível, download, erro e instalação no desktop. O site não executa o instalador do app.

Fontes: [SettingsView](../src/components/settings/SettingsView.tsx), [ShareForm](../src/components/settings/ShareForm.tsx), [GuildForm](../src/components/settings/GuildForm.tsx), [WclApiForm](../src/components/settings/WclApiForm.tsx), [DiscordForm](../src/components/settings/DiscordForm.tsx), [AiForm](../src/components/settings/AiForm.tsx), [updater](../src/lib/updater.ts), [i18n](../src/i18n/index.ts).

### 3.23b Doação

O coração no rodapé da lateral abre `DonateView` (`page = 'donate'`): o Buy me a coffee e o Pix (QR code e copia e cola). Nada no app depende de doar; a tela não segue a noite aberta, como as Configurações.

Fontes: [DonateView](../src/components/DonateView.tsx), [App](../src/App.tsx).

### 3.24 Link de visualização (experimental)

Com o link ligado, o app sobe um servidor em `127.0.0.1` que serve a própria interface e `/api/invoke`, que só aceita comandos de leitura (`live_status`, `history_list`, `history_load`, `history_trends`, `fight_replay`, `rules_get`, `rules_view_base`, `talent_tree`, `simc_saved_get`, `share_prefs_get`, `ext_stats`) com a chave do link (`?k=`, 12 caracteres). O `fight_replay` só relê os logs das noites do histórico, os `WoWCombatLog*.txt` das mesmas pastas ou da pasta de logs (e subpastas diretas), e os reports do WCL que já estão no histórico. Um túnel rápido do Cloudflare (`cloudflared`, baixado na primeira vez e preso ao processo do app por um Job Object) dá o endereço público `https://….trycloudflare.com`, que muda a cada vez que o link é ligado.

No navegador de quem abre, o build do app fora do Tauri entra no modo de visualização ([viewer](../src/lib/viewer.ts), `inViewer` em [backend](../src/lib/backend.ts)): o selo “Só para ver” no topo, a última raide aberta (a que começou por último, `latestRaid` em [follow](../src/lib/follow.ts), não a salva por último), e nada que analise, salve, configure ou envie (nova análise, reanalisar, corte, fixar/apagar, Configurações, Warcraft Logs, ajuste e criação de regras, IA, anotação, marcas e Discord). O histórico é relido a cada 5 s com o ao vivo de quem compartilha ligado (20 s sem); a noite aberta salva de novo atualiza a tela, quem está no último pull ou no resumo vai para o pull novo com o aviso no canto, uma noite nova só abre sozinha para quem estava na anterior mais recente (os outros recebem o aviso **Noite nova** com **Abrir**), e o topo mostra o estado do ao vivo de quem compartilha. No `tauri dev`, `WIPE_DEV_SHARE=1` liga o link só neste PC (com `=tunnel`, também o túnel) e escreve o endereço no terminal; no Vite, o modo exige `?viewer=1`.

**Início ([ViewerHome](../src/components/viewer/ViewerHome.tsx)):** a página inicial do modo de visualização (`page = 'home'`). No topo do app (`Header`), o modo `readOnly` oculta o seletor inativo de corte e o nome cru do arquivo de log, deixando apenas a contagem de pulls. A faixa traz uma barra por pull do boss (altura relativa ao melhor pull, estrela no melhor pull, filtro **Todos / Melhores / Kills** acima de 5 pulls; clicar, ← → e Anterior/Próximo trocam o pull). Abaixo da faixa, a barra de personalização começa pelo seletor de personagem (**Escolher personagem**: quem jogou na noite, `nightRoster`, com busca pelo nome; **Ver todos** tira o escolhido), que vale em qualquer perfil e também define o personagem do Solo; ao lado, os perfis prontos (**Essencial**, **Healer**, **Completo**) e o menu **Personalizar** para ligar/desligar cada bloco da tela (preferências guardadas no `realLocalStorage` do visitante por [viewerPrefs](../src/lib/viewerPrefs.ts), `wipe-cause:viewer-prefs:v1`, separadas das escolhas da guilda). O pull visto mostra resultado e progresso por fase (com selos **Melhor pull** e corte `análise até m:ss`), o card **Você neste pull** (`MyTryCard` em [ViewerPanels](../src/components/viewer/ViewerPanels.tsx), quando há personagem escolhido: sobrevivência, erros de mecânica próprios, defensivos livres, nota de rotação, volta rápida para **Ver todos** e atalho **Ver meu desempenho →** abrindo a aba `Você` em Solo), gatilho, primeira morte decisiva, a história das mortes ([DeathStory](../src/components/viewer/DeathStory.tsx), cálculo em [deathStory](../src/lib/deathStory.ts): faixa das fases, marca de cada morte com o ícone do que matou, mais de 3 coladas viram uma marca com o número, a call de wipe ou o corte, e a lista com quem morreu, para quê e os defensivos livres; os marcos nunca ficam atrás de **Mostrar mais**) e atalho **Ver detalhes →**, erros graves por habilidade com barras e atalho **Ver mecânicas →**, e as métricas do grupo salvas para o boss (`TryMetrics` em [ViewerPanels](../src/components/viewer/ViewerPanels.tsx); o chip de cada pessoa leva o replay aos momentos dela, `metricMoments` em [bossMetrics](../src/lib/bossMetrics.ts)). Ao lado (quando habilitado), o resumo do boss na noite (`summarizeNight`: melhor, pulls, tempo em combate, gatilhos com barras, mortes decisivas por player). O pull visto vem do App (`homePullId`; null = acompanhando), que o põe no endereço da página (seção 2). Acompanhando, anda sozinho com pull novo; voltar a um pull antigo para de acompanhar e mostra o botão do pull novo. Embaixo (quando habilitado), o card do replay do pull (`FightReplay`, que só carrega quando o card aparece ou num ▶): os ▶ do gatilho, da primeira morte, do card pessoal, de cada erro (`findingMoment`), as mortes e os chips das métricas mandam `seekTo` ({t, n, guid}) para o replay ir 3 s antes, selecionar o player e tocar, sem sair da página. "Análise completa" abre o `PullView`. Os CDs da note não aparecem no Início (ficam na análise completa). Em até 760 px (`.app.is-viewer`), sem lateral e com o logo levando ao início.

**Discord:** com o link ligado, `discord_post` e `discord_post_files` ([discord.rs](../src-tauri/src/discord.rs)) põem "👁️ Ver ao vivo: <link>" no fim do `content` (o link fixo, senão o do túnel; `<>` evita a prévia; o texto é cortado para caber nos 2000 caracteres).

**Escolhas da tela:** o app manda ao servidor do link, a cada 10 s quando mudam, as chaves do localStorage listadas em [sharedPrefs](../src/lib/sharedPrefs.ts) (note de CDs de cura e textos da escala, métricas do grupo por boss, cards recolhidos `summary.*`/`trends.*`, parses do WCL, camadas do replay, CDs escolhidos no desempenho, o nível, o apelido e o foco das mecânicas (`mechanic-view`) e as escolhas do Tier, `tier-compare` e `tier-shared`), pelo comando `share_prefs_set`; o servidor guarda só em memória e entrega por `share_prefs_get`. No navegador do visitante, [viewerStorage](../src/lib/viewerStorage.ts) troca o `localStorage` por uma cópia em memória antes de qualquer outro módulo, o [main](../src/main.tsx) espera as escolhas (até 5 s) antes de desenhar, e cada releitura do histórico aplica as novas e redesenha o conteúdo. Nenhuma das escolhas compartilhadas vai para o localStorage do visitante (no site, o mesmo da versão web); já as preferências pessoais do visitante (`wipe-cause:viewer-prefs:v1`, em [viewerPrefs](../src/lib/viewerPrefs.ts)) e a sessão da guilda (`wipe-cause:guild-session`) continuam gravadas no `realLocalStorage`. A note fica só para leitura e as métricas sem Adicionar, sugestões, mover e tirar.

**Link fixo:** com um token do GitHub (permissão `gist`, no cofre do sistema), a cada vez que o túnel abre o app grava `{url, key}` num Gist secreto ([share_gist.rs](../src-tauri/src/share_gist.rs)); desligar grava `url: null`, e fechar o app tenta o mesmo em até 3 s. O link é `keter45.github.io/wipe-cause/?v=<id do Gist>`: o site (build web) com `?v=` entra no modo de visualização, lê o Gist pela API do GitHub (de novo no máximo a cada 60 s) e chama `/api/invoke` do túnel; o servidor só libera CORS para a origem do site. Sem resposta (app desligado, túnel caído), o site mostra que o app está desligado e segue tentando; Gist apagado, que o link não existe mais. A chave fica a mesma entre um dia e outro (`share_key`); **Gerar link novo** troca a chave e apaga o Gist. O link que estava ligado liga sozinho quando o app abre (`share_on`).

Fontes: [share.rs](../src-tauri/src/share.rs), [share_gist.rs](../src-tauri/src/share_gist.rs), [viewer](../src/lib/viewer.ts), [ShareForm](../src/components/settings/ShareForm.tsx), [App](../src/App.tsx).

### 3.25 Análises da guilda no site

Quem analisou publica a noite para a guilda e membros logados no Warcraft Logs (com personagem na guilda) veem pelo site, sem log e sem app ([design](designs/guild-share.md)). O site e a API ficam no Cloudflare Pages: as Pages Functions ([functions/api](../functions/api/%5B%5Broute%5D%5D.ts) → [functions/lib/api](../functions/lib/api.ts)) guardam o índice das noites e a configuração criptografada da nuvem do Warcraft Recorder da guilda (`wcr_cloud`) no D1 ([schema](../functions/schema.sql)) e os arquivos no R2 (ou num KV, [stores](../functions/lib/stores.ts)).

**Publicar:** botão **Publicar para a guilda** no topo, ao lado do Warcraft Logs, com uma noite aberta ([GuildPublish](../src/components/GuildPublish.tsx), o mesmo código no app e no site). Exige o login do WCL: a API troca o token por uma sessão de 24 h com as guildas em que a pessoa é Recruit ou acima (`currentUserRank` do WCL); o token não fica no servidor. No app, só essa troca passa pelo Rust ([guild.rs](../src-tauri/src/guild.rs), o token fica no cofre e só vai para o site das guildas). [publishNight](../src/lib/guild.ts) manda a análise (com os caminhos dos logs reduzidos ao nome do arquivo e os números arredondados por `roundNumbers`) e o replay completo de cada pull, relido do log ou do WCL no PC de quem publica, no formato binário compacto ([guildCodec](../src/lib/guildCodec.ts): `WCR1` para a análise, `WCP1` para cada replay sem o que a análise já tem) comprimido com Zstd ([guildZstd](../src/lib/guildZstd.ts), compressor WASM carregado sob demanda; [design](designs/guild-compact-storage.md)). Ao publicar uma noite com 2 ou mais replays novos (até 20 MiB), todos os replays vão em um único blob `replays` (`WCK1`, reduzindo para 2 gravações KV por noite); envios incrementais (ao vivo), pulls únicos ou packs acima de 20 MiB usam `p/<fnv(arquivo)>-<offset>`, enviados em sequência (pausa de 150 ms entre blobs quando há mais de 2). `api()` faz retry com backoff em `429`/`502`/`503`/`504` transitórios e quedas momentâneas de rede (sem repetir no limite diário do KV), e [GuildBulkPublish](../src/components/settings/GuildBulkPublish.tsx) pausa 400 ms entre noites. A versão compacta da Evolução não vai (republicar apaga a que estava); o replay que não pôde ser gerado fica com a versão já publicada. Republicar a mesma noite substitui. Cada guilda tem 1 GB (`GUILD_QUOTA_BYTES`).

**Ao vivo e a mesma noite de duas pessoas** ([design](designs/guild-live-publish.md)): no app, com o ao vivo e o login do WCL, cada pull novo da raide vai sozinho para o site ([guildLive](../src/lib/guildLive.ts), chamado no `onLiveReport` do App): a análise e só os replays que ainda não estão no site (`published`; o `keep` do commit mantém os outros). Um envio de cada vez; pulls que chegam no meio viram um envio só. Na noite do ao vivo o botão Guilda vira o indicador **Na guilda · hora** ("Publicando…"; erro com **Tentar de novo**). Cada noite leva o dia da raide (`raidDay`, a madrugada até 6h conta no dia anterior), os bosses (`encontro:dificuldade`), os pulls (`pullKeys`) e o grupo em hashes curtos (`roster`); na publicação manual, o `begin` e o `commit` respondem `409 conflict` quando outra pessoa já publicou o mesmo id ou um dos mesmos pulls (nas noites de versões antigas, sem `pullKeys`, o mesmo dia com um boss em comum); o envio sozinho com a vez manda só os pulls que faltam, e só essas noites antigas dão conflito. O conflito para o envio sozinho e o botão Guilda volta com as duas versões (quem, pulls, kills, melhor try): **Deixar a de Fulano** ou **Substituir pela minha** (`replace`, que apaga as partes da outra pessoa que repetem pulls). `publishNight` confere o conflito antes de reler os replays. **Publicar sozinho no ao vivo** (Configurações → Guilda, ligado) desliga.

**Noite em partes** ([design](designs/raid-turn.md)): a mesma raide pode chegar em mais de um envio (o WoW reabriu e começou outro log, ou outra pessoa continuou). O servidor ([raid](../functions/lib/raid.ts)) reconhece a raide pelo grupo e pelo horário e dá às partes o mesmo `run`; a noite da mesma pessoa só sai quando a nova tem todos os pulls dela (sem `pullKeys`, quando começou no mesmo pull), e só depois de a nova estar gravada. A mesma noite com menos pulls do que o site tem não grava (`behind`). O `begin` devolve em `covered` os pulls que já estão em outra parte: `publishNight` corta esses pulls antes de enviar e, se não sobrar nenhum, não envia nada (o botão Guilda e o envio em lote dizem que já estão no site). Quem vê recebe uma noite só: [nightParts](../src/lib/nightParts.ts) junta as entradas e as análises (pulls por horário, numeração refeita por boss), e o link de qualquer parte abre a noite inteira. Em Configurações → Guilda cada parte é uma linha ("parte 1 de 2") e se apaga sozinha. Um envio em andamento reserva o id da noite por 2 h (tabela `uploads`), para outra pessoa não gravar por cima, e o que sobrou de envios vencidos é apagado aos poucos.

**A vez de enviar** ([design](designs/raid-turn.md)): com vários apps no ao vivo da mesma raide, um manda ao Discord e um publica no site; os outros ficam de reserva. O servidor ([turn](../functions/lib/turn.ts), tabela `turns`, rota `turn`) guarda uma linha por guilda, serviço (`site` ou o hash do canal do Discord) e raide; cada troca soma 1 no `epoch`, e o `commit` de quem perdeu a vez recebe `409 turn`. Um reserva assume se o responsável não começa um pull em 90 s, se começa e não entrega em 4 min, ou na hora, se o log dele é do PC e o do responsável é do Warcraft Logs ou se o pull falhou ou foi pulado no Discord (`missed`). Quem assume no meio de um envio espera ele terminar (`busy`), para a mensagem não sair dobrada. No app, [raidTurn](../src/lib/raidTurn.ts) pede a vez antes de cada envio e guarda a fila de quem espera; sem login, sem guilda ou com o servidor fora do ar, o Discord envia sem perguntar. O topo ([GuildLiveChip](../src/components/GuildLiveChip.tsx)) mostra **Na guilda · hora**, **Fulano publica · hora** ou **Esperando Fulano…** e abre **Quem envia nesta raide**, com **Assumir**; o botão Discord mostra **Fulano envia**. Quando a vez troca sozinha, sai um aviso no canto. Desligar o ao vivo, pausar o Discord ou desligar **Publicar sozinho no ao vivo** passa a vez. Quem desliga o ao vivo por último manda o resumo da noite.

**Ajustes da tela** (métricas, note de cura, camadas): valem os do último oficial que publicou; os de um membro, só enquanto nenhum oficial definiu. Configurações → Guilda diz de quem são, e um oficial troca com **Usar os meus** (rota `prefs`).

**Ver:** o link `?g=<guilda>#k=<chave>` põe o site no modo de visualização (`viewerGuild` em [backend](../src/lib/backend.ts)): selo com o nome da guilda no topo, as noites publicadas na lateral, Início, Evolução e Tier, e nada que analise ou configure. [guildView](../src/lib/guildView.ts) guarda a chave no sessionStorage, tira-a do endereço e responde `history_list`, `history_load`, `fight_replay` (a parte do replay por cima do pull da análise, `withReplay`), `history_trends` (as compactas: o `guild_trend`, a parte `trend` das noites publicadas antes ou a análise enxugada no navegador, três por vez, guardadas no IndexedDB por versão publicada) `share_prefs_get` (as escolhas do último oficial que publicou; sem oficial, as do último membro) e `guild_info` pela API, com o `live_status` sempre parado e as escritas recusadas (`read_only`); o resto vai para os comandos do site. Blobs no formato novo (`x-wipe-codec: zstd-v1`) são descomprimidos no navegador com `fzstd` e reconstruídos pelo [guildCodec](../src/lib/guildCodec.ts); noites empacotadas (`packed: true`) baixam todos os replays de uma vez por `fight_replays` (`pack-v1`) e ficam em cache em memória enquanto a noite está aberta (com fallback para `fight_replay` em pulls avulsos ou noites antigas); noites antigas em `gzip` seguem saindo como JSON gzip pela inspeção dos 4 primeiros bytes em [functions/lib/api](../functions/lib/api.ts). A chave é derivada de um sal da guilda no D1 (HMAC), então qualquer membro logado recupera o link atual. Sem noites publicadas, a tela vazia só avisa; com a chave trocada ou outra falha de acesso, ela oferece **Entrar com o Warcraft Logs** (`?settings=guild`).

**Detecção automática e aviso de link ativo** ([guildAutoLink](../src/lib/guildAutoLink.ts)): no app desktop e no site completo (fora do modo visitante), quando o usuário está logado no Warcraft Logs, uma verificação periódica (na abertura, a cada 5 min e ao focar a aba, com intervalo mínimo de 1 min) checa `guildStatus` nas guildas do usuário (começando pela padrão) e, se houver link ativo com noites publicadas, exibe a faixa `GuildLinkBanner` abaixo do topo e o atalho **Só para ver** no `Header` — sem redirecionar automaticamente. Se o usuário fechar a faixa clicando no **×**, o fechamento fica gravado em `wipe-cause:guild-link-dismissed` (sessionStorage) e o app para de checar por novos links e de exibir a notificação até o fim da sessão. No modo visitante da guilda no site, o botão **Analisar log** abre o endereço raiz do analisador completo.

**Configurações → Guilda** ([GuildForm](../src/components/settings/GuildForm.tsx)): o link da guilda (copiar, abrir), **Gerar link novo** (só oficiais e GM; o link antigo para de abrir) as noites publicadas com o uso da guilda (apagar é de quem publicou ou de um oficial) e **Noites do seu histórico** ([GuildBulkPublish](../src/components/settings/GuildBulkPublish.tsx)): as noites do histórico que faltam no site, nunca publicadas ou reanalisadas depois de publicadas (`pendingNights`), com a escolha de quais e **Publicar as N noites**, uma a uma pelo mesmo `publishNight`, com a barra da noite e da etapa; para no primeiro erro (limite da guilda, sessão); as noites em conflito ficam de fora, listadas no fim.

Fontes: [functions/lib/api](../functions/lib/api.ts), [guild](../src/lib/guild.ts), [guildAutoLink](../src/lib/guildAutoLink.ts), [guildCodec](../src/lib/guildCodec.ts), [guildZstd](../src/lib/guildZstd.ts), [guildLive](../src/lib/guildLive.ts), [guildView](../src/lib/guildView.ts), [GuildPublish](../src/components/GuildPublish.tsx), [GuildForm](../src/components/settings/GuildForm.tsx), [guild.rs](../src-tauri/src/guild.rs).

## 4. Como os dados percorrem o app

```mermaid
flowchart LR
    Arquivo[Combat log] --> API[lib/api + backend]
    WCL[Reports WCL] --> API
    API --> Desktop[Tauri / Rust]
    API --> Web[Comandos web / Worker WASM]
    Regras[Encounters + ajustes + dados de jogo + rotações] --> Core[wipe-core]
    Desktop --> Core
    Web --> Core
    Core --> Report[LogReport / Pull]
    Report --> Historico[Histórico salvo]
    Report --> Dominio[Veredito / notas / resumos / perdas / replay]
    Marcas[Notas / marcas / escala] --> Dominio
    Dominio --> Telas[Telas Guilda e Solo]
    Historico --> Evolucao[Evolução]
    Historico --> Tier[Tier]
    WCL --> Tier
    Externo[Raider.IO + progstats.io via ext_stats] --> Tier
    Telas --> Cartoes[Compartilhar / clipes]
    Dominio --> Dossie[Dossiê da IA]
    Simc[SimulationCraft + resultados salvos] --> Telas
    Report --> Guilda[Site da guilda: API + D1 + R2/KV]
    Guilda --> Visitante[Link ?g=: Início, Evolução, Tier]
```

### Contrato central

O contrato TypeScript de [types.ts](../src/types.ts) espelha a serialização Rust de [report.rs](../crates/wipe-core/src/report.rs), em camelCase.

| Estrutura | Conteúdo | Consumidores principais |
| --- | --- | --- |
| `LogReport` | Origem, qualidade do log, corte, pulls, erros de regra e fontes locais/WCL | `App`, histórico, cabeçalho e seleção |
| `Pull` | Encontro/dificuldade, tempos, resultado, bosses, jogadores, mortes, mecânicas e origem para releitura | Todas as visões analíticas |
| `PlayerStats` | Papel/spec, produção, recursos, casts, golpes críticos e bursts (análises novas), setup e rotação quando presentes | Jogadores, desempenho, Solo, simulação |
| `Death` | Momento, golpe final, recap, debuffs, recursos e posição/replay | Mortes, perdas, veredito e IA |
| `MechanicResult` | Tipo, gravidade, avaliação, falhas, participantes, créditos e eventos | Mecânicas, culpa, nota, métricas e resumos |
| `FightData` e tracks | Eventos e trajetórias para a luta completa ou trechos | Replay, clipes e detalhe temporal |
| `WipeCall`, `cutoffT`, `analyzedMs` | Limite interpretativo/estatístico do pull | Contagens, médias, mortes consideradas e apresentação |

Campos opcionais são relevantes à compatibilidade: relatórios antigos podem não ter casts, setup, dados completos de replay ou origem para releitura. O frontend contém mensagens para vários desses casos. A versão compacta do histórico, que alimenta a Evolução, vem sem `raidSeries`, `enemyHits` e `tracks` no pull, sem `recap`, `debuffs`, `mechanicDamage` e `positions` nas mortes, sem `events` e `snapshots` nas mecânicas e sem `takenByAbility`, `interruptLog`, `casts`, `damageBySpell`, `healingBySpell`, `damageByTarget`, `setup`, `cdHeals` e `bursts` nos jogadores e, da `rotation`, só com `specName`, `patch`, `tree`, `score`, `findings` (sem `tip` e `detail`), `downtimeMs`, `activeMs` e `cooldowns` (`compact()` em `history.rs` e `src/web/history.ts`); o código da Evolução precisa aceitar esses campos ausentes (a falha descrita adiante veio daí).

### Responsabilidades por camada

| Camada | Responsabilidade |
| --- | --- |
| `crates/wipe-core` | Tokenizar eventos, montar pulls, aplicar dados/regras, avaliar mecânicas e rotação, capturar posições e produzir relatório. No app e na CLI, log a partir de 32 MiB tem até 4 pulls analisados ao mesmo tempo; na web a análise é em série |
| `crates/wipe-wasm` | O núcleo compilado para WebAssembly, que `src/web/engine.ts` e `src/web/worker.ts` chamam na versão web |
| `src-tauri/src` | Arquivos, comandos nativos, monitoramento, credenciais/integrações, histórico, vídeos e execução do SimC |
| `src/web` | Implementar os nomes de comandos no navegador, chamar Worker/WASM, manter arquivos abertos e persistir dados |
| `src/lib` | Transformações para apresentação: veredito, notas, agregação, comparações, perdas, replay, cartões e contexto de IA |
| `src/components` | Navegação visual, interação e composição dos dados de domínio |
| `encounters`, `rotations`, `data`, `src/data` | Conhecimento distribuído de bosses, specs, arenas e referências |

A análise não é inteiramente feita no React nem inteiramente no Rust: o núcleo produz evidências estruturadas; o domínio TypeScript agrega e interpreta essas evidências para as diferentes telas.

## 5. Ligações que exigem cuidado ao alterar uma feature

| Mudança | Caminho afetado |
| --- | --- |
| Alterar corte no cabeçalho | Salva preferência e reanalisa relatório; no ao vivo, reinicia acompanhamento com o valor novo |
| Alterar corte em Configurações | Muda a preferência para novas análises; não substitui sozinha o relatório aberto |
| Detectar call de wipe | Define o trecho considerado e mantém o restante visível como contexto; repercute em mortes, falhas e resumos |
| Ajustar o Avançado de uma regra (tolerância, stacks, culpa) | Reanálise → mecânicas → veredito e notas → placares, resumos, cartões e IA |
| Mudar nível, apelido ou foco de uma mecânica | Sem reanálise: camada de leitura ([mechanicView](../src/lib/mechanicView.ts), `viewPull`) → veredito, nota, métricas, linha do tempo, replay e Discord, também nas noites já salvas, no link de visualização e na guilda |
| Adicionar marca manual | Armazenamento local → veredito, nota e contexto da IA; não reescreve os eventos brutos |
| Alterar anotação | Atualiza a nota textual compartilhada entre pull/aviso/contexto; não é uma penalidade por si só |
| Colar escala de interrupts | Reavalia responsabilidade por cast → diagnóstico e descontos por perder a vez |
| Conectar WCL | Disponibiliza fontes remotas, associação da noite, parses e comparação com tops |
| Receber parse de kill | Atualiza notas derivadas e resumos dependentes; não cria parse para wipe |
| Unificar GUIDs | Mantém identidade consistente entre fontes e noites; afeta agrupamento por jogador |
| Salvar simulação | Alimenta potencial no comparador, no robô do resumo do boss e na tabela de jogadores do pull (a Evolução não usa) |
| Trocar personagem Solo | Atualiza Você, resumos Solo e seleção de evolução |
| Trocar idioma | Atualiza textos da UI, domínio e backend; o relatório fica aberto |
| Apagar análise do histórico | Retira um insumo da evolução; não apaga o combat log original |
| Publicar a noite para a guilda ou ligar o envio sozinho no ao vivo | Sessão do WCL → [guildCodec](../src/lib/guildCodec.ts) (`WCR1`/`WCP1`/`WCK1`) + [guildZstd](../src/lib/guildZstd.ts) → API do site (`begin`/`commit`, conflito dos mesmos pulls, partes da mesma raide) → D1 e R2/KV → o que o link `?g=` mostra; mudar o formato do `LogReport` ou do replay exige atualizar o codec binário e muda também o que o visitante lê (`withReplay`, a Evolução calculada no navegador) |
| Mudar as rotas de tela ([viewRoute](../src/lib/viewRoute.ts)) ou o que é publicado | O link da guilda no começo das mensagens do Discord ([discordLink](../src/lib/discordLink.ts)), que acha a noite publicada pelo começo do pull |
| Alterar a Evolução (`buildTrends`, destaques, corte de participação), o histórico salvo ou a guilda do WCL | Muda o Tier: estrela, nêmesis e prêmios vêm da Evolução de cada boss (com corte de 50%), e o tempo e os pulls do tier vêm do histórico e dos reports da guilda; analisar as noites que faltam usa o mesmo lote do "Analisar todos" |

O corte por N mortes é aplicado a wipes; kills preservam a luta completa. Quem morre só depois do corte não leva a culpa, mas também não aparece como vivo (`lateDeath` em [solo](../src/lib/solo.ts)). O replay completo também representa a luta inteira, portanto pode mostrar eventos posteriores ao limite usado nas estatísticas.

## 6. Persistência e integrações

### Onde cada dado vive

No desktop, histórico, configurações e ajustes de regras são gravados por [store.rs](../src-tauri/src/store.rs): o arquivo novo só toma o lugar do antigo depois de inteiro, e o índice, o `settings.json` e os ajustes guardam a versão anterior em `.bak`. Arquivo estragado volta dessa cópia (o estragado fica em `.broken`); o índice do histórico também é refeito das análises da pasta. Análise que não pôde ser salva avisa na tela (`saveError`).

| Dado | Desktop | Site |
| --- | --- | --- |
| Análises e índice do histórico | Diretório de dados do app, `history/`, relatórios comprimidos e versões compactas para evolução | IndexedDB |
| Configurações gerais | `settings.json` no diretório de configuração (inclui `experimental`, que destrava o link de visualização, e do link: `share_key`, `share_gist`, `share_github_user` e `share_on`; o token do GitHub fica no cofre do sistema), mais preferências da UI em localStorage | localStorage e módulos web |
| `cloudflared` do link de visualização | `cloudflared/` no diretório de dados do app, baixado na primeira vez que o link é ligado | Não se aplica |
| Regras YAML do usuário | `encounters/` no diretório de dados do app, por cima das embutidas | Não se aplica |
| Ajustes de regras (com nível, apelido e foco das mecânicas) | `rule-tuning/<encounter_id>.json`, com a cópia de leitura em localStorage `wipe-cause:mechanic-view` | IndexedDB, com a mesma cópia |
| Notas e marcas | localStorage por encontro e início do pull | Mesmo mecanismo |
| Escala e métricas escolhidas | Preferências locais | Preferências locais |
| Note de CDs de cura (versões) | localStorage `wipe-cause:heal-note:<encounter>:<dificuldade>`, com até 20 versões; a chave da escala `wipe-cause:assignments:<encounter>:<dificuldade>` guarda o texto da versão mais nova ([healNote](../src/lib/healNote.ts)) | Mesmo mecanismo |
| Seção "CDs de cura" do resumo do boss aberta ou recolhida | localStorage `wipe-cause:heal-note-open` (`0` = recolhida) | Mesmo mecanismo |
| Modo, personagem e masmorras abertas na lateral | localStorage | localStorage |
| Preferências da tela | localStorage: `wipe-cause:locale` (idioma), `wipe-cause:auto-live` (ligar o ao vivo sozinho), `wipe-cause:wcl-guild` (guilda do WCL), `wipe-cause:onboarded` (primeiros passos vistos), os cards recolhidos `wipe-cause:summary.*`, o tier do escopo `wipe-cause:tier-scope` (`auto` ou o id do tier; vai no link de visualização), o grupo de comparação do Tier `wipe-cause:tier-compare`, a guilda e os reports do Tier para o link `wipe-cause:tier-shared`, os cards recolhidos da Evolução `wipe-cause:trends.*`, o personagem do Solo `wipe-cause:solo-char`, os bosses em que o guia da primeira regra foi fechado `wipe-cause:rules-guide-dismissed`, o último log aberto `wipe-cause:last-file`, o jogador do Desempenho `wipe-cause:perf-player`, o cache das descrições do Wowhead `wipe-cause:wowhead:` e os ajustes de regra da demonstração `wipe-cause:demo-tuning:`, os cartões desmarcados do Compartilhar `wipe-cause:share-pick:` (noite e boss) as masmorras abertas na lista de pulls `wipe-cause:dungeons-open`, o id do app para a vez de enviar `wipe-cause:device` e o link da guilda nas mensagens do Discord `wipe-cause:discord-guild-link` (`0` = sem ele) — em [storage](../src/lib/storage.ts), que também declara a chave do link fixo de visualização, `wipe-cause:viewer-key`, guardada no sessionStorage da aba — além das preferências pessoais do visitante `wipe-cause:viewer-prefs:v1`, definidas em [viewerPrefs](../src/lib/viewerPrefs.ts) e gravadas no `realLocalStorage` | localStorage |
| Corte de mortes e filtro da Nova análise | localStorage `wipe-cause:death-cutoff` e `wipe-cause:logs-filter` | localStorage |
| Parses do WCL e link do report por log | localStorage | localStorage |
| Preferências do replay (camadas, chão, áreas, auras na cabeça por boss, nomes, marcas, medidores, faixas por mecânica, quadros recolhidos) | localStorage | localStorage |
| Eventos baixados do WCL | `wcl-events-v5/<código>/fight-<id>-<fim>.json.gz` no diretório de dados do app, dos 6 reports mais recentes | IndexedDB (`wcl-events:<código>:v5:<id>:<fim>`), com o mesmo limite. O fim do fight no nome faz um fight que cresceu ser baixado de novo |
| Eventos dos jogadores de referência | `wcl-refs-v1/` no diretório de dados do app, um arquivo por jogador e fight, os 30 mais recentes | IndexedDB (`wcl-refs:<código>:<fight>:<nome>:<fim>`), com o mesmo limite |
| Respostas do Raider.IO e do progstats.io (Tier) | `ext-cache/` no diretório de dados do app, por 6 h | Sem cache próprio (o navegador pede de novo) |
| Simulações | Diretório `simc/saved/` | Execução e persistência SimC indisponíveis; só no `npm run dev` fora do Tauri, a ponte `/__simc` executa o SimC e o resultado salvo vai para o localStorage `wipe-cause:sim:` |
| Conversas com IA | Memória da sessão por pull | Memória da sessão por pull |
| Noites publicadas para a guilda | D1 (`guilds`, `nights`, `uploads` com os envios em andamento e `turns` com a vez de enviar) e R2/KV do site no Cloudflare; a sessão da API no localStorage `wipe-cause:guild-session`, o envio sozinho no ao vivo em `wipe-cause:guild-auto-live` (`0` = desligado) e o fechamento do aviso de link ativo na sessão em `wipe-cause:guild-link-dismissed` (sessionStorage) | O mesmo; no visitante, a chave do link no sessionStorage `wipe-cause:guild-key` e as compactas no IndexedDB, em `guild-trend:<guilda>:<noite>:<publishedAt>` |
| Arquivo aberto para reanálise/replay | Caminho do arquivo original | Objeto `File` em memória enquanto a página está aberta; no Chrome e no Edge, também o acesso ao arquivo (`FileSystemFileHandle`) no IndexedDB, em `log-handle:<nome>`, para o replay e o Reanalisar depois de recarregar |
| Pasta de logs do site | Pasta configurada ou detectada | Chrome/Edge: o acesso à pasta (`FileSystemDirectoryHandle`) no IndexedDB, em `log-folder`; Firefox: a pasta arrastada só na memória da aba. Os bosses de cada log em `log-peek:<nome>` (tamanho, data e peek) |
| Dados só do site | Não se aplica | localStorage com o prefixo `wipe-cause:web:` (configurações dos módulos web e `wcl-events-used`, a última vez que cada report do WCL foi usado, para apagar os eventos dos mais antigos; `wcl-refs-used`, o mesmo para os jogadores de referência) |

O desktop tem armazenamento próprio de credenciais para integrações, separado de diversas preferências de UI. No site, integrações como IA e Discord guardam configurações/chaves em localStorage; não se deve atribuir a elas as garantias do cofre do sistema. O Discord do site começa com os envios de wipe, kill, resumo da noite e clipe ligados, mas o ao vivo do site só atualiza a tela e não manda nada sozinho: só o envio manual pelo Compartilhar acontece. Detalhes de cada integração estão nos respectivos módulos, não numa política única de armazenamento.

Fontes: [history.rs](../src-tauri/src/history.rs), [settings.rs](../src-tauri/src/settings.rs), [web/store](../src/web/store.ts), [web/history](../src/web/history.ts), [web/integrations](../src/web/integrations.ts), [notes](../src/lib/notes.ts), [marks](../src/lib/marks.ts).

### Limites de comunicação externa

| Integração | Dados/serviço envolvidos | Onde aparece |
| --- | --- | --- |
| Warcraft Logs | Login/API, reports, eventos (uma fila para a noite toda, com até 4 consultas ao mesmo tempo; no app, os logs do PC são lidos ao lado do download), rankings e parses | Nova análise, cabeçalho, jogadores, desempenho e Você |
| Warcraft Recorder Cloud | Conta/guilda e URLs/metadados de POVs; no site, as consultas passam pelo proxy de CORS [workers/wcr-proxy](../workers/wcr-proxy/README.md) (`VITE_WCR_CLOUD_API`), e a pasta local vem do File System Access (handle no IndexedDB) | Configurações e vídeo do pull |
| Discord | Payload, imagem, clipe e o link da guilda (com a chave) enviados ao webhook configurado; um `GET` no webhook para saber o canal da vez de enviar (só no app) | Compartilhar e acompanhamento ao vivo |
| Provedor de IA | Dossiê, nomes, notas, pergunta e mensagens recentes | Perguntar à IA |
| Distribuição de SimC | Download/atualização do executável; simulação executada localmente | Robô |
| Atualizador do app | Metadados e instalador da release | Versão, Sobre e banner |
| Raider.IO | Nome, reino e região da guilda; colocação, pulls e kills das guildas do realm (comando `ext_stats`, fontes fixas; no site, direto do navegador) | Tier |
| progstats.io | Id do boss e dificuldade; faixa típica de pulls e horas de prog no mundo | Tier |
| GitHub (Gists) | Token com permissão `gist`; o Gist secreto guarda o endereço atual do túnel e a chave do link, e qualquer um com o id do Gist (o link fixo) lê os dois | Experimentais → Link de visualização e o site em `?v=` |
| Cloudflare (túnel rápido) | Download do `cloudflared` no GitHub; o túnel repassa ao servidor local a interface e as respostas da API de leitura (histórico com nomes de players e caminhos dos logs) para quem tem o link | Experimentais → Link de visualização |
| Cloudflare Pages (análises da guilda) | Token do WCL só na troca pela sessão; a análise da noite (nomes dos players, sem as pastas do PC), os replays (compactados em `WCR1`/`WCP1`/`WCK1` + Zstd; compactas `trend` existem apenas como legado de noites antigas) as escolhas da tela de quem publica (as de um oficial têm prioridade), os pulls e o grupo em hashes (`pullKeys`, `roster`), para a vez de enviar o id do app e o hash do canal do Discord (mesmo sem publicar), e a conta da nuvem do Warcraft Recorder da guilda (senha criptografada com AES-GCM, `encryptWcrPass` em `functions/lib/api.ts`), para membros logados no WCL com personagem na guilda | Botão Guilda, Configurações → Guilda e o site em `?g=` |
| Assets/documentação de jogo | Ícones, detalhes de habilidades e imagens de arena conforme o caminho; árvore de talentos do Raidbots | Tooltips, replay e Personagem |

A análise de um arquivo local usa o núcleo local. Integrações opcionais acrescentam suas próprias comunicações; a frase “log analisado localmente” não significa que perguntas à IA ou envios ao Discord permaneçam no dispositivo.

## 7. Mapa de arquivos para manutenção

| Área | Pontos de entrada |
| --- | --- |
| Aplicação e páginas | [App](../src/App.tsx), [main](../src/main.tsx), [styles](../src/styles.css), [vite.config.ts](../vite.config.ts) (`webSiteAssets`), [site/](../site) (`/about/`, `/pt-br/`, SEO e manifesto web) e [public/favicon.svg](../public/favicon.svg) |
| Navegação | [Header](../src/components/Header.tsx), [Sidebar](../src/components/Sidebar.tsx), [PullList](../src/components/PullList.tsx), [DonateView](../src/components/DonateView.tsx), [viewRoute](../src/lib/viewRoute.ts) (endereço por tela), [navDrawer](../src/lib/navDrawer.ts) (a lateral em gaveta), [follow](../src/lib/follow.ts) (quando a noite ou o pull novo abre sozinho) |
| Importação e fontes | [LogBrowser](../src/components/LogBrowser.tsx), [web/folder](../src/web/folder.ts) (pasta de logs do site), [web/live](../src/web/live.ts) (ao vivo do site), [api](../src/lib/api.ts), [logs.rs](../src-tauri/src/logs.rs) (pasta de logs do WoW), [wcl_source.rs](../src-tauri/src/wcl_source.rs) (noite pelo WCL), [wcl_pool.rs](../src-tauri/src/wcl_pool.rs) (fila de download), [wcl.rs](../src-tauri/src/wcl.rs) (API do WCL), [wcl_auth.rs](../src-tauri/src/wcl_auth.rs) (login do WCL), [guildNights](../src/lib/guildNights.ts) (noites da guilda no WCL), [core/wcl.rs](../crates/wipe-core/src/wcl.rs), [core/peek.rs](../crates/wipe-core/src/peek.rs), [core/local_pulls.rs](../crates/wipe-core/src/local_pulls.rs) (pulls que o log do PC já cobre); na web, [web/commands](../src/web/commands.ts) (despacho dos comandos), [web/engine](../src/web/engine.ts) e [web/worker](../src/web/worker.ts) (núcleo em WASM), [web/events](../src/web/events.ts), [web/files](../src/web/files.ts) (logs abertos e o acesso guardado), [web/wcl](../src/web/wcl.ts), [web/wclPool](../src/web/wclPool.ts) (fila de download) e [web/wclPage](../src/web/wclPage.ts) (uma página de eventos) |
| Núcleo e contrato | [core/lib.rs](../crates/wipe-core/src/lib.rs), [tokenizer.rs](../crates/wipe-core/src/tokenizer.rs), [timestamp.rs](../crates/wipe-core/src/timestamp.rs), [analysis.rs](../crates/wipe-core/src/analysis.rs), [parallel.rs](../crates/wipe-core/src/parallel.rs) (pulls em paralelo), [setup.rs](../crates/wipe-core/src/setup.rs) (talentos, itens e status), [data.rs](../crates/wipe-core/src/data.rs), [wipecall.rs](../crates/wipe-core/src/wipecall.rs) (call de wipe), [bursts.rs](../crates/wipe-core/src/bursts.rs) (janelas de burst), [summary.rs](../crates/wipe-core/src/summary.rs) (resumo para o histórico), [report.rs](../crates/wipe-core/src/report.rs), [types](../src/types.ts) |
| Peças da interface | [Bar](../src/components/ui/Bar.tsx), [CompareBar](../src/components/ui/CompareBar.tsx), [PullProgress](../src/components/ui/PullProgress.tsx) com [pullColors](../src/lib/pullColors.ts), [RowButton](../src/components/ui/RowButton.tsx), [EmptyState](../src/components/ui/EmptyState.tsx), [Names](../src/components/Names.tsx) (`Colored`: ícone e cor dentro de frases), [groupKeys](../src/lib/groupKeys.ts) (setas nas abas e seletores), [styles.test](../src/styles.test.ts) (escala de texto e espaço) |
| Diagnóstico e nota | [verdict](../src/lib/verdict.ts), [score](../src/lib/score.ts), [blame](../src/lib/blame.ts), [wipeCall](../src/lib/wipeCall.ts) |
| Resumos e evolução | [NightSummary](../src/components/NightSummary.tsx), [night](../src/lib/night.ts), [TrendsView](../src/components/TrendsView.tsx), [trends](../src/lib/trends.ts) |
| Resumo do tier | [TierView](../src/components/TierView.tsx), [TierPanels](../src/components/TierPanels.tsx), [tierReview](../src/lib/tierReview.ts), [tierSources](../src/lib/tierSources.ts), [extstats.rs](../src-tauri/src/extstats.rs), [raids](../src/lib/raids.ts), [design](designs/tier-review.md); compartilhar: [TierCard](../src/components/share/TierCard.tsx), [tierVideo](../src/lib/tierVideo.ts), [design](designs/tier-share.md); títulos: [design](designs/tier-titles.md), [tierScope](../src/lib/tierScope.ts) e [TierPicker](../src/components/TierPicker.tsx) (o tier do escopo), [data/raids.json](../data/raids.json) ([design](designs/raid-tiers.md)) |
| Individual e cura | [SoloPullView](../src/components/SoloPullView.tsx), [SoloNight](../src/components/SoloNight.tsx), [solo](../src/lib/solo.ts), [healer](../src/lib/healer.ts) |
| Note de CDs de cura | [HealNotePanel](../src/components/HealNotePanel.tsx), [HealTimeline](../src/components/HealTimeline.tsx), [healTimeline](../src/lib/healTimeline.ts), [useTimeWindow](../src/lib/useTimeWindow.ts), [NoteBox](../src/components/NoteBox.tsx), [healNote](../src/lib/healNote.ts), [healNoteCheck](../src/lib/healNoteCheck.ts), [healCooldowns](../src/lib/healCooldowns.ts), [heal-cooldowns.json](../data/heal-cooldowns.json), [heal-note-calibrate](../scripts/heal-note-calibrate.mjs); regras em [heal-cd-note.md](heal-cd-note.md) |
| Comparação e referências | [PerformanceView](../src/components/perf/PerformanceView.tsx) com [PerfHeader](../src/components/perf/PerfHeader.tsx), [PerfScore](../src/components/perf/PerfScore.tsx), [FixList](../src/components/perf/FixList.tsx), [PerfTabs](../src/components/perf/PerfTabs.tsx), [CauseCards](../src/components/perf/CauseCards.tsx), [Bursts](../src/components/perf/Bursts.tsx), [CooldownTimeline](../src/components/perf/CooldownTimeline.tsx), [CastTimeline](../src/components/perf/CastTimeline.tsx) e [CompareBar](../src/components/ui/CompareBar.tsx); [causes](../src/lib/causes.ts), [bursts](../src/lib/bursts.ts) e [refStore](../src/lib/refStore.ts) (a referência da noite); [bench](../src/lib/bench.ts), [refs](../src/lib/refs.ts) e [RefsGate](../src/components/ui/RefsGate.tsx) (referências baixadas por spec, só quando a tela usa), [wclApi](../src/lib/wclApi.ts), [src/data](../src/data) |
| Simulação | [botSim](../src/lib/botSim.ts), [simProfile](../src/lib/simProfile.ts), [botDecisions](../src/lib/botDecisions.ts), [botView](../src/lib/botView.ts), [simc.rs](../src-tauri/src/simc.rs), [sim-check](../scripts/sim-check.mjs) |
| Replay | [FightReplay](../src/components/FightReplay.tsx), [ReplayView](../src/components/ReplayView.tsx), [replayLayers](../src/components/replayLayers.tsx), [fullReplay](../src/lib/fullReplay.ts), [replayTimers](../src/lib/replayTimers.ts), [replayPrefs](../src/lib/replayPrefs.ts), [timelineMoments](../src/lib/timelineMoments.ts), [mapLabels](../src/lib/mapLabels.ts) (nomes sem sobreposição e marcadores afastados), [arenas](../src/lib/arenas.ts), [core/replay.rs](../crates/wipe-core/src/replay.rs), [fight.rs](../crates/wipe-core/src/fight.rs) (replay completo), [positions.rs](../crates/wipe-core/src/positions.rs), [orbs.rs](../crates/wipe-core/src/orbs.rs), [gaze.rs](../crates/wipe-core/src/gaze.rs) (fantasmas), [pairing.rs](../crates/wipe-core/src/pairing.rs) (debuffs somados encostando), [assign.rs](../crates/wipe-core/src/assign.rs) (atribuição por posição), [markers.rs](../crates/wipe-core/src/markers.rs) (world markers), [arenas.json](../data/arenas.json), [utility.json](../data/utility.json), [replay-check](../scripts/replay-check.mjs), [arena-check](../scripts/arena-check.mjs), [arena-fit](../scripts/arena-fit.mjs), [ghost-calibrate](../scripts/ghost-calibrate.mjs) |
| Configuração de boss | [encounters](../encounters), [rules.rs](../crates/wipe-core/src/rules.rs), [rule_tuning.rs](../src-tauri/src/rule_tuning.rs), [rules](../src/lib/rules.ts), [mechanicView](../src/lib/mechanicView.ts), [mechanicLevels](../src/lib/mechanicLevels.ts), [BossMechanics](../src/components/BossMechanics.tsx), [MechanicLevel](../src/components/MechanicLevel.tsx), [rulesGuide](../src/lib/rulesGuide.ts), [RulesGuide](../src/components/RulesGuide.tsx), [design](designs/mechanic-customization.md) |
| Raide nova (`npm run raid:new`) | [raid-new](../scripts/raid-new.mjs), [raidRegistry](../scripts/lib/raidRegistry.mjs), [data/raids.json](../data/raids.json) |
| Boss novo (`npm run boss:new`) | [boss-new](../scripts/boss-new.mjs), [bossSources](../scripts/lib/bossSources.mjs), [bossDraft](../scripts/lib/bossDraft.mjs), [probe.rs](../crates/wipe-core/src/probe.rs), [shapeFit](../scripts/lib/shapeFit.mjs), [arenaMath](../scripts/lib/arenaMath.mjs), [design](designs/boss-new.md) |
| Rotação e dados de jogo | [rotations](../rotations), [rotation.rs](../crates/wipe-core/src/rotation.rs), [data](../data) (entre eles [consumables.json](../data/consumables.json) e [defensives.json](../data/defensives.json)), [rotation.mjs](../scripts/rotation.mjs), [refresh.mjs](../scripts/refresh.mjs), [burst-check.mjs](../scripts/rotation/burst-check.mjs) (confere a marca `burst: true`) |
| Exportação e ao vivo | [ShareMenu](../src/components/share/ShareMenu.tsx), [sharePosts](../src/lib/sharePosts.tsx), [pageShare](../src/lib/pageShare.tsx) (imagem da própria tela na noite e no boss, [design](designs/page-share.md)), [PagePicker](../src/components/share/PagePicker.tsx) e [ShareSlot](../src/components/share/ShareSlot.tsx) (escolher cartões), [cartões](../src/components/share), [share](../src/lib/share.ts), [svgStyles](../src/lib/svgStyles.ts) (os estilos dos SVGs na imagem e no clipe), [discordLink](../src/lib/discordLink.ts) (o link da guilda nas mensagens), [replayClip](../src/lib/replayClip.tsx), [live](../src/lib/live.ts), [live.rs](../src-tauri/src/live.rs), [discordLive](../src/lib/discordLive.tsx), [discord.rs](../src-tauri/src/discord.rs) |
| Integrações do desktop | [startup.rs](../src-tauri/src/startup.rs) (ligar o ao vivo quando o WoW abrir), [tray.rs](../src-tauri/src/tray.rs) (bandeja), [wcr.rs](../src-tauri/src/wcr.rs) e [wcr_cloud.rs](../src-tauri/src/wcr_cloud.rs) (vídeos do Warcraft Recorder, no PC e na nuvem; no site, [web/wcr](../src/web/wcr.ts)), [talents.rs](../src-tauri/src/talents.rs) (nomes e ícones dos talentos), [ai.rs](../src-tauri/src/ai.rs) (Perguntar à IA), [settings.rs](../src-tauri/src/settings.rs), [store.rs](../src-tauri/src/store.rs) (gravação inteira ou nada, com cópia da versão anterior) |
| Link de visualização | [share.rs](../src-tauri/src/share.rs), [share_gist.rs](../src-tauri/src/share_gist.rs), [viewer](../src/lib/viewer.ts), [backend](../src/lib/backend.ts), [sharedPrefs](../src/lib/sharedPrefs.ts), [viewerStorage](../src/lib/viewerStorage.ts), [viewerPrefs](../src/lib/viewerPrefs.ts), [storage](../src/lib/storage.ts), [ViewerHome](../src/components/viewer/ViewerHome.tsx), [ViewerPanels](../src/components/viewer/ViewerPanels.tsx), [DeathStory](../src/components/viewer/DeathStory.tsx) e [deathStory](../src/lib/deathStory.ts), [ShareForm](../src/components/settings/ShareForm.tsx) |
| Análises da guilda | [functions/api](../functions/api/%5B%5Broute%5D%5D.ts) (a Pages Function que liga D1, R2/KV e `SESSION_SECRET` ao `handle`), [functions/lib/api](../functions/lib/api.ts) e os testes [api.test](../functions/lib/api.test.ts), [raidParts.test](../functions/lib/raidParts.test.ts), [raid](../functions/lib/raid.ts), [turn](../functions/lib/turn.ts) e [turn.test](../functions/lib/turn.test.ts), [testDb](../functions/lib/testDb.ts), [stores](../functions/lib/stores.ts), [schema](../functions/schema.sql), [wrangler.toml](../wrangler.toml), [guild](../src/lib/guild.ts), [guildAutoLink](../src/lib/guildAutoLink.ts), [guildCodec](../src/lib/guildCodec.ts), [guildZstd](../src/lib/guildZstd.ts), [guildView](../src/lib/guildView.ts), [nightParts](../src/lib/nightParts.ts), [samePull](../src/lib/samePull.ts) (quando dois começos são o mesmo pull), [GuildPublish](../src/components/GuildPublish.tsx), [GuildForm](../src/components/settings/GuildForm.tsx), [GuildBulkPublish](../src/components/settings/GuildBulkPublish.tsx), [guildLive](../src/lib/guildLive.ts) (envio sozinho no ao vivo), [raidTurn](../src/lib/raidTurn.ts) (de quem é a vez de enviar), [GuildLiveChip](../src/components/GuildLiveChip.tsx), [guild.rs](../src-tauri/src/guild.rs), [pages-redirect](../scripts/pages-redirect.mjs), [design](designs/guild-share.md), [design do ao vivo](designs/guild-live-publish.md), [design da noite em partes e da vez de enviar](designs/raid-turn.md), [design compacto](designs/guild-compact-storage.md) |
| Idiomas | [i18n](../src/i18n/index.ts), dicionários `*.i18n.*` junto dos componentes/módulos, [core/i18n.rs](../crates/wipe-core/src/i18n.rs) |

Os scripts npm (entre eles `raid-new.mjs`, `build-wasm.mjs`, `release-build.mjs`, `release.mjs`, `wcl-fetch.mjs`, `compare-reports.mjs`, `arena-images.mjs`, `check-doc-links.mjs`, `i18n-yaml.mjs` e os módulos de `scripts/rotation/` usados pelo `rotation.mjs`), os subcomandos do `wipe-cli`, o `simulate-live.mjs` e as conferências por boss (`replay:check`, `sim:check`) estão descritos em [Desenvolvimento](CONTRIBUTING.pt-BR.md#desenvolvimento) e [Processos padrão](CONTRIBUTING.pt-BR.md#processos-padrão), no guia de contribuição; as peças comuns desses scripts ficam em [scripts/lib/checks.mjs](../scripts/lib/checks.mjs).

Uma nova propriedade do relatório exige conferir os contratos Rust/TypeScript, o caminho WASM e o codec binário da guilda ([guildCodec](../src/lib/guildCodec.ts)). Uma nova operação de backend deve considerar o registro de comandos Tauri ([src-tauri/src/lib.rs](../src-tauri/src/lib.rs)) e o despacho web ([web/commands](../src/web/commands.ts)), inclusive uma resposta de indisponibilidade quando depender do PC, e o link de visualização: só entra na lista de leitura de [share.rs](../src-tauri/src/share.rs) se não muda nada nem usa credenciais de quem compartilha; senão o [viewer](../src/lib/viewer.ts) responde como não configurada ou o servidor recusa. O mesmo vale para o modo da guilda: [guildView](../src/lib/guildView.ts) recusa o que grava. Exemplo: `rules_get` e `rules_view_base` estão na lista de leitura; `rules_save_tuning` e `rules_reset_tuning` não, e a guilda os recusa. Uma mudança na interpretação de falhas merece revisão dos consumidores derivados da seção 5.

## 8. Cobertura da inspeção

### Navegação executada

| Área | Evidência obtida |
| --- | --- |
| Entrada/Nova análise | Lista demonstrativa desktop, filtros e ações; entrada real do site sem histórico/conexão |
| Noite e boss Guilda | Relatório de múltiplos bosses, resumos, progresso, métricas sugeridas, causas, placar e painel do robô |
| Pull Guilda | Todas as abas principais e detalhe expandido de morte com recap e replay curto |
| Interrupts | Pull com casts interrompíveis, escala ainda não configurada e tabelas de resultados |
| Regras e marcações | Painel de ajustes e formulário de erro manual abertos, sem salvar alterações |
| Replay completo | Pull 20 de The Coiled Altar em `night-1015.json`, com `fight-1015-20.json` da mesma tentativa |
| Solo | Seleção de DPS e healer, Você, Cura, Cooldowns, Comparação detalhada, noite e boss |
| Evolução Guilda | Histórico de amostra preenchido: progresso, causas, progressão e jogadores |
| Evolução Solo | Estado vazio e tentativa com histórico preenchido; a segunda encontrou a falha abaixo |
| Tier | Na `0.60.0`, na `0.61.0`, na `0.62.0` (cartões e vídeo de compartilhar) e na `0.63.0` (títulos), com `?demoTrends=history&demoGuild=us/azralon/Dynamic` (histórico real copiado e Raider.IO/progstats.io reais): todas as partes, menos as noites que faltam, que pedem os reports do WCL com login |
| Compartilhar | Menu e opções inspecionados, sem publicar/exportar arquivos nesta inspeção |
| Configurações | Cartões desktop/dev e formulários reais web de WCL, Discord e IA abertos |

Não foram concluídos login externo, envio ao Discord, chamadas a provedor real de IA, reprodução de gravação real WCR, instalação/execução do SimC ou atualização do instalador. Os fluxos nativos de bandeja, detecção do WoW e chegada de novos pulls ao vivo foram documentados pelo código; não foram exercitados no app Tauri. A inspeção não constitui teste integral dessas integrações.

### Comportamentos e limites observados

1. **Evolução Solo com histórico de amostra:** ao abrir `?demoTrends=history` no desenvolvimento, aguardar a evolução Guilda e trocar para Solo com um personagem previamente escolhido, apareceu o ErrorBoundary “Algo deu errado na sua evolução” com `Cannot read properties of undefined (reading 'filter')`. O stack aponta para `myMechanicFailures`, em [solo.ts](../src/lib/solo.ts), ao filtrar os eventos de uma mecânica, chamado por `losses → soloPull → soloEvolution`. O restante do app continuou acessível. Na conferência da `0.42.0`, a origem apareceu no código: a versão compacta do histórico, que alimenta a Evolução, tira `events` das mecânicas ([history.rs](../src-tauri/src/history.rs) e [web/history](../src/web/history.ts)), e `myMechanicFailures` lê `m.events` sem proteção. A amostra usa o mesmo formato compacto, então um histórico real em que o personagem falhou numa mecânica pessoal avaliada tinha a mesma falha, no desktop e no site. **Corrigido:** `myMechanicFailures` aceita a mecânica sem `events` e usa o primeiro instante do player (teste em [solo.test.ts](../src/lib/solo.test.ts)).
2. **Replay sem origem:** o relatório WCL de amostra sem `fight`/origem suficiente exibiu a orientação de reabrir o log para obter replay completo. O replay curto da morte funcionou. A amostra específica não determina a capacidade atual do backend WCL, que implementa carregamento por report/fight.
3. **Discord no site:** o formulário compartilhado exibe opções de envio automático. O site tem ao vivo com a pasta de logs, mas ele só atualiza a tela: os checkboxes não enviam nada sozinhos no navegador. O envio manual e a configuração existem.
4. **Indicadores no desenvolvimento:** sem backend, pasta detectada e IA “demo” são por padrão os dados de exemplo de `setup.ts` (com `?demoAiSetup=1`, o exemplo fica sem provedor de IA); não comprovam configuração real do usuário.

Esses pontos são registros da inspeção; o item 1 foi corrigido depois, no [PR #73](https://github.com/keter45/wipe-cause/pull/73) (commit `d3636c6`).

### Conferência contra o código (v0.42.0)

Em **27/10/2026**, as seções 1 a 8 foram conferidas contra o código da versão `0.42.0` por agentes de auditoria isolados (`egm:egm-codebase-details`, um para as seções 1–3 e outro para as 4–8), sem abrir as telas, pela receita de [egm-adoption](designs/egm-adoption.md#auditoria-prompt-literal-de-cada-agente). Foram atualizados o estado de navegação, os primeiros passos, os filtros e a ação Baixar da Nova análise, a lateral, o robô em execute por fase, o que entrou no replay da v0.38.0 à v0.42.0, as opções do Warcraft Logs e do Discord, os cartões que o site esconde, a persistência, os arquivos novos e os parâmetros de desenvolvimento. A segunda passada achou no código a causa da falha da Evolução Solo (item 1 acima), corrigida em seguida. A navegação acima não foi refeita: os itens observados ali continuam sendo da `0.37.0`. O texto foi conferido de novo contra o código da `0.45.0` em **03/11/2026** e da `0.50.0` em **09/11/2026**, da `0.56.0` em **12/11/2026**, da `0.57.0` em **13/11/2026**, da `0.58.0` em **19/11/2026**, da `0.59.0` em **20/11/2026**, da `0.60.0`, da `0.61.0`, da `0.62.0` e da `0.63.0` em **01/12/2026** e da `0.64.0` em **08/12/2026** e da `0.65.0`, da `0.66.0`, da `0.67.0` e da `0.68.0` em **09/12/2026**, e da `0.69.0` em **14/12/2026**, da `0.70.0` em **16/12/2026** e da `0.73.0` em **17/12/2026**, da `0.76.0` em **21/12/2026**, da `0.78.0` em **23/12/2026**, da `0.79.0` em **24/12/2026** e da `0.80.0` em **25/12/2026** (agentes comuns, sem o EGM).

### Como reproduzir a navegação local

```powershell
# Interface de desenvolvimento com JSONs já existentes
npm run dev -- --host 127.0.0.1

# Site com backend web; gera antes o pacote WASM em src/web/pkg
npm run wasm
npm run dev:web -- --host 127.0.0.1
```

Na porta do Vite (1420 no `dev`, 1430 no `dev:web`, fixas), os seguintes parâmetros são suportados pelo código de desenvolvimento. Os marcados com “sem backend” valem só no `npm run dev` fora do Tauri; os outros também no `dev:web`. Todos só têm efeito no servidor de desenvolvimento (não no build), menos as entradas diretas da tabela seguinte, que valem também no site e no app:

| URL relativa | Finalidade |
| --- | --- |
| `/?demoLogs=1` | Lista demonstrativa de noites e fontes |
| `/?report=/samples/n-wcl-sim.json` | Sem backend: relatório de múltiplos bosses usado na inspeção |
| `/?report=/samples/night-1015.json&fight=/samples/fight-1015-20.json` | Sem backend: relatório e replay completo; selecionar o pull 20 correspondente |
| `/?report=<json>&videos=<scan.json>` | Sem backend: relatório com os vídeos de um scan do Warcraft Recorder casados aos pulls |
| `/?demoHistory=1` | Sem backend: noites de exemplo na lateral |
| `/?demoTrends=history` | Sem backend: Evolução a partir de `samples/trends-history/list.json` e arquivos associados |
| `/?demoTrends=1` | Sem backend: Evolução a partir de `samples/trends/n1.json` a `n3.json`, gerados pelo `wipe-cli` |
| `/?demoTrends=history&demoGuild=us/azralon/Dynamic` | Sem backend: o Tier com essa guilda (região/reino/nome), com o Raider.IO e o progstats.io de verdade e sem os reports do WCL |
| `/?demoAiSetup=1` | Sem backend: o setup de exemplo fica sem provedor de IA; com `&demoSettings=1`, abre direto em Configurações |
| `/?demoSettings=1` | Entrada direta em Configurações no desenvolvimento |
| `/?demoLive=1&report=/samples/n-wcl-sim.json` | Sem backend (pelo `report=`): apresentação visual de ao vivo; não simula o acompanhamento real. No `dev:web`, o `demoLive` só mostra o aviso depois de abrir um relatório |
| `/?demoUpdate=1` | Apresentação visual de atualização disponível |
| `/?viewer=1` | Só no `dev`: a interface no modo do link de visualização, lendo de `/api/invoke` da mesma origem |
| `/?v=dev&tunnel=<endereço>&k=<chave>` | Só no servidor de desenvolvimento (pensado para o `dev:web`): o link fixo direto num túnel (ou num servidor de teste), sem ler o Gist |

| URL relativa (também no build) | Finalidade |
| --- | --- |
| `/?report=<código ou link do WCL>&fight=<n>` | Com backend (site e app): analisa o report do Warcraft Logs e abre nesse fight; sem `fight`, no resumo da noite (links do Discord e da página da guilda). Se o `#` do endereço já aponta uma noite do histórico deste navegador, abre ela, sem analisar de novo |
| `/?g=<guilda>#k=<chave>` | As noites da guilda (3.25); a tela pode vir depois da chave (`&view=`, `&night=`, `&boss=`, `&pull=` ou `&tier`), como nas mensagens do Discord |
| `/?v=<id do Gist>` | O link fixo de visualização |
| `/?settings=guild` | Abre as Configurações; com `guild`, direto na seção Guilda (vem do "Entrar com Warcraft Logs" das noites da guilda) |

Os relatórios de `samples/` são dados locais, normalmente fora do Git; um clone novo pode não conter esses arquivos. Nesse caso, os exemplos exigem gerar relatórios com `wipe-cli` ou disponibilizar amostras compatíveis. Para gerar dados, siga o [guia de contribuição](CONTRIBUTING.pt-BR.md); não versione combat logs brutos ou credenciais junto da documentação.
