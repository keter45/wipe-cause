# Compartilhar o Resumo do tier: cartões por seção e a página inteira pelo link

* **Author:** @keter45
* **Status:** Implemented
* **Date:** 2026-12-01 (pedido do desenvolvedor depois da v0.61.0: "agora temos que deixar o usuario
  compartilhar isso. como é uma pagina grande, qual formato acha melhor?"; formato escolhido:
  "Sim, cartões + link"; aprovado em 2026-12-01 com o link abrindo direto no Tier: "Aprovo, com #tier"; o vídeo, aprovado em 2026-12-01: "Aprovo o vídeo")

Convenção: títulos do template em inglês; o resto, em português.

## Overview

A tela Tier ([tier-review.md](tier-review.md)) ganha o botão **Compartilhar**, o mesmo menu das outras
telas (`ShareMenu`). Ele gera uma **série de cartões**, um por seção da página, e cada cartão vira uma
mensagem no Discord. A **página inteira** fica no **link de visualização**: o Tier passa a aparecer
para quem abre o link, com os mesmos dados de quem compartilhou.

## The Problem

A página do tier tem mais de 4000 px de altura. Uma imagem só fica ilegível no Discord, que mostra
imagens altas como miniatura fina, e no celular. Hoje não há como mandar o tier para a guilda. O link de
visualização também não mostra a tela Tier: ela some no modo só para ver, e quem abre o link não tem o
login do Warcraft Logs para buscar os reports.

## Goals

1. Cartões legíveis numa olhada no Discord (largura dos cartões atuais, até ~1600 px de altura cada).
2. Cada cartão faz sentido sozinho: dá para mandar só os prêmios.
3. Os mesmos dois níveis das outras telas: **resumo** (padrão) e **completo**.
4. O link de visualização mostra a tela Tier com os mesmos números, a mesma escolha de "Comparar com" e
   os mesmos prêmios que a tela de quem compartilhou.
5. Nada novo para configurar: o webhook e o link continuam nas Configurações.
6. **Vídeo do tier** (pedido depois da aprovação: "vamos fazer o cartão de video tambem"): os cartões
   do resumo em sequência num WebP animado, como os clipes do replay, para mandar numa mensagem só.

## Non-Goals

- Site estático do tier sem o app aberto (o link continua dependendo do app ligado, como hoje).
- Mudar o visual da tela Tier.

## Open Questions

1. **O link abre direto no Tier?** O link que vai nas mensagens é o mesmo para tudo (o Rust põe
   `👁️ Ver ao vivo` em toda mensagem). Proposta: não mudar o link; no link, o item Tier aparece na barra
   lateral e na tela Início. Alternativa: as mensagens do tier levam o link com `#tier` e o visitante
   cai direto na tela. Recomendo a alternativa, se o custo for só ler o `#tier` no `App.tsx`.
2. **Quantos cartões no resumo?** Proposta abaixo: 4 no resumo e 6 no completo.

## Critical User Journeys

### CUJ 1: mandar o tier para o Discord da guilda

Na tela Tier, o líder clica em **Compartilhar → Discord**. Saem 4 mensagens, uma por cartão, na ordem
da página. Toda mensagem leva o link "Ver ao vivo", se o link estiver ligado.

### CUJ 2: a página inteira numa imagem

