# Arena no clipe da versão web

* **Author:** @keter45
* **Status:** Proposed
* **Date:** 2026-12-08. Veio da auditoria do que falta na versão web: o clipe WebP do replay sai sem a
  imagem da arena no navegador.

Convenção: títulos do template em inglês; o resto, em português.

## Overview

Na versão web (GitHub Pages), o clipe do replay passa a ter a imagem da arena, como no app. A imagem
do raidplan.io vem por um proxy de imagem público e sem chave, o **wsrv.nl**, que responde com
`Access-Control-Allow-Origin: *`. Se o proxy falhar, o clipe sai como hoje, só com o contorno do chão.

## The Problem

O clipe é desenhado num canvas e exportado em WebP. As imagens de arena
([`data/arenas.json`](../../data/arenas.json)) vêm de `https://cdn.raidplan.io/...`, e esse CDN não
manda `Access-Control-Allow-Origin`. Uma imagem sem CORS deixa o canvas "sujo", e o navegador recusa
o export. No app, o comando `fetch_image` do Rust ([`src-tauri/src/lib.rs`](../../src-tauri/src/lib.rs))
baixa a imagem sem passar pelo CORS. Na web, `withArenaImage`
([`src/lib/replayClip.tsx`](../../src/lib/replayClip.tsx)) zera a imagem, e o clipe sai só com o
contorno do chão e o fundo escuro. Na aba Replay a imagem aparece, porque ali ela é só exibida.

Medido em 2026-12-08 com `curl -I -H "Origin: …"`:

| Endereço | Resposta | CORS |
| :--- | :--- | :--- |
| `cdn.raidplan.io/...jpg` (Origin github.io ou raidplan.io) | 200, 414 KB | não manda (`vary: Origin`, sem `Allow-Origin`) |
| `cdn.raidplan.io/...jpg?cors=1` | 200 | não manda |
| `raidplan.io/...jpg` e `www.raidplan.io/...jpg` | 404 | – |
| `wsrv.nl/?url=cdn.raidplan.io/...jpg` | 200, JPEG | `Access-Control-Allow-Origin: *` |
| `wsrv.nl/?url=…&output=webp&w=1600` | 200, 95 KB | `*`, `Cache-Control: max-age=31536000` |

## Goals

1. Na web, o clipe de um momento e o resumo da try saem com a imagem da arena, igual ao app.
2. Sem servidor próprio e com custo zero, como o resto da versão web.
3. As imagens continuam fora do repositório e do site publicado, como diz o comentário de
   `data/arenas.json`.
4. Se o proxy falhar ou ficar fora do ar, o clipe continua saindo, sem a imagem, como hoje.

## Non-Goals

- Mudar o app: ele segue com o `fetch_image`.
- Mudar a aba Replay: ela já mostra a imagem direto do raidplan.
- Hospedar as imagens, ou guardar cópias delas, no GitHub Pages ou no repositório.

## Open Questions

1. **Aceita um serviço de terceiro no caminho da imagem?** O wsrv.nl vê o IP de quem gera o clipe e o
   endereço da imagem da arena (nada do log, do report ou do jogador). Proposta: sim, só na web e só
   no clipe.
2. **Tamanho.** Proposta: pedir `output=webp&w=1600`, com 95 KB contra 414 KB do JPEG original. O
   clipe tem no máximo 1280 px de largura, e a imagem tem tamanho fixo no SVG (`width`/`height` com
   `preserveAspectRatio="none"`), então o encaixe não muda.

## Critical User Journeys

### CUJ 1: clipe de um momento na web

Na aba Replay da versão web, a pessoa clica em **Clipe**. O WebP sai com a arena por baixo, como no
app. Ela manda o clipe no Discord da guilda.

### CUJ 2: o proxy falhou

O wsrv.nl não responde (fora do ar, rede bloqueada). Em até 15 s o clipe sai sem a imagem, só com o
contorno do chão, como hoje, sem mensagem de erro.

## Technical Plan

Só em `src/lib/replayClip.tsx`, em `withArenaImage`:

- **No app:** nada muda (`invoke('fetch_image')`).
- **Na web:** se `map.image` começa com `https://cdn.raidplan.io/`, monta
  `https://wsrv.nl/?url=<endereço sem https://, com encodeURIComponent>&output=webp&w=1600`, baixa com
  `fetch` (timeout de 15 s por `AbortController`) e converte o blob em data URL, como o `embed()` já
  faz com os ícones do Wowhead. Uma data URL não suja o canvas.
