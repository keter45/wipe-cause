# Primeira visita no site: o essencial em 3 passos

* **Author:** @keter45
* **Status:** Implemented
* **Date:** 2026-12-09. Veio do pedido do desenvolvedor: "um usuario novo precisa de um pouco mais
  de instruções de como configurar e o que é escencial para utilizar nosso app. utilize os
  conceitos de design para reduzir a quantidade de texto e deixar mais fluido a primeira
  experiencia do usuario". Na aprovação: "vamos colocar o login do warcraft logs como escencial
  tambem. aprovado".

Convenção: títulos do template em inglês; o resto, em português.

> **Mudou em 2026-12-21, a pedido do desenvolvedor:** o login do Warcraft Logs virou o passo 1, com
> fundo em destaque, o que ele traz em três itens com ícone e o maior botão da tela; combat log e pasta
> são os passos 2 e 3 (a numeração abaixo é a de antes). Referências: NN/g,
> [Homepage Design](https://www.nngroup.com/articles/homepage-design-principles/) (o que importa mais
> fica maior e com mais contraste, com economia) e Baymard,
> [Button Design](https://baymard.com/blog/button-design) (o botão principal em destaque e separado dos
> outros). Continua um primário só, e dá para usar o site sem entrar.

## Overview

Na primeira visita, a Nova análise do site troca o parágrafo de entrada e o cartão "Abra o combat
log" por um cartão **Comece em 3 passos**, marcado como **Essencial**: (1) ligar o combat log no
jogo, mostrado como o caminho de teclas, (2) trazer a pasta Logs e (3) entrar com o Warcraft Logs,
cada um com um botão só. Discord e IA viram uma linha **Opcional** embaixo. Feita a pasta, a lista
de noites aparece; com os três prontos, o cartão vira uma linha de status. Menos texto, o mesmo
caminho do app.

Mockup para aprovar a direção: <https://first-run-mockup.wipe-cause.pages.dev> (A = primeira visita,
B = depois da pasta).

## The Problem

Telas de hoje (site, 09/12, prints do desenvolvedor):

- A entrada tem três parágrafos antes de qualquer ação: o que o app faz, o `/combatlog` com o
  Advanced Combat Logging no meio da frase, e a nota da versão web (privacidade, ao vivo, o que só o
  app faz). O cartão de baixo repete o caminho da pasta numa frase.
- Não diz o que é essencial e o que é opcional. O botão "0 de 3 integrações ligadas" fica no topo,
  acima da única coisa obrigatória, e parece pendência.
- As Configurações dizem "Essencial pronto" no site mesmo sem pasta e sem log
  (`missingRequired` é sempre falso no site, [setup.ts](../../src/lib/setup.ts)).
- O passo a passo que existe (`FirstSteps`) só abre sozinho no app, e dentro das Configurações.

## Goals

- Na primeira visita, o essencial à vista em 3 passos numerados, com o resto marcado como opcional.
- Texto curto: cada passo é um título e um elemento visual (caminho de teclas, caminho da pasta,
  botão), sem parágrafo.
- Status real em cada passo: a pasta com o número de logs, o Advanced Combat Logging lido do log
  mais novo da pasta e o nome da conta do Warcraft Logs.
- Depois de pronto, o passo a passo sai do caminho: vira uma linha de status em cima da lista.

## Non-Goals

- O app (desktop): já abre nas Configurações com o `FirstSteps` na primeira vez. Igualar o app a
  esta tela fica para depois.
- Tutorial em várias telas, tour ou coach marks: as referências desaconselham (abaixo).
- Mudar a lista de noites, o ao vivo ou as Configurações além do status "Essencial".

## Open Questions

Nenhuma. Quem já tem histórico mas não tem pasta (abriu logs à mão) vê o mesmo cartão; os passos
prontos aparecem recolhidos, com ✓.

## Critical User Journeys

### CUJ 1: primeira visita no Chrome