Ele escolhe **Completo** e **Copiar imagem**: a imagem leva a página inteira, com todos os cartões um
embaixo do outro (mudança de 01/12, depois da v0.62.0: "quero que o compatilhamento de imagem seja a
pagina completa"). Para só os prêmios, o Discord manda um cartão por mensagem.

### CUJ 3: quem abre o link

Um raider abre o link e clica em **Tier** na barra lateral. Vê a página inteira com os números de quem
compartilhou: calendário, colocações, boss a boss, prêmios. Não vê o botão de analisar as noites que
faltam (o link é só para ver).

### CUJ 4: link desligado ou sem webhook

Sem webhook, o item Discord leva às Configurações, como hoje. Sem link, as mensagens vão sem a linha do
link e o resto funciona.

## Technical Plan

### Cartões (`src/components/share/TierCard.tsx`)

Cartões montados com os painéis da própria tela (`TierPanels.tsx`), num modo parado (`still`): sem
botões, sem tooltip, sem o seletor do grupo (vira texto "comparando com: guildas 8/8 da região"). Mesma
largura e o mesmo `Card` dos outros cartões (`share/common.tsx`).

| Cartão | Resumo | Completo |
| :--- | :--- | :--- |
| 1. Abertura | raide, progresso, medalhas realm/região/mundo, os 4 tempos | + calendário das noites e dias da semana |
| 2. Contra as outras guildas | melhor boss e as linhas de pontos do grupo escolhido | igual |
| 3. Boss a boss | os 8 cartões curtos em grade 4×2, na ordem das kills | igual |
| 4. Prêmios | os 16 prêmios só com o 1º lugar (bons à esquerda, ruins à direita) | vira 2 cartões: bons e ruins, top 3 |
| 5. Números do tier | — | o painel `TierNumbers` |

### Posts (`src/lib/sharePosts.tsx`)

`tierPosts(data, detail)` devolve os cartões na ordem acima, com títulos "Tier · The Venomous Abyss —
Abertura" etc. `data` é o que a `TierView` já calcula (tempos, progs, versus, grupo, prêmios, fatos):
os cartões não buscam nada, só desenham. O `ShareMenu` entra no cabeçalho da `TierView`, como na
Evolução; o Discord usa o `sendPosts` que já existe (uma mensagem por cartão, link no fim pelo Rust).

### Tier no link de visualização

- A tela Tier passa a aparecer no modo só para ver (`App.tsx`, `Sidebar.tsx`), sem o botão de analisar.
- O visitante não tem login do WCL nem sabe a guilda. A `TierView` de quem compartilha guarda num item do
  `localStorage` a guilda e os reports do tier já buscados (só o que o cálculo usa: código, datas,
  fights com boss, dificuldade, kill e %); a chave entra em `SHARED_KEYS` e vai pelo `share_prefs_set`
  que já existe (limite de 8 MB; os reports do tier inteiro da Dynamic deram 199 KB em 01/12).
- No link, a `TierView` lê a guilda e os reports dessas preferências em vez do WCL; o Raider.IO e o
  progstats.io continuam pelo `ext_stats`, que já é só leitura no servidor do link; o histórico, pelo
  `history_trends`, que também já é.
- A escolha de "Comparar com" (`wipe-cause:tier-compare`) também vai junto, para o visitante ver o mesmo
  grupo; ele pode trocar, e a troca fica só na memória dele.

### Vídeo do tier (`src/lib/tierVideo.ts`)

- Os mesmos cartões do resumo (abertura, outras guildas, boss a boss, prêmios), desenhados com o
  `cardPng` que já existe e postos num canvas de 1200×900, um depois do outro.
- Cada cartão fica 3,5 s na tela; o cartão mais alto que o quadro desce devagar do topo ao fim nesse
  tempo (sem corte). Entre cartões, fusão de 0,5 s. No fim, 1,5 s parado no último. Uns 17 s ao todo com os 4 cartões.
- 10 quadros por segundo, qualidade que baixa aos poucos para ficar abaixo de 7 MB (o Discord recusa
  mais de ~9,5 MB pelo webhook), como o `replayClip`.
- Menu Compartilhar: o item **Vídeo (WebP)** (o mesmo ícone do clipe) salva o arquivo; no Discord, o
  vídeo vai junto da primeira mensagem (a abertura), como o clipe vai junto do cartão do wipe.
- O completo não tem vídeo: o vídeo é sempre o resumo.

## Alternatives Considered

- **Uma imagem só, alta.** Ilegível no Discord e no celular (o motivo deste design).
- **PDF como formato principal.** Pouca gente abre PDF no Discord; continua disponível no menu, como nas
  outras telas.
- **Buscar os reports do WCL no servidor do link** (deixar o `wcl_query` só leitura). Abriria o login de
  quem compartilha para consultas arbitrárias do visitante; mandar os reports já buscados é mais seguro.
- **MP4 em vez de WebP** para o vídeo. O app não tem codificador de vídeo; o WebP animado já é o
  formato dos clipes (o Discord anima no chat) e o `webp.ts` já junta os quadros.

## Non-Functional Requirements

- Cada cartão gera em menos de 3 s; os 6 do completo vão ao Discord em menos de 30 s.
- Nada sai do app além do que já sai hoje pelo link e pelo webhook; os reports vão só para o link de
  quem compartilha.
- Textos dos títulos e do "comparando com" nas duas línguas.
- Regra 5: ícone + nome de boss, nomes na cor da classe, sem faixa colorida lateral.

## Detailed Implementation Plan

1. `TierPanels.tsx`: props opcionais nos painéis usados nos cartões: sem `onGroup`, o `TierVersus` mostra o grupo como texto (sem os botões); `calendar` no `TierTime`; `top` e `side` no `TierAwards`.
2. `src/components/share/TierCard.tsx` com os cartões; textos em `share.i18n.tsx`; estilos em
   `styles.css` (`.share-card.tier-share`, `.tier-share-body`).
3. `tierPosts` em `sharePosts.tsx` e o `ShareMenu` no cabeçalho da `TierView`. Os posts levam `view: { kind: 'tier' }` (o link da guilda abre o Tier; sem ele, vale o link de visualização): o `sendPosts` monta no TS a linha com o link `#tier`, e o `append_link` do Rust não repete o link genérico.
4. Link: chave `KEYS.tierShared` (guilda + reports enxutos) gravada pela `TierView`, em `SHARED_KEYS`;
   leitura no modo só para ver; Tier visível no link (`App.tsx`; a barra lateral já mostra o item quando recebe `onTier`); `#tier` se a Open
   Question 1 for aceita.
5. Vídeo: `tierVideo.ts` (quadros dos cartões, descida dos altos, fusão, orçamento de bytes) com
   teste do plano de quadros; o `SharePost` ganha um vídeo pronto para gerar (`video`), usado pelo
   `ShareMenu` e pelo `sendPosts` como o clipe.
6. Docs: "Compartilhar" na seção Tier do guia de uso (pt e en) e no APP-MAP.

### Verification Plan

- `npx vitest run src/components/share/TierCard.test.tsx`: resumo com 4 cartões e completo com 6; o
  cartão das guildas sem botão nem seletor; prêmios só com o 1º no resumo e um lado por cartão no
  completo; os reports do link só com os campos enxutos e as lutas da raide, e a leitura de volta.
- A `TierView` no link usando os reports de quem compartilhou, sem chamar o WCL: conferido no app
  aberto (abaixo), sem teste automático.
- `tierVideo.test.ts`: o plano de quadros (tempo de cada cartão, descida só no alto, fusão, fim).
- `npm run typecheck`.
- App aberto: gerar o vídeo com a Dynamic, conferir o tamanho (< 7 MB) e assistir.
- App aberto (CDP com WebView temporária): gerar os PNGs do resumo e do completo com a Dynamic e conferir
  a altura e a leitura; abrir o link local (`WIPE_DEV_SHARE`) e ver a tela Tier com os mesmos números.
- Auditoria do design contra o código com o prompt de design de `egm-adoption.md`, num subagente só de
  leitura, antes de aprovar a feature.
