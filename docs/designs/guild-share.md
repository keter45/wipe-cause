# Análises da guilda no site (publicar uma vez, todo mundo vê)

* **Author:** @keter45
* **Status:** Implemented
* **Mudou depois (v0.72.0):** ver as noites da guilda exige entrar com o Warcraft Logs e ter um personagem na guilda. Onde este design fala em ver só com a chave do link, sem login, vale esta regra.
* **Date:** 2026-12-09. Veio do pedido do desenvolvedor: "seria de suma importância se uma pessoa
  conseguisse fazer a análise e essa análise ficar disponível para as pessoas conseguirem acessar pela
  página", mostrando "somente para as pessoas da guilda", sem banco de dados e, se for o caso, saindo
  do GitHub Pages para o Cloudflare, sem que o fluxo seja "um impeditivo para o usuário casual, que só
  quer entrar no site, ver as informações e fechar". Aprovado em 2026-12-09 ("Approve, implement"),
  com as propostas das Open Questions; a 2 foi resolvida pelo `Guild.currentUserRank` do WCL.

Convenção: títulos do template em inglês; o resto, em português.

> **Mudou depois:** a mesma raide pode ter várias partes no site, e conflito passou a ser só o de
> pulls repetidos. Ver [raid-turn.md](raid-turn.md).

## Overview

Quem tem o log (ou o login do Warcraft Logs) analisa a noite como hoje e clica em **Publicar para a
guilda**. O app ou o site gera também o replay completo de cada pull e envia tudo para um
armazenamento no Cloudflare, marcado com a guilda. Quem publica escolhe a guilda numa lista que vem
do login do Warcraft Logs, e o servidor confere que a pessoa é da guilda.

O resto da guilda abre o **link da guilda**, que o líder manda no Discord, e vê as noites na
interface "Só para ver" que já existe no link de visualização. O visitante não precisa de login, de
log nem de app, e não gasta pontos da API do Warcraft Logs. O link leva uma chave que o líder troca
quando quiser. Quem é da guilda e não tem o link pode entrar com o Warcraft Logs.

O site sai do GitHub Pages para o **Cloudflare Pages**, com uma API própria (Pages Functions), o
**R2** para os arquivos e o **D1** para o índice. Tudo no plano grátis, e o endereço antigo
redireciona para o novo.

O envio sozinho no ao vivo e a mesma noite publicada por duas pessoas estão em
[guild-live-publish.md](guild-live-publish.md). O formato binário compacto com Zstd está em
[guild-compact-storage.md](guild-compact-storage.md).

## The Problem

Hoje uma análise só existe no computador ou no navegador de quem analisou:

- **App:** histórico em `%APPDATA%\gg.wipecause.app\history`
  ([history.rs](../../src-tauri/src/history.rs)).
- **Site:** histórico no IndexedDB do navegador ([web/history.ts](../../src/web/history.ts)).
- **Link de visualização** ([share.rs](../../src-tauri/src/share.rs)): serve o histórico de quem
  compartilha por um túnel do Cloudflare, só enquanto o app estiver aberto naquele PC. O link fixo
  pelo Gist ([share_gist.rs](../../src-tauri/src/share_gist.rs)) só muda o endereço que o visitante
  abre; os dados continuam vindo do PC.

