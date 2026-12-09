# Compartilhar o resumo como a página: cartões marcados e "81× · 14/14"

* **Author:** @keter45
* **Status:** Implemented
* **Date:** 2026-12-09 (pedido do desenvolvedor depois da v0.63.0: os hits de "Quem errou" contam só
  os pulls em que a pessoa tomou, "isso causa confusão"; "todos os tipos de compartilhamento de imagem
  deveriam ser ou uma parte do resumo da noite, contando com as características que o usuário clicou lá
  para aparecer, ou a página completa"; "deixar o usuário decidir qual dos cards ele quer marcar como
  compartilhar". Escolhas de 09/12: formato "81× · 14/14", cartões da página, design antes do código; aprovado em 2026-12-09 com as três propostas das Open Questions: "Aprovo")

Convenção: títulos do template em inglês; o resto, em português.

## Overview

Duas mudanças no resumo da noite e no resumo do boss:

1. **Hits de cada pessoa com a base:** "Darq 81× em 14 pulls" vira **Darq 81× · 14/14**: 81 hits, em
   14 dos 14 pulls que ele jogou deste boss. O cabeçalho do cartão continua com o total da noite.
2. **Compartilhar = a própria página.** A imagem, o HTML, o PDF e o Discord deixam de usar os cartões
   desenhados à parte (`NightShareCard`, `BossShareCard`, `MetricsShareCard`) e passam a usar os
   painéis da tela, como o usuário os deixou (métricas que escolheu, listas que abriu). O usuário marca
   quais cartões entram; o menu oferece **Marcados** ou **Página inteira**.

## The Problem

- **Contagem sem base.** "81× em 14 pulls" e "36× em 9 pulls" não dizem de quantos. Quem lê acha que 9
  é bom, mas a pessoa pode ter jogado só 9 (entrou no meio) ou 14 (tomou em 9 deles). O "de N" só
  aparece no cabeçalho do cartão, longe da linha.
- **O que sai não é o que se vê.** O usuário arruma a tela (escolhe as métricas do grupo, abre a lista
  inteira de "Quem errou") e o compartilhar manda outra coisa: um cartão próprio com outra ordem, outras
  seções e "+N" no lugar da lista. Mandar só o cartão do Axegrinder não dá: ou vai o resumo inteiro, ou
  todas as métricas numa mensagem.
- **Duas versões de tudo.** Cada seção existe na tela e no cartão de compartilhar; mudou uma, a outra
  fica para trás (o "em N pulls" está escrito em três lugares).

## Goals

1. Cada linha de "Quem errou" diz, sozinha, quantos hits e em quantos dos pulls que a pessoa jogou.
2. A imagem é um pedaço da tela ou a tela inteira, com o que o usuário abriu e escolheu.
3. O usuário escolhe os cartões que entram, inclusive um só (o cartão de uma métrica).
4. A escolha fica salva por tela e vale também para o Discord automático do ao vivo.
5. Uma fonte só: a tela é o cartão; os cartões de compartilhar da noite e do boss saem do código.

## Non-Goals

- Pull, Solo, Desempenho, Evolução e Tier continuam com os cartões de hoje (o Tier já tem a página
  inteira, v0.62.1). Ver Open Question 1.
- Mudar o visual dos painéis na tela, fora o "81× · 14/14" e o modo de escolher.
- Mudar a mensagem de texto do Discord (`bossPayload`).

## Open Questions

1. **As outras telas.** Proposta: esta mudança só na noite e no boss; Pull, Evolução, Desempenho e Solo
   vão depois pelo mesmo mecanismo, se der certo aqui.
2. **Fim da noite no ao vivo sem kill.** Hoje o fim da noite manda o resumo da noite e as Métricas do
   grupo de todos os bosses. Com a página, as métricas ficam no resumo do boss, que só vai ao Discord no
   kill. Proposta: no fim da noite vão os cartões marcados da noite e, de cada boss sem kill na noite, os
   cartões marcados do boss.
3. **Padrão de marcados.** Proposta na tabela do Technical Plan: o que o cartão de hoje já mostra
   (números, progresso, causas, métricas, placar) marcado; o resto (vilões, heróis, robô, note de CDs,
   linha do tempo) desmarcado.

## Critical User Journeys

### CUJ 1: ler o cartão de uma métrica

No resumo do Axegrinder, o líder vê "Limamaria 36× · 9/12". Passa o mouse: "36 hits em 9 dos 12 pulls
que jogou". Entende que ela entrou no pull 3 e tomou em quase todos.

### CUJ 2: mandar só o cartão do Axegrinder

Ele clica em **Compartilhar → Escolher cartões**. Cada cartão da página ganha uma caixinha no
cabeçalho e uma barra fixa embaixo aparece: "9 de 14 cartões · Todos · Copiar imagem · PNG ·
Discord · Concluir". Ele desmarca **Todos** (que desmarca tudo), marca o Axegrinder e **Copiar imagem**: sai o cartão como
está na tela, com a lista aberta se ele abriu. A escolha fica salva para este tipo de tela.

### CUJ 3: a página inteira

**Compartilhar → Página inteira → PNG**: todos os cartões, abertos ou não, um embaixo do outro, com o
cabeçalho da página (boss, data, Kill ou melhor %). Imagem alta é cortada em partes de até ~1600 px,
uma por mensagem no Discord.

### CUJ 4: Discord automático

No kill, o ao vivo manda os cartões marcados do resumo do boss, sem ninguém abrir a tela. Quem nunca
escolheu recebe o padrão (Open Question 3).

## Technical Plan

### Hits com a base (`src/lib/bossMetrics.ts`, `src/components/BossMetrics.tsx`)

- `MetricPlayer` ganha `played`: em quantos dos pulls de `perPull` a pessoa estava (`pull.players`).
  Calculado em `metricNight`, `noDefensiveNight`, `yardsNight` e `damageWindowNight`; nada no núcleo.
- `PeopleList`: o número forte continua (`81×`; stack: os pulls acima do limite; jardas e dano como
  hoje); o texto ao lado vira `pulls/played` (`14/14`), tabular, com o tooltip
  `hitsIn(count, pulls, played)`: "81 hits em 14 dos 14 pulls que jogou" / "81 hits in 14 of the 14
  pulls they played". Stack: "acima do limite em 9 dos 12 pulls que jogou · até 8 stacks".
- Evolução (`TrendsPanels`): igual com noites (`3/4` noites), mesmo componente.

### Cartões da página (`src/components/SummaryPanels.tsx` e `src/lib/pageShare.tsx`, novos)

Os painéis do resumo saem de `NightSummary.tsx` para `SummaryPanels.tsx`, que também monta a lista de
cartões de cada tela, usada pela tela, pelo menu e pelo ao vivo. `NightSummary.tsx` fica só com as duas
telas, que desenham os cartões pela lista. (Separados assim para não haver ciclo de imports entre a tela,
o menu e `sharePosts`.)

```ts
// lib/pageShare.tsx
interface PageSection {
  id: string;            // 'boss.progress', 'metric:<encounter>.<chave>' (metricSectionId)...
  title: string;         // nome na caixinha de escolher
  byDefault: boolean;
  group?: 'metrics';     // métricas seguidas vão juntas numa grade
  render: () => ReactNode;  // o mesmo componente da tela
}
// components/SummaryPanels.tsx
nightSections(pulls, handlers?): PageSection[]
bossSections(pulls, handlers?): PageSection[]   // uma seção por métrica do grupo
```

`lib/pageShare.tsx` guarda a escolha (`loadPicks`, `savePicks`, `isPicked`, `setPicked`,
`pickedSections`), monta a imagem (`PageCard`, `pageBlocks`) e os posts (`pagePosts`).

| Tela | Cartões (padrão marcado em **negrito**) |
| :--- | :--- |
| Noite | **Tempo da noite**, **Bosses**, Linha do tempo, **Gravidade das mortes** |
| Boss | **Números**, **Maior causa**, **Progresso**, **cada métrica do grupo**, Tempos das fases, Origens de stack, **Causas**, Linha do tempo, Vilões, Heróis, Robô, **Placar**, Note de CDs |

- **Modo parado:** `StillContext` (novo, em `src/components/ui/Still.tsx`) ligado na renderização do
  compartilhar. O `CollapsiblePanel` parado mostra o conteúdo sem o botão; botões, dicas (`Hint`) e
  controles de edição somem por CSS (`.share-still .btn, .share-still .hint { display: none }`) e, onde
  o CSS não basta (gráficos com `onClick`, o `MetricPeople`), o componente lê o contexto.
- **O que o usuário abriu:** o "+N" do `MetricPeople` e os outros abre/fecha dentro dos painéis passam a
  guardar o estado em `localStorage` (`useCollapsed`, chave por boss e métrica), para a renderização
  parada abrir igual. Painel recolhido na tela vai aberto na imagem (recolher é para a tela; escolher é a
  caixinha).
- **Moldura:** os cartões marcados vão dentro do `Card` de `share/common.tsx` (marca, título da página,
  data, Kill ou melhor %), com largura fixa de 1100 px; um cartão sozinho de métrica usa a largura de
  uma coluna da grade (~380 px).
- **Partes:** o post leva `split`: mede cada bloco (`measureParts` em `lib/share.ts`) e `groupParts` junta
  blocos em ordem até ~1600 px de altura por imagem; bloco maior que isso vai sozinho. Só o Discord corta;
  copiar, PNG, HTML e PDF levam a imagem inteira.
- **Cores em linha:** o gerador de imagem não aplica `fill` de SVG vindo de classe, então a linha do tempo
  ganha a cor em linha (o pull de kill, que ficava sem cor, passa a sair verde também na tela); na
  imagem, tabela com rolagem (`.table-scroll`) aparece inteira.

### Escolher (`src/components/share/ShareSlot.tsx` e `src/components/share/PagePicker.tsx`, novos)

- Escolha salva em `wipe-cause:share-pick:<tela>` (`{ off, on }`: só o que difere do padrão, para que
  cartão novo, como uma métrica adicionada depois, entre pelo `byDefault`).
- `ShareSlot.tsx`: o estado da tela (`usePagePick`, `PickContext`) e a caixinha de cada cartão
  (`ShareSlot`, `display: contents` fora do modo); o painel de métricas põe um `ShareSlot` em cada cartão.
  Cartão que não desenha nada (painel sem dados) não conta. `PagePicker.tsx`: a barra.
- **Escolher cartões** liga o modo na tela: caixinha no cabeçalho de cada cartão (`role=checkbox`,
  rótulo "Compartilhar <nome>"); cartão marcado muda só o fundo (regra 5); barra fixa embaixo com a
  contagem, a caixinha **Todos** de três estados (marca tudo; com tudo marcado, desmarca tudo; parcial
  quando só alguns) e as ações. `Esc` ou **Concluir** sai.
- O `ShareMenu` da noite e do boss troca o seletor Resumo/Completo por **Marcados (N)** / **Página
  inteira** e ganha o item **Escolher cartões**. As outras telas ficam com Resumo/Completo.

### Posts e ao vivo (`src/lib/sharePosts.tsx`, `src/lib/discordLive.tsx`)

- `nightPosts(all, detail, { withBosses })` e `bossPosts(key, pulls, detail)` seguem com o `detail` do menu:
  `'summary'` = Marcados, `'full'` = Página inteira. Cada tela devolve um `SharePost` com `split`, e
  `sendPosts` troca o post pelas partes de imagem antes de mandar.
- O ao vivo usa `'summary'` com a escolha salva; fim da noite pela Open Question 2 (`withBosses: true`).
- Saem `NightShareCard`, `BossShareCard` e `MetricsShareCard` (nenhuma outra tela importa deles).

## Alternatives Considered

- **Manter os cartões próprios e só escolher as seções** (descartada em 09/12 pelo desenvolvedor): a
  imagem continua diferente da tela e as duas versões continuam.
- **Foto da tela de verdade** (o DOM visível). Pega exatamente o que se vê, mas depende da largura da
  janela, não funciona no ao vivo sem a tela aberta e leva hover e foco junto.
- **Caixinha sempre visível em cada cartão.** Mais um controle em toda tela para algo de uso
  ocasional; o modo de escolher só aparece quando pedido (NN/g, ações em lote: seleção com barra de
  contexto; densidade baixa pelas regras de UX do projeto).
- **Outros formatos de base:** barrinha da fração (mais gráfica, mas o número exato some) e média por
  pull (esconde em quantos pulls); o desenvolvedor escolheu "81× · 14/14".

## Non-Functional Requirements

- Gerar a imagem marcada em menos de 3 s; a página inteira de um boss em menos de 10 s.
- Discord: cada imagem até ~1600 px de altura (legível no celular, como no tier-share).
- Textos novos em pt-BR e inglês; nomes de spell e boss em inglês.
- Regra 5: ícone + nome, cor da classe, marcado só pelo fundo, sem faixa lateral.
- Acessibilidade: caixinhas com rótulo, foco visível, `Esc` sai do modo; a fração tem tooltip e
  `aria-label` por extenso.

## Detailed Implementation Plan

1. `played` em `MetricPlayer` e o "81× · 14/14" na tela, na Evolução e no tooltip; testes em
   `bossMetrics.test.ts`.
2. `StillContext`, o `CollapsiblePanel` parado e o CSS `.share-still`; estado do "+N" em `localStorage`
   (`summary.people.<encounterId>.<métrica>.who|helpers`).
3. `SummaryPanels.tsx` com os painéis e as seções da noite e do boss; `pageShare.tsx` com a escolha, o
   `PageCard` e `pagePosts` (com `split` até ~1600 px).
4. `ShareSlot` e `PagePicker` e o modo de escolher nas duas telas; escolha salva por tela; a lista do boss é
   refeita quando a escolha de métricas muda (`BOSS_METRICS_EVENT`).
5. `ShareMenu` (`useShareActions`; Marcados/Página inteira/Escolher cartões) e `nightPosts`/`bossPosts`/ao
   vivo; remover os três cartões antigos (`NightCard`, `BossCard`, `MetricsCard`) e os textos que só eles
   usavam.
6. Docs: "Compartilhar" no guia de uso (pt e en) e no APP-MAP. A nota da release sai depois da aprovação
   da feature, no commit da release.

### Verification Plan

- `npx vitest run src/lib/bossMetrics.test.ts`: `played` conta só os pulls em que a pessoa estava;
  mecânica, stack, ajudas e a Evolução (`withPlayed` vale igual para jardas, sem defensivo e dano em
  alvo).
- `pageShare.test.tsx`: seções da noite e do boss, uma por métrica; padrão de marcados; id desmarcado
  salvo e métrica nova marcada; partes de imagem até 1600 px.
- `npm run typecheck`.
- App aberto (CDP com WebView temporária, `test-desktop-before-release`): escolher só o Axegrinder e
  copiar; Página inteira de um boss com a Dynamic; conferir a lista aberta na imagem e a altura das
  partes; Discord de teste com os marcados.
- Auditoria do design contra o código com o prompt de design de `egm-adoption.md`, num subagente só de
  leitura, antes de aprovar a feature.

## Referências consultadas

- **NN/g, [Checkbox Design Guidelines](https://www.nngroup.com/articles/checkboxes-design-guidelines/):**
  caixinhas independentes, uma não muda a outra; "Todos" com estado parcial quando muitos marcam tudo.
- **NN/g, [Bulk Actions: 3 Design Guidelines](https://www.nngroup.com/videos/bulk-actions-design-guidelines/):**
  "selecionar tudo", barra de ações de contexto e retorno claro; orientou a barra fixa com
  o "Todos" e as ações.
- **[PatternFly, Bulk selection](https://www.patternfly.org/patterns/bulk-selection/):** seletor com
  três estados e seleção que fica depois da ação; orientou salvar a escolha.
- **Grafana, [Share dashboards and panels](https://grafana.com/docs/grafana/latest/dashboards/share-dashboards-panels/):**
  imagem de um painel ou exportar o painel inteiro "no estado atual"; orientou Marcados/Página inteira e
  a imagem igual à tela.
- **Guias de leitura de números** ([Harvard, tips for using numbers](https://hsph.harvard.edu/research/health-communication/resources/tips-for-using-numbers)):
  "X de Y" é mais fácil que porcentagem; orientou "14/14" com "em 14 dos 14 pulls" por extenso no
  tooltip.