- **Falha** (rede, status diferente de 200, tipo que não é `image/*`, timeout): `image: ''`, como hoje.
- Outro endereço que não seja do raidplan não passa pelo proxy (`image: ''`), igual à lista do
  `fetch_image`.

Nada de texto novo na interface; o comentário do `withArenaImage` e a linha da web em
[`docs/replay-methods.md`](../replay-methods.md) (se citar o clipe) dizem que a web usa o proxy.

## Alternatives Considered

| Opção | Resultado | Por que não (ou sim) |
| :--- | :--- | :--- |
| **A. CORS pelo próprio raidplan** (outra URL ou parâmetro) | Não existe | O CDN (Cloudflare) não manda `Allow-Origin` para nenhuma origem, nem com parâmetro; as URLs fora do CDN dão 404. |
| **B. Proxy público wsrv.nl** (escolhida) | Funciona | CORS `*`, cache de 1 ano, redimensiona e converte em WebP. Sem chave, open source, feito para servir imagens de outros sites. Custo: um terceiro no caminho e a dependência de ele ficar no ar (com a falha caindo no que já existe hoje). |
| **C. Baixar no build do Pages** (`.github/workflows/pages.yml`) | Funciona | O site passaria a servir cópias das imagens do raidplan, contra o comentário de `arenas.json`. O raidplan não tem termos de uso: a página [About](https://raidplan.io/about) só libera o "uso pessoal e não comercial" e não diz nada sobre hospedar as imagens em outro lugar, nem de quem elas são (são mapas do jogo editados pelo raidplan). O build também passaria a depender do raidplan no ar. |
| **D. Sem imagem, com o chão mais visível** (`floor`/`holes`) | Já é quase o que acontece | Hoje a web já desenha o contorno do chão e escurece o resto. Encher o chão de uma cor ajuda pouco: o clipe perde o que a arena mostra (escadas, bordas, lugares das mecânicas), que é a razão de ter a imagem. Fica como queda (CUJ 2). |
| **E. Proxy próprio** (Cloudflare Worker) | Funciona | Precisa de conta e de manter um serviço, contra o "sem servidor próprio" da versão web. Mais controle que o B, para pouco ganho. |

## Non-Functional Requirements

- **Privacidade:** a única coisa que sai para o wsrv.nl é o endereço público da imagem da arena e o
  IP de quem usa. Nada do log, do report ou dos nomes. A
  [política de privacidade do wsrv.nl](https://github.com/weserv/images/blob/5.x/Privacy-Policy.md)
  (de 2022-11-15) diz que guarda o IP, o navegador e o horário, e apaga esses registros em 7 dias.
- **Custo:** zero. O wsrv.nl responde sem chave (conferido com curl), e as
  [docs](https://wsrv.nl/docs/) não citam preço nem limite de uso. O código é aberto (BSD-3) e roda
  sobre o Cloudflare.
- **Desempenho:** uma requisição de cerca de 95 KB por clipe, com cache de 1 ano no wsrv e no
  navegador.
- **Termos:** o raidplan continua recebendo o tráfego de origem (o wsrv busca no CDN dele), e as
  imagens não são redistribuídas pelo nosso site.

## Detailed Implementation Plan

1. `src/lib/replayClip.tsx`: `arenaProxyUrl(url)` (pura, exportada para teste) e o ramo da web em
   `withArenaImage`, com timeout e a queda para `image: ''`.
2. Teste em `src/lib/replayClip.test.ts` (ou no teste do módulo que já existir) para
   `arenaProxyUrl`: endereço do raidplan vira o do wsrv com `output=webp&w=1600`; outro endereço
   dá `null`.
3. Comentário de `data/arenas.json`: "na web, o clipe busca pelo wsrv.nl; não fica no repositório".
4. SITEMAP: Status Implemented no último commit do PR.

### Verification Plan

- `npx tsc -b` e o teste do passo 2.
- `npm run dev:web` (porta 1430): abrir um report, aba Replay de um boss com arena (ex.: Sszorak),
  gerar o clipe e conferir que o WebP tem a arena. Na aba Network, uma ida ao `wsrv.nl` e nenhum erro
  de canvas sujo (`SecurityError`).
- Com o `wsrv.nl` bloqueado no DevTools (Network request blocking), o clipe sai sem a imagem, sem
  erro.
- No app (`npm run tauri dev`), o clipe continua com a arena pelo `fetch_image`.