Quem não tem o log fica com duas saídas ruins: pedir o link a quem deixou o PC ligado, ou analisar
pelo Warcraft Logs no site. A segunda pede login no WCL, leva cerca de 2 minutos por noite de 19
pulls (#143), gasta pontos da API e não funciona para pulls que só existem no log de alguém.

O replay completo de um pull também não fica salvo. O comando `fight_replay`
([lib.rs:86](../../src-tauri/src/lib.rs)) relê o pull no log (ou no WCL) cada vez que a aba Replay
abre. Um visitante sem o log não tem de onde reler.

Medido em 2026-12-09 nas 65 noites do histórico do desenvolvedor e com o `wipe-cli fight`:

| O que | Tamanho |
| :--- | :--- |
| Análise da noite que a tela carrega (`history_load`), noite de 27–29 pulls | 5,8–6,3 MB gzip |
| Versão enxuta da Evolução (`compact`), a mesma noite | 3,4–3,6 MB gzip |
| Noite de 1 pull | 130–220 KB gzip |
| Replay completo de um pull de 3 min (`fight`) | 76–83 KB gzip |

Uma noite grande com os replays fica em **cerca de 8,5 MB** (6 MB de análise mais 29 × 80 KB de
replay) e mais 3,5 MB da versão da Evolução.

## Goals

1. O visitante casual abre o link da guilda e vê as noites publicadas, com resumo, pulls, mortes,
   replay e Evolução, **sem login e sem instalar nada**. É a mesma interface "Só para ver" do link de
   visualização.
2. Só quem é da guilda vê as noites: quem tem o link com a chave atual ou quem entrou com o Warcraft
   Logs e tem um personagem na guilda.
3. Publicar é um clique depois da análise, no app e no site. A guilda vem do login do Warcraft Logs
   que o app e o site já têm.
4. O PC de quem publicou pode ficar desligado: os dados ficam no Cloudflare.
5. Custo zero: plano grátis do Cloudflare, sem cartão se der (ver Open Questions).
6. Textos novos em pt-BR e em inglês na mesma mudança, como todo o resto.

## Non-Goals

- Juntar as noites da guilda com as noites locais numa lista só, para quem usa o site com o próprio
  histórico. Fica para uma versão seguinte; na primeira, a guilda é um modo à parte, como o link de
  visualização.
- Publicar sozinho a cada análise (como o "Discord automático"). Na primeira versão é manual.
- Editar a análise publicada (notas, ajustes de regra) pelo site. Quem quer mudar republica.
- Dividir a análise da noite em arquivos por pull. A tela pede a noite inteira (`history_load`), e
  mudar isso mexe na interface toda; fica para depois se 6 MB pesarem.
- Trocar o link de visualização pelo túnel. Ele continua, para quem quer mostrar o app ao vivo.
- Guardar o log bruto. Só a análise e os replays sobem.

## Open Questions

1. **R2 ou KV para os arquivos.** O R2 dá 10 GB grátis (cerca de 1.100 noites grandes), mas pelo
   que sabemos pede um cartão cadastrado para ativar, mesmo sem cobrança. O KV não pede cartão, mas
   dá 1 GB (cerca de 120 noites grandes) e 1.000 gravações por dia (uma noite de 29 pulls são 31
   gravações). Proposta: R2, se o desenvolvedor aceitar cadastrar o cartão; senão, KV com um limite
   por guilda. A interface de armazenamento fica atrás de uma função só, para trocar depois.
2. **Quem administra a guilda** (troca o link, apaga a noite dos outros). Resolvida em 2026-12-09:
   o WCL tem `Guild.currentUserRank` (escopo `view-user-profile`, o mesmo do login de hoje), com os
   valores `NonMember`, `Applicant`, `Recruit`, `Member`, `Officer` e `GuildMaster`. Membro é
   `Recruit` ou acima; administrador é `Officer` ou `GuildMaster`.
3. **Limite por guilda e o que acontece quando enche.** Proposta: 1 GB por guilda; ao passar, a
   publicação avisa e pede para apagar noites antigas. Nada é apagado sozinho.
4. **Endereço.** `wipe-cause.pages.dev` (grátis) ou um domínio próprio (pago). Proposta:
   `pages.dev`.

## Critical User Journeys

### CUJ 1: o casual abre o link e fecha

1. O líder cola no Discord o link da guilda (`https://wipe-cause.pages.dev/?g=<id da guilda>#k=<chave>`).
2. O casual clica. O site abre direto na tela da noite mais recente da guilda, com uma faixa no topo:
   ícone da guilda, nome e realm, e "Só para ver". A lista da lateral mostra as noites publicadas.
3. Ele vê o resumo, abre um pull, vê o replay e fecha. Não viu nenhuma tela de login.
4. Se ele voltar amanhã pelo mesmo link, vê as noites novas.

### CUJ 2: quem tem o log publica

1. No app, depois da análise, o cabeçalho da noite tem o botão **Publicar para a guilda**.
2. Na primeira vez, o botão pede o login do Warcraft Logs (o mesmo de hoje), se ainda não houver.
3. Um painel mostra a guilda (a do `wcl-guild` ou a primeira da lista do login), o tamanho e uma
   barra de progresso: "Gerando replays 12 de 29", depois "Enviando 6,1 MB".
4. No fim: "Publicada para Dynamic (Azralon)" com **Copiar link da guilda**. A noite ganha o selo
   "Publicada" na lista.
5. Publicar de novo a mesma noite substitui a anterior.

### CUJ 3: o link vazou

1. Um oficial abre Configurações → Guilda e clica em **Gerar link novo**.
2. O link antigo para de funcionar na hora. Quem abrir o antigo vê "Este link da guilda foi trocado.
   Peça o novo a quem lidera a guilda", com um botão secundário **Entrar com Warcraft Logs**.

### CUJ 4: membro sem o link

(Na implementação, não há o botão na página inicial: o membro logado acha o link da guilda em Configurações → Guilda, e o Entrar com Warcraft Logs da tela vazia do link leva a `?settings=guild`.)

1. Abre o site e clica em **Ver noites da guilda**, ao lado do login do Warcraft Logs.
2. Depois do login, escolhe a guilda (se tiver mais de uma) e cai no CUJ 1, passo 2.

### CUJ 5: publicar pelo site, sem app

Igual ao CUJ 2. O replay completo é gerado no navegador pelo mesmo `fightReplay` do WASM, a partir
do log aberto na página ou dos eventos do WCL já baixados.

## Technical Plan

### Referências consultadas

| Fonte | O que diz | Decisão que orientou |
| :--- | :--- | :--- |
| NN/g, [Login walls](https://www.nngroup.com/articles/login-walls/) | Muro de login só se justifica em app muito pessoal; mostre o conteúdo primeiro e peça login no momento de uma ação de valor | O visitante nunca vê login; o login só aparece para publicar ou administrar |
| Baymard, [Cart abandonment](https://baymard.com/lists/cart-abandonment-rate) | 18% abandonam a compra porque o site pediu para criar conta; criar conta depois da tarefa funciona melhor | Link com chave para o casual; o login do WCL fica como caminho opcional |
| Google Drive, [Compartilhar arquivos](https://support.google.com/drive/answer/2494822) | Dois modos: "Qualquer pessoa com o link" (sem login, só ver) e "Restrito" (só quem tem acesso) | Os dois jeitos de entrar: chave no link e login de membro; a chave pode ser trocada |

As páginas de ajuda do Discord e do Warcraft Logs recusaram a leitura automática (403) e não foram
consultadas.

### Hospedagem: Cloudflare Pages

O site passa a ser publicado no Cloudflare Pages, pelo mesmo build (`npm run build:web`), com
`WEB_BASE=/`. A API fica em `functions/api/[[route]].ts` (Pages Functions), no mesmo endereço do
site: sem CORS e com um deploy só.

Limites do plano grátis, conferidos nas páginas oficiais em 2026-12-09:

| Peça | Limite grátis |
| :--- | :--- |
| Pages | arquivo de até 25 MiB, 20.000 arquivos por site, 500 builds por mês |
| Functions (contam como Workers) | 100.000 requisições por dia, 10 ms de CPU por requisição, corpo de até 100 MB |
| R2 | 10 GB-mês, 1 milhão de operações de escrita e 10 milhões de leitura por mês, saída grátis |
| KV | 1 GB, 100.000 leituras e 1.000 gravações por dia, valor de até 25 MiB |

O GitHub Pages fica com uma página só, que redireciona para o endereço novo guardando a busca e o
hash. Assim o link fixo pelo Gist (`?v=`) e os links antigos continuam abrindo. O Gist continua
apontando para o GitHub Pages (`share_gist.rs`), que redireciona.

O endereço de retorno do login do WCL (`oauth.html`, [web/wcl.ts:30](../../src/web/wcl.ts)) muda
de domínio. O desenvolvedor precisa cadastrar o endereço novo no cliente do Warcraft Logs, mantendo o
antigo durante a transição.

### Dados

**R2 (ou KV), um prefixo por guilda:**

```
g/<guildId>/n/<nightId>/report.json.gz     o que o history_load devolve
g/<guildId>/n/<nightId>/trend.json.gz      a versão compact da Evolução
g/<guildId>/n/<nightId>/p/<nome>.json.gz   o replay completo de um pull (fight_replay)
```

Os arquivos sobem já em gzip e saem com `Content-Encoding: gzip`, sem a Function abrir o JSON. Isso
mantém cada requisição bem abaixo dos 10 ms de CPU.

**Na implementação (2026-12-10, a pedido do desenvolvedor, para caber mais noites no KV):** medido na
noite de 26/11 (13 pulls), a noite tinha ~15 MB em gzip: 9,4 MB de replays, 3,95 MB de análise e
1,9 MB da versão da Evolução. Três cortes:
- o replay não leva o que a análise da noite já tem (`players`, `deaths`, `mechanics`,
  `enemySpells`, `enemyHits`; `replayPart`), e o visitante o junta ao pull da análise
  (`withReplay`): ~32% a menos por replay;
- números com casas demais vão com 2 casas (abaixo de 1, 3 algarismos; `roundNumbers`): ~7% a menos
  na análise;
- o `trend.json.gz` não é mais enviado: o visitante enxuga a análise no navegador (`compact`) e
  guarda; republicar apaga o que estava no site. As noites publicadas antes continuam com ele.
A noite fica em ~10 MB.

**D1, duas tabelas:**

- `nights`: guild_id, night_id, a entrada do histórico (`HistoryEntry` em JSON), quem publicou
  (id e nome do WCL), data, tamanho e a lista de pulls com replay.
- `guilds`: id, nome, realm, região, o sal da chave do link e as escolhas da tela de quem publicou
  por último (`SHARED_KEYS`, em JSON; ficaram aqui em vez de um `prefs.json` no R2).

**Na implementação:** o nome do replay é `<fnv(nome do arquivo do log)>-<offset do pull>`, o mesmo
para quem publica (que tem o caminho do PC) e para quem vê (que recebe só o nome do arquivo). A chave
do link não é guardada: é `HMAC(segredo, guilda + sal)`, então qualquer membro logado recupera o link
atual em Configurações → Guilda, e **Gerar link novo** troca o sal.

O `nightId` é o mesmo id estável do histórico (`entryId`, FNV-1a do caminho do log), então
republicar substitui. Duas pessoas que publicam a mesma noite, cada uma com o seu log, geram duas
entradas: a lista mostra as duas, com quem publicou. Juntar as duas fica para depois.

### API (Pages Functions)

| Rota | Quem pode | O que faz |
| :--- | :--- | :--- |
| `POST /api/session` | quem tem o token do WCL | Chama `currentUser { id name guilds { id name server currentUserRank } }` no WCL com o token (o `currentUserRank` é pedido novo; hoje o app e o site pedem só `id name guilds`), devolve uma sessão assinada (HMAC, 24 h) com o id do usuário, as guildas e o rank. O token do WCL não fica guardado. |
| `POST /api/invoke` | sessão de membro da guilda (a chave do link não basta) | O mesmo contrato do link de visualização, para os comandos de leitura: `history_list`, `history_load`, `fight_replay`, `share_prefs_get` |
| `PUT /api/g/<guild>/blob?night=<night>&part=<parte>` | sessão de membro da guilda | Grava um arquivo da noite (na noite de outra pessoa, só depois de um `begin` com `replace`; acima do limite da guilda, recusa); `POST /api/g/<guild>/commit` soma o tamanho dos arquivos que chegaram (se o KV ainda não mostra um dos replays por pull, vale o maior entre a soma e o tamanho informado) e grava a linha no D1 por último, para uma noite pela metade nunca aparecer |
| `DELETE /api/g/<guild>/n/<night>` | quem publicou ou administrador | Apaga a noite |
| `POST /api/g/<guild>/key` | administrador | Gera a chave nova e devolve o link |

A chave vai no hash do link (`#k=`), que o navegador não manda ao servidor nem a outros sites. O site
lê a chave e a manda no cabeçalho, como o link de visualização faz com o `?k=`, que sai no cabeçalho
`x-wipe-key` ([viewer.ts](../../src/lib/viewer.ts), `viewerKey` e `viewerInvoke`). Na implementação, o D1 guarda o sal, e a chave sai do HMAC (ver Dados).

### Interface

**Visitante (modo guilda):** é o modo "Só para ver" que já existe ([backend.ts](../../src/lib/backend.ts),
[viewer.ts](../../src/lib/viewer.ts)), com uma origem nova:

- `?g=<id>` liga o modo. Os comandos `history_list`, `history_load`, `fight_replay` e
  `share_prefs_get` vão para `/api/invoke`. No túnel, `rules_get`, `talent_tree` e `ext_stats` são
  repassados ao app de quem compartilha (`READ_ONLY` em [share.rs:24](../../src-tauri/src/share.rs));
  no modo guilda, `rules_get` e `ext_stats` vão para o `webInvoke` do site
  ([web/commands.ts](../../src/web/commands.ts)), e os talentos usam o `browserTree` que o site já
  usa ([talents.ts](../../src/lib/talents.ts)), porque o `webInvoke` não tem `talent_tree`.
- O `fight_replay` do visitante pede `p/<nome>` da noite. Pull sem replay publicado mostra no card
  do replay "O replay completo deste pull não foi publicado." (na implementação, sem cair no replay
  do momento). Ao republicar, o replay que não pôde ser gerado (sem o log neste PC) fica com a versão
  já publicada (`keep` no commit).
- `history_trends` monta a Evolução baixando os `trend.json.gz` das noites só quando a pessoa abre a
  Evolução, com cache no IndexedDB pelo id e data da noite. (Na implementação, sem o `trend`, baixa a
  análise e enxuga no navegador, três noites por vez.)
- Faixa fina no topo: ícone de guilda, **nome da guilda** em peso forte, realm em peso normal e o selo
  "Só para ver". Sem borda colorida na lateral (regra 5).

**Quem publica:**

- Botão de publicar (ícone de envio) no cabeçalho da noite ([Header.tsx](../../src/components/Header.tsx)),
  ao lado da reanálise (na implementação, ao lado do botão do Warcraft Logs, com o rótulo **Guilda**
  e um ponto verde quando a noite está publicada). Depois de publicar, vira o selo "Publicada" com o ícone de confirmação.
- Painel do botão: guilda (seletor só se houver mais de uma), tamanho, barra de progresso com a etapa
  ("Gerando replays 12 de 29", "Enviando 6,1 MB de 8,4 MB") e, no fim, **Copiar link da guilda**.
- (Acrescentado em 2026-12-10, a pedido do desenvolvedor: "subir todas essas análises já prontas pro site".)
  Configurações → Guilda → **Noites do seu histórico**: as noites do histórico que faltam no site
  (nunca publicadas ou reanalisadas depois), com a escolha de quais e **Publicar as N noites**, uma a
  uma pelo mesmo `publishNight`.
- Configurações → **Guilda** (no grupo Integrações, depois do Warcraft Logs): link atual com Copiar, **Gerar link novo** (só para administrador, com
  confirmação), e a lista de noites publicadas com data, boss com ícone, quem publicou na cor da
  classe, tamanho e Apagar.

**Estados de erro e vazio, nas duas línguas:**

| Caso | O que aparece |
| :--- | :--- |
| Chave trocada ou errada | "Este link da guilda foi trocado. Peça o novo a quem lidera a guilda." e o botão secundário Entrar com Warcraft Logs |
| Guilda sem noites | "Ninguém da guilda publicou uma noite ainda." |
| Limite grátis do dia passou (Cloudflare devolve 1027) | "O site atingiu o limite de acessos de hoje. Volta a funcionar à 0h UTC." |
| Quem publica não é da guilda escolhida | "Sua conta do Warcraft Logs não tem personagem nesta guilda." |
| Guilda passou do limite (Open Question 3) | "A guilda usou 1 GB. Apague noites antigas em Configurações → Guilda." |

### App (Rust)

**Na implementação:** a publicação no app usa o mesmo código TypeScript do site
([guild.ts](../../src/lib/guild.ts), `publishNight`), com a CSP da janela liberando
`https://wipe-cause.pages.dev`. Só a abertura da sessão passa pelo Rust, porque o token do WCL fica
no cofre: o comando `guild_session(site)` ([guild.rs](../../src-tauri/src/guild.rs)) só manda o token
para o site das guildas (ou para o `WIPE_GUILD_SITE` no build de debug). Os caminhos dos logs da
noite publicada viram só o nome do arquivo (`publicReport`), para não levar a pasta do PC. O link fixo
do Gist continua no GitHub Pages, que redireciona com o `?v=` depois da mudança. O plano original
abaixo ficou como registro.

O app fala com o WCL pelo Rust (o token fica no cofre, [wcl_auth.rs](../../src-tauri/src/wcl_auth.rs)),
e a CSP da janela não deixa a interface chamar outros domínios. Por isso a publicação no app é um
comando novo (não implementado, ver o bloco acima), `guild_publish(id, guild)`, num módulo `src-tauri/src/guild.rs`:

1. Abre a sessão (`/api/session`) com o token do WCL.
2. Carrega a noite do histórico e gera o replay de cada pull com a mesma função do `fight_replay`,
   emitindo o progresso por evento.
3. Envia os arquivos em gzip e grava o commit.

Mais os comandos `guild_status` (noites publicadas desta guilda), `guild_delete` e `guild_new_key`
(também não implementados: ficaram em `src/lib/guild.ts`, `guildStatus`, `guildDeleteNight` e `guildNewKey`).
No site, os mesmos comandos ficam em `src/web/guild.ts`, chamando `fetch` direto.

## Alternatives Considered

| Alternativa | Por que não |
| :--- | :--- |
| Continuar no GitHub Pages com um Worker separado em `workers.dev` | Funciona (a chave vai em cabeçalho, sem cookie), mas são dois deploys, CORS e dois domínios. Fica como plano B se o desenvolvedor preferir não mudar o endereço. |
| Um Gist por guilda como armazenamento | O GitHub corta arquivo grande na API, limita requisições por hora e precisa do token do GitHub de quem publica. Um Gist secreto é visível para qualquer um com o link, sem como trocar a chave sem trocar o Gist. |
| Supabase ou Firebase | O Supabase pausa projeto grátis parado. O Cloud Storage do Firebase pede o plano pago (Blaze). Os dois trazem um fornecedor a mais, e o projeto já usa o Cloudflare (túnel). |
| Login com a Battle.net para saber a guilda | Pede um cliente e um segredo da Blizzard no servidor. O login do WCL já existe no app e no site e já devolve as guildas. Pode entrar depois para quem não usa o WCL. |
| Só login de membro, sem link com chave | Seria mais seguro, mas é o muro de login que a NN/g e a Baymard desaconselham para o visitante casual, o público principal. |
| Visitante analisa pelo WCL no próprio navegador | Já existe; pede login, leva cerca de 2 min por noite, gasta pontos da API e não cobre pull que só está no log de alguém. |

## Non-Functional Requirements

- **Custo:** zero. Ao passar o limite grátis, o Cloudflare recusa em vez de cobrar (Workers devolve o
  erro 1027; o R2 sem plano pago para de aceitar escrita).
- **Capacidade:** cerca de 5 a 10 requisições por visita (lista, noite, preferências, replays
  abertos). Com 100.000 por dia, cabem uns 10.000 visitantes por dia.
- **Desempenho:** a noite inteira (até cerca de 6 MB gzip) abre em poucos segundos numa conexão de
  50 Mbps. Os arquivos têm `Cache-Control` longo com a data da publicação no endereço, então a segunda
  visita sai do cache.
- **Segurança:** a chave é aleatória (128 bits), vai no hash, o D1 guarda só o hash. A sessão é
  assinada com um segredo do Worker e dura 24 h. O token do WCL só é usado na abertura da sessão. O
  envio confere a guilda da sessão contra a guilda do caminho.
- **Privacidade:** a análise tem nomes de personagens e números da raide, os mesmos de um report do
  WCL. Não sobe o log bruto, e-mail nem nada do PC. Quem publicou ou um administrador apaga a noite.
- **Disponibilidade:** o site e as noites não dependem do PC de ninguém.
- **Bilíngue:** todos os textos novos em pt-BR e inglês.

## Detailed Implementation Plan

1. **Cloudflare (desenvolvedor):** criar a conta e o projeto Pages, o banco D1 e o bucket R2 (ou o
   KV), o segredo da sessão e um token de API para o GitHub Actions. O desenvolvedor faz essa parte;
   a sessão de código não cria contas.
2. **Deploy:** `wrangler.toml`, `.github/workflows/pages.yml` passa a publicar no Cloudflare quando a
   variável `CLOUDFLARE_PAGES_PROJECT` existe, e o GitHub Pages vira só o redirecionamento
   (`scripts/pages-redirect.mjs`). Cadastrar o `oauth.html` novo no cliente do WCL.
3. **API:** `functions/api/[[route]].ts` chama `functions/lib/api.ts` com as rotas da tabela, os
   armazenamentos em `functions/lib/stores.ts` (D1, R2 ou KV), o esquema do D1 em
   `functions/schema.sql` e testes no vitest com o D1 e o R2 em memória (`functions/lib/api.test.ts`).
4. **Visitante:** modo `?g=` em `backend.ts` (`viewerGuild`) e `src/lib/guildView.ts`, o selo da
   guilda (`GuildBadge`), os estados de erro e o `history_trends` sob demanda.
5. **Publicar no site e no app:** `src/lib/guild.ts` (`publishNight`) e o painel no Header
   (`src/components/GuildPublish.tsx`).
6. **Sessão no app:** `src-tauri/src/guild.rs` com o comando `guild_session`, registrado em `lib.rs`,
   e o site na CSP do `tauri.conf.json`. O `share_gist.rs` continua com o GitHub Pages, que
   redireciona.
7. **Configurações → Guilda:** link, chave nova e noites publicadas
   (`src/components/settings/GuildForm.tsx`).
8. **Docs:** APP-MAP (seção nova 3.25), CONTRIBUTING (deploy e variáveis), README nas duas
   línguas.

### Verification Plan

- **API:** testes da Function para cada rota: sem sessão (mesmo com a chave do link), sessão de outra guilda e não membro recusados;
  noite pela metade sem commit não aparece; apagar por quem não publicou é recusado.
- **Sessão:** com as chaves de teste do WCL (`samples/wcl-credentials.env`), abrir a sessão e conferir
  as guildas e o rank devolvidos.
- **Ponta a ponta:** num deploy de teste (`<branch>.wipe-cause.pages.dev`), publicar a noite de
  27/10 pelo app e pelo site, abrir o link numa janela anônima, entrar com uma conta da guilda no Warcraft Logs e conferir lista, resumo, um pull,
  replay completo e Evolução, com o console sem erros.
- **CPU e tamanho:** medir no painel do Cloudflare o tempo de CPU das rotas (deve ficar bem abaixo de
  10 ms) e o tamanho de uma noite de 29 pulls publicada.
- **Redirecionamento:** abrir um link antigo do GitHub Pages com `?v=` e com `?g=` e cair no endereço
  novo com a busca e o hash intactos.
- **Textos:** conferir as telas novas em pt-BR e em inglês.