1. Abre o site. Vê o título, uma linha do que o app faz e o selo "O log não sai do seu PC".
2. Logo abaixo, **Comece em 3 passos** (Essencial): passo 1 com `Esc › Opções › Rede › ☑ Advanced
   Combat Logging` e `/combatlog`; passo 2 com `World of Warcraft › _retail_ › Logs` e o botão
   **Escolher a pasta Logs**; passo 3 com o que o Warcraft Logs traz (noites da guilda, tops da
   spec, parse de cada um) e o botão **Entrar com o Warcraft Logs**. Só o botão do primeiro passo
   pendente é primário.
3. Escolhe a pasta: o passo 2 recolhe com ✓ e "64 logs", as noites aparecem embaixo, e o botão do
   passo 3 vira o primário.
4. Entra com o Warcraft Logs: o cartão vira a linha "✓ Pasta Logs · 64 logs · ✓ Combat log ligado ·
   ✓ Warcraft Logs: Nome".

### CUJ 2: primeira visita no Firefox

Igual, mas o passo 2 mostra o alvo "Solte a pasta Logs em qualquer lugar da página"; ao arrastar
sobre a página, o alvo se acende. Sem nenhuma das APIs (Safari), o passo 2 é **Abrir um log**.

### CUJ 3: log sem o Advanced Combat Logging

A linha de status mostra "⚠ Combat log sem o Advanced" em amarelo, com o caminho de teclas ao lado:
a pessoa corrige antes da raid, e não depois de uma análise pela metade.

## Technical Plan

### Referências consultadas

