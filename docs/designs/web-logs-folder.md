# Pasta de logs no site (escolher uma vez, o site acompanha)

* **Author:** @keter45
* **Status:** Implemented
* **Date:** 2026-12-10. Veio do pedido do desenvolvedor: "faltou no site [...] a gente conseguir
  ficar escutando a pasta de logs do usuário. Assim a gente conseguiria [...] simular o
  aplicativo [...] do que deixar o usuário colocando de log em log".

Convenção: títulos do template em inglês; o resto, em português.

## Overview

No site, a pessoa escolhe a pasta `Logs` do WoW uma vez. O site lista os logs dela como o app lista
(Nova análise com cada noite numa linha), analisa com um clique e, com a pasta aberta durante a
raid, reanalisa sozinho quando um pull termina, como o modo ao vivo do app. Funciona no Chrome e no
Edge (File System Access API). No Firefox a pasta entra arrastando-a para a página, a cada visita,
com a lista e o ao vivo iguais (seção [Firefox](#firefox-a-pasta-arrastada)). No Safari continua o
abrir de hoje.

## The Problem

- No site, cada noite é um arquivo escolhido à mão ([files.ts](../../src/web/files.ts),
  `chooseFile`). Quem tem 20 logs abre 20 vezes, e o site não sabe que um log novo apareceu.
- O modo ao vivo é só do app (`live_start: appOnly` em [commands.ts](../../src/web/commands.ts)):
  quem não instala não vê o motivo do wipe entre um pull e outro.
- A lista da Nova análise no site vem vazia (`logs_list` devolve `files: []`), então a tela que
  organiza as noites por dia e por boss, a melhor do app, não aparece no site.

## Goals

1. Escolher a pasta uma vez e, nas visitas seguintes, ver a lista dos logs sem escolher de novo
   (com a permissão "Permitir em todas as visitas" do Chrome 122+, ou um clique quando o
   navegador pedir).
2. A Nova análise do site com a mesma lista do app: cada log com data, tamanho, bosses e pulls.
3. Ao vivo no site: com a página aberta, o pull que termina é analisado em segundos, com o mesmo
   resultado da análise normal.
4. Nada do log sai do PC: tudo roda no navegador, como hoje.

## Non-Goals

- Firefox guardar a pasta entre visitas: não há como guardar uma pasta arrastada; a cada visita a
  pessoa arrasta de novo.
- Safari: sem teste nesta feature; continua com abrir/arrastar um log.
- Rodar com a página fechada ou em segundo plano por horas: o navegador suspende abas paradas. O ao
  vivo do site vale com a aba aberta.
- Avisos fora da página (bandeja, Discord automático a cada pull, vídeos do Recorder): ficam no app.
- Publicar para a guilda sozinho a cada pull (fica para depois de `guild-share.md` (PR #147)
  estar em uso).

## Open Questions

1. **Ao vivo ligado sozinho?** Proposta: não; um botão **Acompanhar a raid** na Nova análise, porque
   a aba precisa ficar aberta e a pessoa deve saber disso.
2. **Intervalo de leitura:** proposta 3 s, como o app (`live.rs`). Com o `FileSystemObserver`
   (Chrome 133+, ainda marcado como experimental), a leitura passa a ser só quando o arquivo muda.

## Critical User Journeys

### CUJ 1: primeira vez

1. Na Nova análise do site (Chrome), o cartão "Abra o combat log" ganha **Escolher a pasta Logs**,
   com a explicação curta de que o site só lê a pasta e nada sai do PC.
2. O seletor de pasta do navegador abre; a pessoa escolhe `World of Warcraft\_retail_\Logs`.
3. O navegador pergunta a permissão de leitura; a lista dos logs aparece, como no app.

### CUJ 2: voltar outro dia

1. A pessoa abre o site. Se escolheu "Permitir em todas as visitas", a lista aparece direto.
2. Senão, a Nova análise mostra **Continuar com a pasta Logs** (um clique, que o navegador exige
   para pedir a permissão de novo).

### CUJ 3: noite de raid

1. Com a lista aberta, clica em **Acompanhar a raid**. O topo mostra o estado do ao vivo, como no
   app ("Esperando o próximo pull", "Analisando o pull 7").
2. Cada pull que termina é analisado e a tela vai para ele, como no app.

## Technical Plan

### Referências consultadas

| Fonte | O que diz | Decisão que orientou |
| :--- | :--- | :--- |
| Chrome Developers, [Persistent permissions for the File System Access API](https://developer.chrome.com/blog/persistent-permissions-for-the-file-system-access-api) | Desde o Chrome 122, a permissão de um arquivo ou pasta pode valer em todas as visitas, sem mudança na API | Guardar o `FileSystemDirectoryHandle` no IndexedDB e só pedir de novo quando o navegador exigir (CUJ 2) |
| Chrome Developers, [File System Observer](https://developer.chrome.com/blog/file-system-observer) e [MDN](https://developer.mozilla.org/docs/Web/API/FileSystemObserver) | Observar uma pasta e receber "modified", "moved" e "disappeared"; ainda experimental | Leitura a cada 3 s como base; o observer, quando existir, só troca o "quando ler" |
| NN/g, [10 heurísticas](https://www.nngroup.com/articles/ten-usability-heuristics/) (visibilidade do estado do sistema) | O sistema deve dizer o que está acontecendo, em tempo razoável | Estado do ao vivo sempre no topo, com o mesmo texto do app |
| NN/g, [Permission requests](https://www.nngroup.com/articles/permission-requests/) | Pedir a permissão no momento em que ela faz sentido, explicando o ganho antes do pedido do sistema | O seletor só abre no clique em **Escolher a pasta Logs**, com uma linha que explica o que o site lê |
| Warcraft Logs Uploader e o ao vivo do próprio app ([live.rs](../../src-tauri/src/live.rs)) | Escolhe a pasta uma vez e acompanha o arquivo mais novo; reanalisa o log inteiro no fim do pull | O mesmo fluxo: o log mais novo, e a análise completa no `ENCOUNTER_END` para o resultado ser igual ao da análise normal |

### Base: o acesso guardado a arquivos

A sessão que guarda o acesso a um log aberto (handles no IndexedDB em `src/web/files.ts`,
`log-handle:<nome>`) é a base desta feature: a implementação começou depois dela entrar no `main`,
para não mexer nos mesmos arquivos ao mesmo tempo.

### Pasta (`src/web/folder.ts`, novo)

- `chooseFolder()`: `showDirectoryPicker({ id: 'wow-logs', mode: 'read' })`, guarda o handle no
  IndexedDB (`log-folder`). Nome da pasta diferente de `Logs` gera um aviso, sem bloquear.
- `access()` (interna): `queryPermission`; `prompt` volta no `LogsScan` como `access: 'prompt'` e
  vira o botão do CUJ 2, que chama `allowFolder()` (`requestPermission`).
- `logs_list` no site passa a listar os combat logs com o filtro do app (`WoWCombatLog*`,
  `Archive-WoWCombatLog*` e `Split-*`), da pasta e das subpastas diretas (como
  `warcraftlogsarchive`), com `size` e `lastModified`, no mesmo formato `LogsScan` do app. O
  "caminho" de cada log é só o nome do arquivo, como num log aberto à mão (os dois jeitos caem na
  mesma entrada do histórico), e `reopenFile` o relê da pasta pelo nome. O ao vivo segue só o
  `WoWCombatLog*` mais novo da raiz.
- `logs_peek` (os bosses de cada log): um `peekFile` novo no WASM com o mesmo `peek.rs` do app, lido
  em pedaços no worker como o `analyzeFile`.

### Ao vivo (`src/web/live.ts`, novo)

- O mesmo contrato do app (`live_start`, `live_stop`, `live_status` e o evento de pull analisado),
  para a interface não mudar ([live.ts](../../src/lib/live.ts)).
- A cada 3 s: o log mais novo da pasta; se cresceu, lê só o trecho novo e procura `ENCOUNTER_END`.
  Achou: espera 2 s (o WoW grava em blocos) e roda a análise completa do arquivo, como o `live.rs`.
- Aba escondida: o navegador espaça os timers; ao voltar, a leitura alcança o que faltou.

### Firefox: a pasta arrastada

Pedido do desenvolvedor depois de testar no Chrome: "quero que funcione no firefox também". O
Firefox não tem `showDirectoryPicker` ([bug 1909237](https://bugzilla.mozilla.org/show_bug.cgi?id=1909237)),
mas tem a API de entradas (`webkitGetAsEntry`). Teste no Firefox em 09/12 com um log que crescia
uma linha a cada 5 s:

| Jeito | O que o Firefox entrega depois que o arquivo cresce |
| :--- | :--- |
| Pasta arrastada, lida de novo (`createReader` + `entry.file()`) | Tamanho e conteúdo atuais; vê arquivos novos |
| Arquivo arrastado sozinho | Tamanho congelado no momento do arrasto |
| `<input webkitdirectory>` (Procurar) | Tamanho congelado; não vê arquivos novos |

- No Firefox, Nova análise e o cartão das Configurações trocam o botão de escolher pelo alvo "Solte
  a pasta Logs em qualquer lugar da página". Soltar uma pasta em qualquer lugar do site a usa; soltar um log
  continua abrindo o log.
- Sem botão de escolher no Firefox: o `<input webkitdirectory>` foi feito e tirado. Ele dá a lista,
  mas não o ao vivo, e dois jeitos com resultados diferentes confundem. Decisão do desenvolvedor:
  "vamos deixar apenas o arrastar mesmo".
- `folder.ts` ganha uma segunda origem: a pasta arrastada, só na memória da aba, adaptada à mesma
  interface do handle (`values()`, `getFile()`), relendo as entradas a cada chamada. Lista, peek,
  reabrir e ao vivo não mudam.
- Ao recarregar a página a pasta some; a tela volta a pedir o arrasto. Os bosses de cada log ficam
  guardados (`log-peek:`), então a lista volta rápida.

### Interface

- Nova análise do site: a lista do app (`LogBrowser`) com os logs da pasta. Sem pasta, o cartão
  convida a escolher (Chrome/Edge) ou soltar (Firefox) a pasta, com o botão **Abrir combat log**
  como alternativa; sem nenhuma das duas APIs, fica o cartão de abrir o log de hoje.
- O botão **Acompanhar a raid** e o estado no topo reaproveitam os do app.
- Textos novos em pt-BR e inglês.

## Alternatives Considered

| Alternativa | Por que não |
| :--- | :--- |
| `<input webkitdirectory>` (funciona em todos os navegadores) | Dá uma cópia dos arquivos no momento da escolha: não vê log novo nem o log crescendo, e não fica guardado entre visitas. No Firefox a pasta arrastada vê os dois. |
| Só o `FileSystemObserver` | Ainda experimental; a leitura a cada 3 s funciona em qualquer Chrome/Edge com a API de pastas. |
| Mandar o log para um servidor analisar | Contraria o "o log não sai do seu PC" do site e custaria banda e servidor. |

## Non-Functional Requirements

- **Privacidade:** só leitura, na pasta escolhida; nada é enviado.
- **Desempenho:** a leitura de 3 s lê só o trecho novo (alguns KB); a análise completa no fim do pull
  segue o tempo da análise do site hoje.
- **Compatibilidade:** Chrome e Edge pela API de pastas; Firefox pela pasta arrastada; Safari como
  hoje.
- **Bilíngue:** todos os textos novos em pt-BR e inglês.

## Detailed Implementation Plan

1. Esperar o acesso guardado a arquivos entrar no `main` (feito).
2. `peekFile` no `crates/wipe-wasm` e no worker.
3. `src/web/folder.ts` e `logs_list`/`logs_peek`/`reopenFile` pela pasta.
4. `src/web/live.ts` com o contrato do ao vivo do app.
5. Nova análise do site com a lista e os botões; textos nas duas línguas.
6. Docs: APP-MAP (Nova análise e ao vivo no site), README e USAGE nas duas línguas.

### Verification Plan

- Testes do `folder.ts` e do `live.ts` com um handle falso (arquivo que cresce em pedaços, com um
  `ENCOUNTER_END` no meio).
- No Chrome: escolher a pasta Logs real, recarregar e ver a lista sem escolher de novo; com o
  `scripts/simulate-live.mjs` escrevendo pulls num log novo, ver cada pull analisado no site.
- Firefox: arrastar a pasta Logs real, ver a lista e, com o `simulate-live.mjs`, cada pull analisado;
  soltar um log sozinho continua abrindo o log.

## Na implementação

- O ao vivo começa com a análise inicial do log em segundo plano: o primeiro status é `analyzing`,
  depois `watching`.
- No site o ao vivo só atualiza a tela: `onLiveReport` do `App` não chama o Discord, o resumo da noite
  nem a publicação para a guilda fora do app.
- As Configurações do site também têm o cartão Pasta de logs do WoW (o desenvolvedor procurou a
  escolha ali): o mesmo seletor da Nova análise no Chrome/Edge e o alvo do arrasto no Firefox.
- No Brave a API de pastas vem desligada (`brave://flags`): ele cai no arrasto, como o Firefox.
- O código do site entra no app só por `import()` atrás de `VITE_TARGET === 'web'`: o build do app
  não leva o WASM.
