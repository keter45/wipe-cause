# Imagens das arenas no projeto (e a arena no clipe da web)

* **Author:** @keter45
* **Status:** Implemented
* **Date:** 2026-12-08. Veio da auditoria do que falta na versão web: o clipe WebP do replay sai sem a
  imagem da arena no navegador. A primeira versão deste design usava um proxy público (wsrv.nl). Na
  revisão, o desenvolvedor pediu para guardar as imagens no projeto, dentro do fluxo de criar o boss:
  "Baixar as imagens e colocar no projeto é pior? podemos fazer isso no fluxo de criar o boss".
  Aprovado em 2026-12-08 ("Aprovo, implementar").

Convenção: títulos do template em inglês; o resto, em português.

## Overview

As imagens de fundo das arenas deixam de vir do `cdn.raidplan.io` na hora de usar e passam a ficar no
projeto, em `public/arenas/<encounter>.webp`. Elas são servidas pelo próprio app e pelo próprio site,
na mesma origem. O passo que grava a arena no fluxo de boss novo (`arena-fit --write`, pedido pelo
`boss:new`) baixa a imagem do raidplan, converte em WebP e grava o arquivo. Com a imagem na mesma
origem, o clipe da versão web passa a ter a arena, e o app não precisa mais do comando `fetch_image`.
O replay e o clipe dão o crédito "Mapas: RaidPlan.io".

## The Problem

O clipe é desenhado num canvas e exportado em WebP. As imagens das arenas
([`data/arenas.json`](../../data/arenas.json)) vêm de `https://cdn.raidplan.io/...`, e esse CDN não
manda `Access-Control-Allow-Origin`. Uma imagem sem CORS deixa o canvas "sujo", e o navegador recusa
o export. No app, o comando `fetch_image` do Rust ([`src-tauri/src/lib.rs`](../../src-tauri/src/lib.rs))
baixa a imagem sem passar pelo CORS. Na web, `withArenaImage`
([`src/lib/replayClip.tsx`](../../src/lib/replayClip.tsx)) zera a imagem, e o clipe sai só com o
contorno do chão e o fundo escuro. Na aba Replay a imagem aparece, porque ali ela é só exibida.

Além disso, cada replay depende do raidplan no ar e da URL com a versão da imagem (`-v122`). Se o
raidplan trocar a versão e apagar a antiga, a arena some do replay até alguém atualizar a URL.

Medido em 2026-12-08 com `curl -I -H "Origin: …"`:

| Endereço | Resposta | CORS |
| :--- | :--- | :--- |
| `cdn.raidplan.io/...jpg` (Origin github.io ou raidplan.io) | 200, 414 KB | não manda (`vary: Origin`, sem `Allow-Origin`) |
| `cdn.raidplan.io/...jpg?cors=1` | 200 | não manda |
| `raidplan.io/...jpg` e `www.raidplan.io/...jpg` | 404 | – |
| `wsrv.nl/?url=cdn.raidplan.io/...jpg` | 200 | `Access-Control-Allow-Origin: *` |

A arena do Sszorak (2448×1371, JPEG de 414 KB) vira um WebP de **21 KB** no tamanho original, com
`ffmpeg -c:v libwebp -quality 82`. As 9 arenas de hoje somam 157 KB.

> **Correção (2026-12-17):** o `-quality` do encoder libwebp do ffmpeg não muda a qualidade, e esses
> 21 KB eram a imagem borrada em blocos (SSIM 0,94 contra o JPG). O script passou a usar `-q:v 92
> -compression_level 6`: SSIM 0,99, quase igual ao JPG no zoom do replay, de 217 a 371 KB por arena
> (2,5 MB as 9).

## Goals

1. O clipe de um momento e o resumo da try saem com a imagem da arena **na web e no app**.
2. O replay não depende do raidplan nem de terceiros na hora de usar. Ele funciona sem internet no
   app, e a arena não some quando o raidplan troca a versão da imagem.
3. A imagem entra no projeto no mesmo passo que hoje grava a arena (`arena-fit --write`, pedido pelo
   REVISAR "sem arena" do `boss:new`), sem passo manual novo.
4. Crédito ao RaidPlan.io no replay, no clipe e no README, em pt-BR e em inglês.
5. Sem servidor próprio e com custo zero, como o resto da versão web.

## Non-Goals

- Mudar o encaixe das arenas (`pxPerYd`, `anchorPx`, `anchorAt`, `floor`): a imagem é a mesma, só
  muda de lugar.
- Imagens de outros sites (ícones do Wowhead, retratos do WCL): seguem como estão.
- Trocar o raidplan por mapas próprios.

## Open Questions

