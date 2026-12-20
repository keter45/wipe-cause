# Desempenho em três níveis: placar, o que corrigir e o detalhe em abas

* **Author:** @keter45
* **Status:** Implemented
* **Date:** 2026-12-19 (pedido do desenvolvedor: "vamos olhar para algumas telas que ficaram para trás,
  dentre elas temos as telas de desempenho dos usuários [...] avaliar uma remodelagem para deixar tudo
  mais fácil e entendível para o usuário. [...] textos devem ser apenas o necessário, usar elementos
  visuais e gráficos"; aprovado em 2026-12-19 com as propostas das Open Questions: "Aprovo as
  propostas"; feature aprovada em 2026-12-19: "Approve, open the PR")

Convenção: títulos do template em inglês; o resto, em português.

Rascunho visual: [mockups/performance.html](mockups/performance.html), com números aproximados do pull 14
da Limamaria (Elemental) contra o top 1 do WCL. Ele serve para escolher o que fica e o que sai. O visual
final segue a regra 5 e os componentes do app (`Stat`, `segmented`, abas em cápsula da página Você).

## Overview

A aba **Desempenho** (`PerformanceView`) vira uma página em três níveis, do mais importante para o
detalhe:

1. **Placar:** quatro números (dano por segundo vivo, tempo parado, cooldowns e rotação), cada um com uma
   barra e a marca da referência. Clicar num número abre a aba do detalhe dele.
2. **Para o próximo pull:** uma lista só, ordenada pelo dano que cada erro custou, com 3 itens à vista.
   Ela junta o que hoje está espalhado em "O que corrigir", "Diferenças principais", "Decisões" e
   "Onde você parou e os tops não".
3. **Detalhe em abas com contador:** Onde perdeu dano, Cooldowns, Abertura, Casts e Guia da spec.
   Só uma aberta por vez.

O cabeçalho fica numa linha: o jogador, "Comparar com [Tops | Na raide | Robô]", uma pílula com a
referência escolhida, um menu "WCL ↗" e o Compartilhar.

A mudança é só na interface (`src/`). Todos os números já existem no pull salvo, no `bench` dos tops e
nas funções de `src/lib/solo.ts` e `src/lib/performance.ts`.

## The Problem

Leitura das telas atuais (modo guilda e Solo, v0.74.0):

- **Não fica claro o que é mais importante.** Um pull rende umas 12 seções em sequência: Rotação, seletor,
  placar, Diferenças principais, Onde a referência abriu vantagem, Decisões, Janelas de burst, Cooldowns,
  Casts, Poções, Dano tomado e Setup. Todas têm o mesmo peso visual e a página passa de 5 telas.
- **O mesmo erro aparece em até quatro lugares**, em formatos diferentes. "Tempo sem castar" está em
  "O que corrigir", de novo em "Onde você parou e os tops não", e no Solo também em "Para o próximo pull".
  Um cooldown a menos aparece em "O que corrigir", em "Diferenças principais" e na linha do tempo de
  cooldowns.
- **O guia da spec ocupa metade da largura.** No `RotationPanel` com `part="all"`, a coluna da direita
  (Pontos principais e 14 linhas de Prioridade) é igual em todo pull, mas pesa tanto quanto os erros do
  pull.
- **Há números sem escala.**
  - A nota "93" no canto não diz de quê nem comparada com o quê.
  - Os cooldowns mostram "25 × 26 /732" e "1º +60s".
  - As barras de "O que corrigir" pintam só o seu valor; o valor dos tops fica no texto.
- **Os controles ocupam mais que o resultado.** São 8 chips de top (nome, DPS, ilvl e duração), uma linha
  com 5 links (WCL e WoWAnalyzer, seu e da referência, e lado a lado), "buscar de novo / trocar client" e
  14 chips nas Janelas de burst (9 cooldowns e 5 usos).
- **O que está certo pesa tanto quanto o erro.** Seis cooldowns em "tops 100%" com barra verde cheia
  ocupam o mesmo espaço que um cooldown parado.
- **Texto onde caberia gráfico.** "Diferenças principais" são frases em linhas da largura inteira, e
  "Onde você parou e os tops não" é uma lista de frases em laranja.

## Goals

1. **Uma página em três níveis** (placar, Para o próximo pull e abas), igual no modo guilda e no Solo.
2. **Uma lista só de erros, sem repetir.** Erros da rotação, diferenças contra a referência e decisões
   (procs e cooldowns) entram na mesma lista, ordenada por `weightSec`. O mesmo erro aparece uma vez.
3. **Todo número com a referência ao lado, em barra:** o seu valor pintado e a marca da referência (o top
   escolhido, a mediana dos tops do boss ou alguém da raide).
4. **O que está certo vira uma linha de ✓.** Cooldowns em dia e checagens sem erro ficam agrupados, sem
   barra.
5. **Controles enxutos:** a referência numa pílula com menu; os links num menu "WCL ↗"; as janelas de
   burst abertas pelo clique num uso, na linha do tempo de cooldowns.
6. **O guia da spec numa aba própria**, com as linhas da prioridade em que o jogador errou marcadas.
7. **Textos curtos e nas duas línguas** (pt-BR e inglês) na mesma mudança. Nomes de habilidade e de boss
   ficam em inglês.

## Non-Goals

- **Mudar o núcleo ou os dados salvos.** Nada em `crates/`, `src-tauri/`, `rotations/` ou `data/*.json`.
- **Mudar como os números são calculados** (nota da rotação, custo de cada erro, detecção de cooldowns).
  Três problemas de dado que apareceram nas telas ficam para correções à parte, com a causa achada antes:
  - Augmentation Evoker contra o top dá −80% de DPS, porque boa parte do dano da spec é creditada aos
    aliados.
  - Usos acima do possível: Fire Breath "22/19" e Upheaval "25/14".
  - "Cabem no tempo" sem sentido ("/732", "/886") e condição crua na Prioridade ("Item Cd 1141 pronto").
- **Os cartões de compartilhar** (`PerfShareCard`, `SoloShareCard`). Eles seguem como estão.
- **A aba Jogadores, a Evolução e o robô da raide** (`RaidBot`). O resultado do robô individual
  (`BotComparison`) só muda de lugar.

## Open Questions

Cada uma com a proposta deste design.

1. **Solo: Você e Desempenho.** Hoje a página Você tem as abas Mecânicas, Rotação, Cooldowns e Guia, e o
   Desempenho repete a comparação.
   *Proposta:* a página Você fica como resumo do pull (placar com Sobrevivência e Erros de mecânica, Para o
   próximo pull e a aba Mecânicas). As abas Rotação, Cooldowns e Guia saem da página Você, e o placar dela
   leva às abas do Desempenho. Nada aparece duas vezes.
2. **Rotação no placar sem número dos tops.** O `bench` tem a taxa de cada checagem e o tempo parado dos
   tops, mas não a nota deles.
   *Proposta:* o cartão Rotação mostra a nota com a faixa (bom, médio, ruim) e a barra sem a marca da
   referência. Calcular a nota dos tops fica para depois, se fizer falta.
3. **Healer.** A referência é só de fora da guilda, com composição parecida (regra 2).
   *Proposta:* a mesma estrutura. O placar troca o dano por HPS efetivo (mediana dos logs de fora), e a
   primeira aba vira **Cura** (`HealerPanel part="healing"`) com o gráfico "Onde perdeu cura".
4. **Modo Robô.**
   *Proposta:* placar e Para o próximo pull continuam, porque vêm do log do próprio jogador. As abas dão
   lugar ao resultado do `BotComparison`, como hoje.
5. **Aba aberta ao entrar.**
   *Proposta:* abre a aba do erro de maior custo (tempo parado → Onde perdeu dano; cooldown → Cooldowns;
   abertura → Abertura). Sem erro, abre Onde perdeu dano.

## Critical User Journeys

### CUJ 1: "o que eu faço diferente no próximo pull?"

O raider abre Desempenho. Vê no placar que ficou 17% do tempo parado contra 2% dos tops e que lhe faltaram
dois cooldowns. Logo abaixo, o primeiro item é "Tempo sem castar, ~25,9 mi de dano", com a dica de uma
linha e os horários. Clica em 1:41 e o replay (ou o vídeo) abre no momento.

### CUJ 2: "onde o top abriu vantagem?"

Na aba Onde perdeu dano, o gráfico mostra as duas linhas, os trechos em que ele ficou parado em vermelho
claro e as habilidades do boss (◆) em que ele parou e os tops não. Clica no trecho 1 e vê só esse trecho:
as duas faixas de casts e "ele usou mais: Lava Burst 3× (você 0)".

### CUJ 3: "usei os cooldowns certo?"

Na aba Cooldowns, Stormkeeper e Ancestral Swiftness ficam em cima, com o tempo "pronto e parado" em
vermelho e "−1 uso" à direita. Os quatro em dia ficam agrupados embaixo, sem barra. Clicar num uso mostra
a sequência dos 20 s seguintes ao lado da do top, no lugar das Janelas de burst.

### CUJ 4: o oficial passa pela raide no modo guilda

Troca o jogador no seletor de cima. A página mantém a aba aberta e a referência (Tops, Na raide ou Robô),
então ele compara os jogadores de uma spec sem rolar a página.

## Technical Plan

### Referências consultadas

| Fonte | O que orientou |
| :--- | :--- |
| WoWAnalyzer: Checklist e Suggestions em Major, Average e Minor, com Minor escondido ([guia no Wowhead](https://cn.tbc.wowhead.com/how-to-use-wowanalyzer)) | Lista curta por custo, com o resto recolhido em "Mais N" |
| Viserio "Compare vs Top": usos dos tops sombreados atrás dos seus na linha de cooldowns ([v5.2.0](https://wowutils.com/viserio-cooldowns/news/v5.2.0-compare-vs-top-and-clearer-wcl-review)) | Linha do tempo de cooldowns com a referência por trás |
| Wipefest: uma nota por mecânica, explicada pela escala ([Archon](https://www.archon.gg/wow/articles/help/how-to-improve-your-raid-with-wipefest)) | Todo número com a referência e a faixa |
| NN/g, dashboards e atributos pré-atentivos ([artigo](https://www.nngroup.com/articles/dashboards-preattentive/)) | Quantidade em comprimento ou posição (barras); cor só com significado |
| NN/g, acordeões e abas ([acordeões](https://www.nngroup.com/articles/accordions-on-desktop/), [abas](https://www.nngroup.com/articles/tabs-used-right/)) | Detalhe em abas, uma por vez; o que é crucial (placar e lista) nunca recolhido |
| NN/g, texto conciso e fácil de varrer ([artigo](https://www.nngroup.com/articles/concise-scannable-and-objective-how-to-write-for-the-web/)) | Dica de uma linha por erro; frases viram rótulos |
| Baymard, ferramentas de comparação ([artigo](https://baymard.com/research-articles/user-friendly-comparison-tools)) | "Só as diferenças" como padrão na tabela de casts |

### Dados (nenhum novo)

| Onde aparece | De onde vem |
| :--- | :--- |
| Dano por segundo vivo e a referência | `outputPerSec(me)` e `outputPerSec(ref)` (`performance.ts`) |
| Tempo parado; trechos parados no gráfico | `rotation.downtimeMs`, `rotation.activeMs` e `rotation.idle` (`types.ts`); tops: `bench.checks` da checagem de tempo parado |
| Cooldowns "4/6 em dia" | `rotation.cooldowns` (`casts`, `possible`, `usage`); tops: `bench.cdUsage` |
| Rotação | `rotation.score` e `scoreTier` |
| Custo de cada erro | `losses(me)` (`solo.ts`): `lost` e `weightSec` |
| Diferenças contra a referência | `perfInsights(me, ref, cds)` (`performance.ts`) e `compareWithLog` (`decisions.ts`) |
| Habilidades do boss em que você parou e os tops não | `bench.windows` (`k`, `t`, `you`, `tops`, `use`) |
| Trechos em que a referência abriu vantagem | `advantageWindows(me, ref)` (`solo.ts`) |
| Linha do tempo de cooldowns e uso a uso | `compareCooldowns` e `detectCooldowns` (`performance.ts`; `gapMs` ≈ recarga) |
| Janela de 20 s depois de um uso | `burstWindows` (`performance.ts`) |
| Abertura | `rotation.opener` e `bench.opener` |

### Cálculo novo (puro e testado)

- **`referenceLosses(me, ref, cds, decisions)` em `src/lib/solo.ts`:** converte em `Loss` o que hoje é frase.
  - Cooldown com menos usos que a referência: `kind: 'cooldown'`, `weightSec = usos a menos × COOLDOWN_USE_SEC`.
  - Casts por minuto bem abaixo numa habilidade do plano: `kind: 'rotation'`, peso por `FINDING_SEC`.
  - Decisão errada (proc ou cooldown fora da hora), de `compareWithLog` ou de `bench.decisions`: peso
    pela importância da decisão.
  - O que o `RotationPanel` hoje mostra como leitura contra os tops do boss: `bench.context` (alvo único,
    AoE e auras mantidas), `bench.mix` (fatia de cada habilidade) e `bench.cooldowns` (cooldown segurado
    ou não usado no pull). Peso por `FINDING_SEC`.
  - A diferença de dano por segundo não entra na lista: ela já é o primeiro cartão do placar.
- **`mergeLosses(own, fromRef)`:** junta as duas listas sem repetir. Um item da referência some quando já
  existe um erro da rotação com o mesmo `spellId` e o mesmo `kind` (o da rotação fica, porque tem custo
  medido). Ordena por `weightSec`.
- **`cooldownReadyIdle(times, gapMs, startMs, endMs)` em `src/lib/performance.ts`:** os trechos em que o
  cooldown estava pronto e não foi usado: do começo (ou da recarga depois de cada uso) até o uso seguinte,
  com uma folga de `CD_LATE_MS`. Com `gapMs` nulo ou menor que `COOLDOWN_MIN_GAP_MS`, não há trechos.
  A coluna "cabem no tempo" sai da tela, e com ela o "/732" sem sentido.
- **`casesToFix(losses)`:** separa os 3 primeiros, o resto ("Mais N") e as checagens sem erro (a linha de ✓).

### Tela

Componentes novos ou refeitos, todos com ícone e nome da habilidade, o jogador na cor da classe e nenhuma
faixa ou borda colorida na lateral (regra 5):

- **`ui/CompareBar.tsx` (novo):** a barra com o seu valor pintado e a marca da referência. Tem tom (bom,
  atenção, ruim) e `aria-label` com os dois números. `Stat` ganha a prop opcional `bar` e passa a usá-la.
- **`perf/PerfHeader.tsx` (novo):**
  - jogador (`PlayerPicker` no modo guilda);
  - `segmented` Comparar com;
  - **`RefPicker`**, uma pílula `#1 Nome 333,7 mil ▾` que abre um popover com a lista. Para os tops, a
    lista dos 8 com DPS, ilvl e duração (e a semelhança da composição, para healer), com "buscar de novo"
    e "trocar client" no rodapé. Na raide, as amostras da noite. Ele substitui os chips e o `<select>`;
  - **`WclMenu`**, um menu que junta os links de `perfLinks` (você, referência, lado a lado e WoWAnalyzer).
    Ele substitui a linha `PerfLinks`;
  - `ShareMenu`.
- **`perf/PerfScore.tsx` (novo):** os quatro `Stat` com `bar` e `onClick` que abre a aba.
- **`perf/FixList.tsx` (novo, substitui `NextPull` do `SoloPullView`):** cada linha tem:
  - número no círculo, com a cor pelo custo;
  - título e dica de uma linha;
  - horários, que abrem o replay ou o vídeo (`useSeek`, o mesmo `At` de hoje);
  - barra do custo, relativa ao maior da lista;
  - `CompareBar` com você e a referência (`f.rate` contra `bench.checks[f.id]`, ou os números do
    `referenceLosses`).

  Ficam 3 à vista; "Mais N" abre o resto, e as checagens sem erro viram a linha de ✓.
- **`perf/PerfTabs.tsx` (novo):** abas em cápsula com contador, as mesmas classes da página Você
  (`solo-tabs` e `tab-count`). Tem `role="tablist"` e anda com ← →.
  1. **Onde perdeu dano** (healer: **Cura** + Onde perdeu cura). O gráfico do `Advantage` ganha:
     - os trechos de `rotation.idle` sombreados;
     - os ◆ de `bench.windows` no topo, com tooltip "parou X s, tops 0 s; eles usam: …";
     - os números dos trechos clicáveis.

     Embaixo, só o `WindowCard` do trecho escolhido (hoje são os 3 abertos). `TakenMore` sai daqui e vai
     para Casts.
  2. **Cooldowns:** `CooldownTimeline`, que refaz `CooldownCompare`.
     - Uma linha por cooldown: seus usos em ponto, os da referência em faixa por trás e
       `cooldownReadyIdle` em vermelho.
     - À direita, "3 │ 4 · −1 uso".
     - As linhas em dia ficam agrupadas embaixo, sob "✓ N em dia".
     - Clicar num uso abre o `BurstCompare` desse uso embaixo. A seção Janelas de burst (`Bursts`) e os
       chips dela saem.
     - Sem a referência carregada, usa `rotation.cooldowns` e `bench.cdUsage` (o que o `RotationPanel` faz
       hoje).
  3. **Abertura:** a parte `opener` do `RotationPanel`. A habilidade que faltou ganha um selo "falta"
     embaixo do ícone (não um contorno).
  4. **Casts:** a tabela de `Rotation` (`sections.tsx`) com `CompareBar` duplo (você │ referência) em
     "Por minuto". Começa em "Só as diferenças" (diferença ≥ 20%, ou habilidade marcada abaixo, acima ou
     só você), com o botão "Todas". Embaixo, recolhidos: `Potions`, `TakenMore` e `SetupView`.
  5. **Guia da spec:** `RotationPanel part="guide"` com as linhas da prioridade cujo `spellId` está num
     erro marcadas ("você errou aqui", com o fundo mudado, sem faixa).
- **`PerformanceView`:** monta Header, Score, FixList e Tabs. A coluna do guia e o `RotationPanel
  part="all"` saem desta tela, assim como as seções "Diferenças principais", "Decisões", "Janelas de burst"
  e a linha `PerfLinks`. A troca de jogador guarda a aba e o modo da referência.
- **`SoloPullView`:** usa `FixList` no lugar de `NextPull`. As abas Rotação, Cooldowns e Guia saem
  (Open Question 1), e Rotação e Cooldowns no placar dela levam ao Desempenho com a aba certa (`PullTab`
  `perf` com a aba inicial).

Textos novos em `src/components/perf/perf.i18n.ts`; os que saem são apagados de `perf.i18n.ts`,
`RotationPanel.i18n.ts` e `SoloPullView.i18n.ts`.

## Alternatives Considered

- **Recolher as seções de hoje em acordeões, sem mudar a ordem.** É menos trabalho, mas o mesmo erro
  continua em quatro lugares e a página continua sem dizer o que é mais importante. O NN/g avisa contra
  esconder o que é crucial em painéis recolhidos.
- **Painel em duas colunas (diagnóstico à esquerda, comparação à direita).** É o que a Rotação faz hoje
  com o guia, e foi o que deixou a coluna da direita pesando tanto quanto os erros.
- **Juntar Você e Desempenho numa aba só no Solo.** Isso tiraria uma aba, mas a página Você é a entrada do
  Solo e precisa caber numa tela. O detalhe da comparação ficaria abaixo dela de novo.
- **Sub-páginas com rota própria (Rotação, Cooldowns, Comparação).** Dão mais espaço, mas perdem o placar
  e a lista de erros de vista ao trocar. As abas mantêm os dois em cima.

## Non-Functional Requirements

- Sem mudança no núcleo nem nos dados salvos. Análises antigas sem `casts`, `idle` ou `bench` mostram o que
  têm: o gráfico sem sombra, cooldowns sem a referência e a mensagem de hoje sem casts.
- Trocar de jogador ou de aba não baixa nada de novo. Só trocar de top busca o fight do top, como hoje.
- Acessível:
  - abas com `role="tab"`, `aria-selected` e teclado;
  - cada barra com `aria-label` com os dois números;
  - cor nunca sozinha: tom com número e texto ("−1 uso", "17%");
  - contraste AA;
  - texto lido nunca abaixo de 12 px.
- Os textos nas duas línguas na mesma mudança.
- Desktop e web iguais: nada desta tela depende do Tauri, fora o robô, como hoje.

## Detailed Implementation Plan

1. `referenceLosses`, `mergeLosses` e `casesToFix` em `src/lib/solo.ts`; `cooldownReadyIdle` em
   `src/lib/performance.ts`. Testes em `solo.test.ts` e `performance.test.ts`.
2. `ui/CompareBar.tsx` e a prop `bar` em `ui/Stat.tsx`, com os estilos em `src/styles.css`.
3. `perf/PerfHeader.tsx` (com `RefPicker` e `WclMenu`) e `perf/PerfScore.tsx`.
4. `perf/FixList.tsx`, usado no `PerformanceView` e no `SoloPullView`.
5. `perf/PerfTabs.tsx` com as cinco abas: `Advantage` com um trecho por vez, e a sombra e o ◆ no
   `OutputChart` (`SoloCharts.tsx`); `perf/CooldownTimeline.tsx` novo na aba Cooldowns, com o burst
   no clique (o `CooldownCompare` antigo fica só no `BotComparison` e nos cartões de compartilhar);
   `Casts` com "Só as diferenças". Pedido na revisão: os casts do trecho e da janela do burst
   ganharam `perf/CastTimeline.tsx` (régua de segundos, parado hachurado, morte, contagem de casts e
   destaque de uma habilidade nas duas linhas).
6. `PerformanceView` e `SoloPullView` montados de novo; tirar o que saiu (seções, textos e CSS sem uso).
7. Docs: seções 3.12 e 3.16 do [APP-MAP](../APP-MAP.pt-BR.md) e a parte de Desempenho no guia de uso
   ([USAGE.pt-BR.md](../USAGE.pt-BR.md) e [USAGE.md](../USAGE.md)).

### Verification Plan

- `npx vitest run src/lib/solo.test.ts src/lib/performance.test.ts`. Os testes cobrem:
  - `mergeLosses` não repete o cooldown que aparece na rotação e na referência;
  - a ordem segue `weightSec`;
  - `cooldownReadyIdle` com `gapMs` nulo, curto e normal;
  - `casesToFix` com 0, 3 e 7 erros.
- `npx vitest run src/components/perf`: `FixList.test.tsx` testa o `FixList` (3 itens à vista, "Mais N",
  linha de ✓) e o `CompareBar` (`aria-label` com os dois números).
- `npx tsc --noEmit` e o build web.
- No navegador (preview do dev server), com uma noite real dos samples:
  - modo guilda com DPS, healer e tank;
  - Solo;
  - os três modos de referência;
  - análise antiga sem `rotation.idle` (campo opcional de `RotationResult`);
  - clique em horário, trecho do gráfico e uso de cooldown;
  - teclado nas abas;
  - capturas para o PR.
- Desktop pela janela do app via CDP, como na conferência antes da release.
- Antes de aprovar a feature: a auditoria do design contra o código, com o prompt da variante de design
  de [egm-adoption.md](egm-adoption.md), num subagente comum só de leitura.