| Fonte | Recomendação | Decisão que orientou |
| :--- | :--- | :--- |
| [NN/g, empty states](https://www.nngroup.com/articles/empty-state-interface-design/) | O vazio ensina o que aparece ali e dá o caminho direto para a primeira tarefa; nada de "sem registros" enquanto carrega | O cartão fica onde a lista vai aparecer, com um botão; nada aparece até a lista responder |
| [NN/g, onboarding tutorials](https://www.nngroup.com/articles/onboarding-tutorials/) | Tutorial empurrado na entrada é pulado e esquecido; ajuda no contexto, ao lado de cada passo, funciona | Sem tour: os passos ficam na própria tela, cada um com o seu elemento visual |
| [NN/g, progressive disclosure](https://www.nngroup.com/articles/progressive-disclosure/) | Primeiro o pouco que importa; o resto sob demanda; no máximo dois níveis | Essencial à vista; integrações numa linha recolhida "Opcional"; o passo a passo some quando pronto |
| [Baymard, campos obrigatórios e opcionais](https://baymard.com/blog/required-optional-form-fields) | Marcar os dois, obrigatório e opcional; deixar à suposição causa hesitação | Selos **Essencial** e **Opcional**; o Warcraft Logs, essencial por decisão do desenvolvedor, sai da linha Opcional e das Configurações → Integrações no site |
| [Warcraft Logs, Getting Started](https://warcraftlogs.com/help/start) e [Archon, uploader](https://www.archon.gg/wow/articles/help/uploader) | O primeiro passo de qualquer ferramenta de log é o Advanced Combat Logging, em Rede, e o `/combatlog` | Passo 1 com o mesmo caminho, como teclas |

Conferência com a skill `zero-draft` (só hierarquia, estados, acessibilidade e tipografia):

- Um primário só: o botão do primeiro passo pendente; os outros e "Abrir um log" são fantasmas (no
  Safari, sem as APIs de pasta, "Abrir um log" é o primário do passo 2).
- O passo pronto troca o número por ✓ e diz "Pronto" no texto: não depende só da cor.
- O caminho de teclas usa `<kbd>`, com cara de tecla e raio 6px, diferente dos botões em cápsula,
  para não parecer clicável.
- Estados: carregando (nada), pasta pedindo permissão (o botão do passo 2 vira **Continuar com a
  pasta**), arrastando um arquivo ou pasta sobre a página (o alvo de soltar se acende: classe
  `dragging-files` no `<html>`), erro do seletor (na faixa de erro do `LogBrowser`, logo abaixo do
  cartão) e erro do login do Warcraft Logs (embaixo do botão do passo 3).
- Os itens opcionais são botões de verdade (abrem o cartão nas Configurações), com foco visível.
- Contraste medido no mockup em 09/12 (fórmula do WCAG, no navegador): texto `--muted` 5,8:1 no
  fundo do passo (`--panel-2`); verde (`--kill`) e amarelo (`--minor`) acima de 8:1.

### Componente (`src/components/FirstRun.tsx`, novo)

- Props: o `scan` da pasta (do `LogBrowser`), o status do Advanced Combat Logging (`acl`), como a
  pasta entra neste navegador (`way`: `pick`, `drop` ou `none`) e as ações escolher, continuar e
  abrir log. A conta do Warcraft Logs vem do `useSetup` e o login, do `wclLogin`, dentro do
  componente.
- Dois modos: **passos** (falta algum essencial; os prontos recolhidos com ✓) e **linha de status**
  (os três prontos e o Advanced lido como `on` ou `off`).
- Textos em `FirstRun.i18n.tsx`, pt-BR e inglês.

### Status do Advanced Combat Logging

- `logs_acl` no site: lê os primeiros 4 KB do `WoWCombatLog*` mais novo da pasta e procura
  `ADVANCED_LOG_ENABLED,1` na linha `COMBAT_LOG_VERSION` (a mesma regra do
  [lib.rs](../../crates/wipe-core/src/lib.rs)). Resultado: `on`, `off` ou `unknown` (sem log, ou sem a linha
  `COMBAT_LOG_VERSION` nos 4 KB).
- Sem leitura do log inteiro e sem mudar o núcleo.

### Onde muda

- `LogBrowser` (só no site): o `FirstRun` no topo, no lugar do `WebOpenFile`: o cartão de passos
  enquanto falta algo, a linha de status com os três prontos. O cabeçalho "Escolha a noite" só
  aparece com a pasta.
- `Intro` ([App.tsx](../../src/App.tsx)): no site, o parágrafo vira uma linha e a nota encolhe
  para o que só o app faz, com o link do app; o selo "O log não sai do seu PC" fica no `FirstRun`.
  O botão "N de M opcionais" só aparece com a pasta e o Warcraft Logs prontos (antes, Discord e
  IA estão na linha Opcional).
- `missingRequired` no site: falta o essencial enquanto não há pasta ou não há conta do Warcraft
  Logs. `optionalDone` no site conta só Discord e IA.
- Configurações no site: o cartão Warcraft Logs passa para o grupo do essencial, junto da pasta.
  No app nada muda.

## Alternatives Considered

| Alternativa | Por que não |
| :--- | :--- |
| Abrir o site nas Configurações na primeira vez, como o app | Leva a pessoa para longe da tarefa, e as Configurações têm tudo, inclusive o opcional |
| Tour com coach marks | NN/g: tutorial empurrado é pulado e esquecido |
| Assistente em telas (wizard) | São três passos curtos, e o passo 1 acontece no jogo; um cartão basta |

## Non-Functional Requirements

- **Acessibilidade:** `<ol>` para os passos; status em texto além da cor; foco visível; o alvo de
  arrastar tem o botão (Chrome) ou o texto (Firefox) como alternativa.
- **Desempenho:** o status do Advanced lê 4 KB.
- **Bilíngue:** todos os textos em pt-BR e inglês.

## Detailed Implementation Plan

1. `logs_acl` no site (`src/web/folder.ts` e `commands.ts`) e em `api.ts`, com teste.
2. `FirstRun.tsx` e `FirstRun.i18n.tsx`, nos dois modos.
3. `LogBrowser` e `Intro` usando o `FirstRun`; `missingRequired` e `optionalDone` no site; o cartão
   Warcraft Logs no grupo do essencial nas Configurações do site.
4. Docs: APP-MAP (Nova análise do site), USAGE nas duas línguas.

### Verification Plan

- Teste do `logs_acl` (log com e sem `ADVANCED_LOG_ENABLED,1`, pasta sem log).
- No preview, Chrome e Firefox: primeira visita (sem IndexedDB), escolher/arrastar a pasta, entrar
  com o Warcraft Logs, ver a linha de status; log sem o Advanced mostra o aviso.
- Captura de tela dos dois modos para a descrição do PR.