1. **Direito de uso.** O repositório e o site são públicos: o projeto passa a redistribuir as imagens
   do raidplan (mapas do jogo editados por eles). O raidplan não tem termos de uso; a página
   [About](https://raidplan.io/about) só diz que o uso pessoal e não comercial dispensa crédito, e não
   fala de hospedar as imagens em outro lugar. O wipe-cause é grátis e não comercial, e o design dá o
   crédito mesmo assim. Pedir autorização ao raidplan é uma decisão do desenvolvedor, fora deste
   design. Proposta: seguir com o crédito; se o raidplan pedir, as imagens saem com um commit, e o
   replay volta a mostrar só o chão.
2. **Onde fica o crédito.** Decidido: um texto pequeno "Mapa: RaidPlan.io" / "Map: RaidPlan.io" no
   canto de baixo à direita do mapa do replay (só quando a arena tem imagem). Ele fica dentro do SVG do
   mapa, então o clipe, que copia esse SVG, leva o crédito sem código à parte. No README (pt-BR e
   inglês), uma linha depois dos guias.
3. **Qualidade.** WebP com qualidade 92 (`-q:v`), no tamanho original (para o zoom do replay ficar
   nítido). Se uma imagem passar de 400 KB, o script avisa com ATENÇÃO.

## Critical User Journeys

### CUJ 1: clipe na versão web

Na aba Replay da versão web, a pessoa clica em **Clipe**. O WebP sai com a arena por baixo, como no
app, e com "Mapa: RaidPlan.io" no canto do mapa. Ela manda o clipe no Discord da guilda.

### CUJ 2: boss novo

O desenvolvedor roda `npm run boss:new -- <encounter>`. O relatório marca REVISAR "sem arena". Ele
marca o chão e roda `ARENA=<encounter> node scripts/arena-fit.mjs … --write`, como hoje. Além do
encaixe, o passo grava `public/arenas/<encounter>.webp` e escreve em `data/arenas.json` o caminho
local (`image`) e o endereço de onde a imagem veio (`source`). O commit do boss leva a imagem junto.

### CUJ 3: o raidplan trocou a versão da imagem

O desenvolvedor troca o `source` do boss em `data/arenas.json` e roda `npm run arenas:images --
<encounter>`. A imagem nova substitui a antiga, e ele reencaixa se a arte mudou (como hoje).

## Technical Plan

### Arquivos e dados

- `public/arenas/<encounter>.webp`: uma imagem por arena. O Vite copia `public/` para o build. No app
  ela é servida em `/arenas/…`; no GitHub Pages, em `/wipe-cause/arenas/…`.
- `data/arenas.json`, por arena:
  - `image`: passa a ser o caminho relativo, `"arenas/3420.webp"`;
  - `source` (**campo novo**): a URL do raidplan de onde a imagem veio, para o crédito e para baixar
    de novo.
  - O `_comment` muda: as imagens ficam em `public/arenas/`, baixadas pelo `arena-fit --write` ou pelo
    `npm run arenas:images`.

### Scripts (fluxo do boss)

- `scripts/lib/arenaImage.mjs` (novo): `saveArenaImage(encounter, source)` baixa a URL (só de
  `https://cdn.raidplan.io/`, como a lista do `fetch_image` de hoje), converte com o `ffmpeg` (que o
  `arena-fit` já usa) e grava `public/arenas/<encounter>.webp`. Devolve o tamanho em KB.
- `scripts/arena-fit.mjs --write`: depois de gravar o encaixe, chama `saveArenaImage` com a imagem do
  boss e grava `image` e `source`. O `arena-fit` já lê a imagem de `<imagens>/<img>.jpg`: o script
  converte esse arquivo se ele existir, e baixa só se não existir.
- `scripts/arena-images.mjs` (novo, `npm run arenas:images [-- <encounter>…]`): baixa e converte as
  arenas cujo arquivo falta (ou as pedidas). Usado uma vez para as 9 arenas de hoje e no CUJ 3.
- `scripts/boss-new.mjs`, etapa 4 (arena): REVISAR também quando a arena existe em `arenas.json` mas o
  arquivo de `image` não está em `public/arenas/`, com o comando `npm run arenas:images -- <id>`.

### App e web

- `src/lib/arenas.ts`: a imagem vira `import.meta.env.BASE_URL + a.image` (`/` no app, `/wipe-cause/`
  na web). O resto do encaixe não muda.
- `src/lib/replayClip.tsx`: `withArenaImage` sai. Com a imagem na mesma origem, o `embed()` que já
  embute os ícones no SVG do clipe embute a arena também, e o canvas não fica sujo.
- `src/components/ReplayView.tsx`: o crédito (`mapCredit`, pt-BR e inglês) no canto de baixo à direita
  do SVG do mapa, quando a arena tem imagem; o clipe leva junto. Só texto, sem componente novo.
- `src-tauri/src/lib.rs` e `src-tauri/src/share.rs`: sai o comando `fetch_image` (e da lista
  `READ_ONLY` do link de visualização). `src/web/commands.ts`: sai a linha `fetch_image: appOnly`.
- `src-tauri/tauri.conf.json`: sai `https://cdn.raidplan.io` do `img-src` do CSP; `'self'` já cobre as
  imagens novas.

### Docs

- README (pt-BR e inglês): linha de crédito.
- [`docs/replay-methods.md`](../replay-methods.md), CONTRIBUTING (pt-BR e inglês, a frase sobre a arena
  que segue a regra 6), [APP-MAP](../APP-MAP.pt-BR.md) e a skill `replay-build` (seção Arena): as imagens ficam em
  `public/arenas/` e o `--write` grava a imagem também.

## Alternatives Considered

| Opção | Resultado | Por que não (ou sim) |
| :--- | :--- | :--- |
| **A. CORS pelo próprio raidplan** (outra URL ou parâmetro) | Não existe | O CDN (Cloudflare) não manda `Allow-Origin` para nenhuma origem, nem com parâmetro; as URLs fora do CDN dão 404. |
| **B. Proxy público wsrv.nl** (a primeira versão deste design) | Funciona | CORS `*`, converte em WebP, sem chave. Mas põe um terceiro no caminho (ele guarda o IP por 7 dias, pela [política de privacidade](https://github.com/weserv/images/blob/5.x/Privacy-Policy.md)), não tem limite de uso escrito, e o replay segue dependendo do raidplan no ar. Resolve só o clipe da web; o app segue com o `fetch_image`. |
| **C. Baixar no build do GitHub Pages** (`.github/workflows/pages.yml`) | Funciona | Mesma redistribuição da opção D, mas só no site: o app segue diferente, e o build passa a depender do raidplan no ar a cada deploy. Pior que guardar no projeto. |
| **D. Guardar no projeto pelo fluxo do boss** (escolhida) | Funciona | Um caminho só para app e web, sem terceiros na hora de usar, sem internet no app, e a arena não some. Custo: as imagens do raidplan ficam públicas no repositório e no site (Open Question 1), e o repositório cresce cerca de 160 KB por tier. |
| **E. Sem imagem, com o chão mais visível** (`floor`/`holes`) | Já é quase o que acontece | A web já desenha o contorno do chão e escurece o resto. O clipe perde o que a arena mostra (bordas, escadas, lugares das mecânicas), que é a razão de ter a imagem. |
| **F. Proxy próprio** (Cloudflare Worker) | Funciona | Precisa de conta e de manter um serviço, contra o "sem servidor próprio" da versão web. |

## Non-Functional Requirements

- **Privacidade:** nada sai para terceiros na hora de usar. O raidplan só é acessado pelos scripts do
  desenvolvedor.
- **Custo:** zero. O GitHub Pages serve as imagens com o resto do site.
- **Tamanho:** de 12 a 21 KB por arena (as 9 de hoje somam 157 KB); o instalador do app cresce na
  mesma medida.
- **Offline:** no app, o replay mostra a arena sem internet.
- **Termos:** crédito ao RaidPlan.io no replay, no clipe e no README (Open Question 1).

## Detailed Implementation Plan

1. `scripts/lib/arenaImage.mjs` e `scripts/arena-images.mjs` (+ `arenas:images` no `package.json`).
   Rodar uma vez para as 9 arenas e commitar `public/arenas/*.webp`.
2. `data/arenas.json`: `image` local, `source` com a URL do raidplan, `_comment` novo.
3. `scripts/arena-fit.mjs --write` grava a imagem; `scripts/boss-new.mjs`, REVISAR sem arquivo.
4. `src/lib/arenas.ts` com o `BASE_URL`; `replayClip.tsx` sem `withArenaImage`; crédito no SVG do
   `ReplayView` (vale para o clipe); textos em pt-BR e inglês.
5. Sai o `fetch_image` (Rust, link de visualização, `commands.ts` da web) e o `cdn.raidplan.io` do
   CSP.
6. Docs e skill `replay-build`; README com o crédito.
7. SITEMAP e este design com Status Implemented no último commit do PR.

### Verification Plan

- `npx tsc -b`, os testes de `src/lib/arenas` e do clipe que existirem, e `cargo test` no
  `src-tauri` depois de tirar o `fetch_image`.
- `npm run dev:web` (porta 1430): Replay de um boss com arena (Sszorak e Vashnik, que é girado), a
  imagem aparece; o clipe sai com a arena e o crédito; na aba Network, nenhuma ida ao
  `cdn.raidplan.io` e nenhum `SecurityError`.
- `npm run build:web` e `vite preview`: a imagem carrega em `/wipe-cause/arenas/…`.
- App (`npm run tauri dev`): replay e clipe com a arena, também sem internet.
- `npm run arenas:images -- 3420` regrava a imagem; `boss:new` de um boss com arena e sem o arquivo
  dá REVISAR.
- `npm run docs:links` sem link quebrado.
