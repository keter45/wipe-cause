# Armazenamento compacto das análises e replays da guilda

* **Author:** @keter45
* **Status:** Approved
* **Date:** 2026-12-14. Veio do pedido do desenvolvedor: o armazenamento grátis da guilda no Cloudflare
  (KV de 1 GB) teve mais da metade consumida por um único tier de uma guilda, e o objetivo é
  transformar a análise e os replays em um formato compacto ("código" binário + Zstd) que o
  navegador do visitante descompacta no próprio PC. Aprovado em 2026-12-14 com as propostas das
  Open Questions (manter `pull.tracks` compactado com RDP 0,25 yd no `report` e Zstd nível 12 no
  `report` / nível 9 nos replays).

Convenção: títulos do template em inglês; o resto, em português. Complementa
[guild-share.md](guild-share.md) e [guild-live-publish.md](guild-live-publish.md).

## Overview

Hoje cada noite publicada para a guilda sobe como JSON arredondado + `gzip` (`src/lib/guild.ts`),
ocupando cerca de **8 a 15 MB por noite** (~60% nos replays completos `p/<pull>` e ~40% na análise
`report`). Em um tier completo de uma única guilda (65 noites), isso ultrapassa **500 MB** — mais
da metade do plano grátis de 1 GB do Cloudflare KV.

Com esta mudança, a análise (`report`) e os replays completos (`p/<pull>`) publicados para a guilda
passam a ser serializados em um **formato binário colunar e deduplicado (`WCR1` / `WCP1`)**,
comprimido com **Zstandard (Zstd)** no PC de quem publica e descompactado/reconstruído no próprio
navegador do visitante.

O servidor no Cloudflare (Pages Functions) continua sem abrir nem descomprimir os arquivos (CPU
próxima de zero). A leitura detecta automaticamente pelos magic bytes se o blob salvo é `gzip`
antigo ou `Zstd` novo — mantendo **100% de compatibilidade** com todas as noites já publicadas, sem
migração de banco de dados.

Medido em round-trip real nas noites da guilda (`02/12 · The Coiled Altar Mythic +1`, 16 pulls; e
`09/11 · Ula'tek Mythic`, 31 pulls), o formato reduz o armazenamento em **~3,5× a 3,8×** (~72–74%
menor) e deixa a abertura no navegador **3× a 10× mais rápida** (evita o `JSON.parse()` de dezenas
de MB de texto).

## The Problem

Medição feita em 2026-12-14 no histórico real do app (`65 noites` = `244,5 MB` só de `report.json.gz`,
ultrapassando `500 MB` somando os replays completos):

### Onde está o peso hoje (`02/12`, 16 pulls — **8,32 MB** em JSON + gzip)

| Parte | Peso atual (gzip) | Maiores vilões medidos |
| :--- | :---: | :--- |
| **16 Replays (`p/*.json.gz`)** | **5,10 MB (61%)** | `fight.events` (1,83 MB, 36%), `fight.hp` (1,32 MB, 26%), `done`/`healIn`/`healed` (1,02 MB, 20%), `tracks` (613 KB, 12%) — 4 campos somam **93,7%** do replay |
| **Análise (`report.json.gz`)** | **3,22 MB (39%)** | `players.rotation` (963 KB — `buffs` + textos estáticos da spec repetidos por pull), `deaths.recap` (404 KB — 82,5% em mortes `ignored`), `pull.tracks` (353 KB), `players.casts` (229 KB), `damageByTarget` (196 KB), `players.setup` (178 KB — 87–90% duplicado entre pulls) |

Na noite de **31 pulls** (`09/11 · Ula'tek Mythic`), só o `report.json.gz` tem **5,22 MB** (`players.rotation` = 1,42 MB, `deaths.recap` = 1,19 MB, `pull.tracks` = 418 KB, `setup` = 376 KB, `damageByTarget` = 316 KB).

Quatro limitações estruturais explicam por que JSON + `gzip` desperdiça tanto espaço:

1. **Janela de 32 KB do `gzip`:** um `report` de 16–31 pulls tem 16–31 MB de JSON aberto; repetições
   entre pulls (`setup.items`/`talents`/`stats`, guias e prioridades de `rotation`, textos `tip` em
   pt/en) ficam fora da janela e não são deduplicadas.
2. **Tuplas em texto ASCII absoluto (row-major):** coordenadas de posição (`tracks.xy`), timestamps
   monotônicos (`events`, `hp`, `casts`, `rotation.buffs`), IDs de spell de 6 dígitos e `65535`
   (`NO_UNIT`) são repetidos em texto sem deltas nem layout colunar.
3. **Alta entropia de dígitos invisíveis na UI:** valores de dano/cura como `487392` ou `132525`
   aparecem na tela como `487k` / `133k`, mas os dígitos finais aleatórios impedem boa compressão.
4. **Excesso de granularidade e redundância no modo "Só para ver":**
   - `fight.hp` grava ~4,6 amostras/s por player (~46k pontos num pull de 8 min) para variações de 1%.
   - `fight.events` grava todo micro-tick de dano (43% dos eventos são hits < 2% do HP), enquanto
     curas já filtram `< 2%` em `crates/wipe-core/src/fight.rs` (`HEAL_MIN_PCT = 2`).
   - `deaths.recap` guarda 15 s de eventos até para mortes marcadas como `ignored: true` (pós-wipe-call),
     que respondem por 82,5% das linhas de recap.
   - `replayPart` ainda repete campos que o `report` já possui (`arena`, `bosses`, `bossHpTimeline`,
     `phaseMarks`, `wipeCall`, `raidSeries`, `castMs`, `unitLooks`, `trigger`, etc.).

## Goals

1. **Reduzir o tamanho total por noite em pelo menos 3× (~70%+ de economia)** no Cloudflare, levando
   um tier inteiro de ~500 MB para **~130–145 MB**.
2. **Descompactação rápida no navegador do visitante:** abrir a noite em < 80 ms e 1 replay em < 10 ms
   no PC (tão rápido ou mais rápido que o `gzip` + `JSON.parse` atual), com **0 ms extras** de CPU
   de descompressão no Cloudflare Worker.
3. **Compatibilidade total com noites antigas:** noites já salvas em `.json.gz` continuam abrindo
   normalmente sem precisar apagar nem migrar o banco D1 ou o KV/R2.
4. **Bundle mínimo para o visitante casual:** quem só abre o link da guilda carrega apenas um decoder
   Zstd minúsculo (~3 KB gzip, JS puro); o compressor WASM só é carregado sob demanda por quem publica.
5. **Mesmo código no desktop (Tauri) e no site (Web):** codec unificado em TypeScript, sem quebrar o
   cross-compile de `crates/wipe-wasm` nem o CI.

## Non-Goals

- Mudar o formato do histórico local do desktop (`%APPDATA%\gg.wipecause.app\history/*.json.gz`) ou
  do IndexedDB local do site (`src/web/history.ts`). O escopo desta mudança é exclusivamente o
  armazenamento publicado para a guilda no Cloudflare.
- Migrar automaticamente noites antigas já salvas no Cloudflare (quem quiser liberar espaço das
  antigas republica manualmente pelo botão existente).
- Trocar o KV pelo R2 no `wrangler.toml` (o suporte já existe em `functions/lib/stores.ts` e continua
  sendo uma configuração independente do desenvolvedor).
- Reconstruir análises a partir da API do Warcraft Logs no navegador do visitante (exigiria login,
  gastaria pontos da API e não cobriria logs locais).

## Open Questions

1. **Manter `pull.tracks` compactado no `report` ou omiti-lo quando o pull tem replay publicado?**
   - *Medição:* com RDP 0,25 yd + delta + Zstd, `pull.tracks` cai de `353–418 KB` para **~130–150 KB**
     na noite inteira (~6% do total).
   - *Proposta:* **manter `pull.tracks` compactado no `report`**. Os mini-replays das abas Mortes,
     Mecânicas e Solo continuam instantâneos (sem disparar download do replay completo ao expandir uma
     morte) e não exige nenhuma alteração nos componentes de UI (`DeathList`, `MechanicsView`,
     `PullView`, `SoloPullView`).
   - *Alternativa:* omitir `pull.tracks` do `report` para ganhar mais ~140 KB/noite e carregar o replay
     completo sob demanda ao expandir um mini-replay.
2. **Nível de compressão Zstd ao publicar:**
   - *Medição:* nível 9 comprime 16 replays + report em **~250 ms**; nível 15 leva **~700 ms** e ganha
     mais ~4–5% no `report` (~2–3% nos replays).
   - *Proposta:* **nível 12** no `report` (enviado 1× por noite) e **nível 9** em cada replay
     (enviado pull a pull no ao vivo — < 20 ms por pull).

## Critical User Journeys

### CUJ 1: visitante abre uma noite nova (formato compacto)

1. Abre `https://wipe-cause.pages.dev/?g=<guilda>#k=<chave>`.
2. O site pede `history_load` → a API devolve o blob Zstd (`application/octet-stream`, header
   `x-wipe-codec: zstd-v1`).
3. O navegador descomprime com `fzstd` e decodifica `WCR1` → `LogReport` em ~25–50 ms no PC do usuário.
4. O visitante navega no resumo, pulls, mortes (mortes consideradas têm recap completo; mortes
   ignoradas pós-wipe mostram os dados da morte sem o recap de 15 s) e abre a aba Replay.
5. `fight_replay` baixa ~60–120 KB em Zstd, descomprime e decodifica `WCP1` → `Partial<Pull>` em
   ~2–5 ms, e mescla com o pull do `report` via `withReplay()`.

### CUJ 2: visitante abre uma noite antiga (já publicada antes desta versão)

1. Seleciona na lateral uma noite publicada em versão anterior (salva em JSON + `gzip`).
2. A API lê os 2 primeiros bytes (`0x1f 0x8b`) e devolve com `content-type: application/json` e
   `content-encoding: gzip`, exatamente como antes.
3. O cliente vê `content-type: application/json` e lê com `r.json()`, sem nenhuma diferença visual.

### CUJ 3: líder publica noite (manual, em lote ou ao vivo)

1. Ao publicar, o app (ou site) carrega o compressor Zstd WASM sob demanda (lazy import, cacheado na
   sessão), codifica o `report` em `WCR1` + Zstd e cada replay em `WCP1` + Zstd, e envia pelos
   mesmos `PUT /api/g/<guild>/blob`.
2. Em Configurações → Guilda, o espaço usado mostrado na barra de cota passa a refletir o tamanho
   compactado (~2,2–2,4 MB por noite de 16 pulls em vez de ~8,3 MB).
3. Republicar uma noite antiga sobrescreve os mesmos blobs no KV/R2 no formato novo e libera ~70% do
   espaço imediatamente.

## Technical Plan

### 1. Empacotamento Zstd (`src/lib/guildZstd.ts`)

| Operação | Biblioteca | Tamanho no bundle | Onde roda |
| :--- | :--- | :---: | :--- |
| **Descompactar** (visitante e testes) | `fzstd` (JS puro) | ~3 KB gzip | Sempre disponível no site e nos testes (síncrono, sem init WASM) |
| **Compactar** (apenas quem publica) | `@bokuweb/zstd-wasm` (WASM) | Carregado sob demanda (`await import(...)`) | Apenas ao publicar para a guilda (site e app desktop) |

No app desktop (Tauri), a CSP em `src-tauri/tauri.conf.json` ganha `script-src 'self' 'wasm-unsafe-eval'`
para permitir `WebAssembly.instantiate` do compressor Zstd no WebView2 (sem afrouxar `unsafe-eval`
para JS).

### 2. Formato binário (`src/lib/guildCodec.ts`)

Dois formatos versionados com magic header de 4 bytes (facilitando evoluções futuras sem quebrar
leitura):

- **Inteiros:** unsigned LEB128 (`varint`) e ZigZag + LEB128 (`svarint`) para deltas com sinal.
- **Float compacto de 10 bits (`encodeAmt10Value`/`decodeAmt10Value`):** 5 bits de expoente + 5 bits de mantissa implícita
  (precisão relativa ≤ 1,6%, exato de 0 a 31, cobre até ~`6 × 10^10`), gravado em dois vetores
  separados `[hi: 1 byte/item]` + `[lo: 2 bits empacotados/item]` para maximizar compressão do Zstd.
- **Simplificação de trajetórias (`tracks`):** Ramer-Douglas-Peucker paramétrico no tempo (mesma
  interpolação linear que o replay usa) com tolerância de **0,25 jarda** (`2.5` décimos de jarda).
  Indices, X e Y vão separados em colunas com deltas (`varint` / `svarint`). Ao decodificar, os
  pontos intermediários são reconstruídos por interpolação linear no `xy` original.

#### Formato do Replay — `WCP1`

1. **Remoção de campos já presentes no `report`:** além de `IN_REPORT` (`players`, `deaths`,
   `mechanics`, `enemySpells`, `enemyHits`), remove também `arena`, `bosses`, `bossHpTimeline`,
   `phaseMarks`, `wipeCall`, `raidSeries`, `castMs`, `unitLooks`, `trigger`, `encounterName`,
   `difficultyName`, `startLocal`. O `withReplay(pull, part)` recompõe tudo a partir do `pull` do
   `report`.
2. **`tracks`:** codificado com RDP 0,25 yd + deltas colunares.
3. **`fight`:**
   - Tabelas `players`, `sources` e `spells` (**ordenada por frequência decrescente**, para que os
     128 spells mais frequentes ocupem 1 byte no varint).
   - **`events` (colunar):**
     - Filtra apenas `EV.damage` (`kind === 0`) **não-mecânica** (`!ruleSpells[spellId]`) com
       `amount < 2%` da vida máxima mediana da raide (calculada a partir de `deaths[].stats.maxHp`,
       ou sem filtro se desconhecida). Todo dano de mecânica do boss (`ruleSpells`), curas, casts,
       interrupts, dispels e ressurreições são preservados 100% — mantendo intactos `vacatedAreas`,
       `vanishedAreas` e `idleAxegrinders` em `src/lib/fight.ts`.
     - Colunas separadas: `dt` (passos de `50 ms`), `kind` (`u8`), `player` (`varint`), `spellIdx`
       (`varint`), `other` (`NO_UNIT=65535 → 0`, senão `idx+1`), `amt10` para dano/cura, `svarint`
       exato para `interrupt`/`dispel` (onde o campo guarda um `spellId`), omitido para `cast`.
   - **`hp` (grade fixa de `250 ms`):** alinhada ao `STEP_MS` do mapa. Para cada player, grava apenas
     o delta de HP% a cada 250 ms (`svarint`), sem timestamps. Na decodificação, emite `[t, hp]` apenas
     nos ticks onde houve mudança (e no início/fim), reduzindo o array em memória e preservando o
     instante exato da morte via `deaths[].t`.
   - **`done`, `healed`, `healIn` (buckets de `2 s`, colunar):** agrupa as somas por segundo em
     janelas de 2 s (compatível com `meterAt` em `src/lib/fight.ts`, que soma cumulativamente até
     `sec`), com colunas separadas (`dSec`, `player`, `source` em `done`; `dSec`, `player` em
     `healed` e `healIn`) e valores em `amt10`.
   - **`auras`, `stacks`, `bosses`, `adds`:** colunares com deltas de tempo (`50 ms`), duração
     (`end - start`) e deltas de HP (bosses/adds).
   - **Restante pequeno** (`ruleSpells`, `zones`, `cc`, `gateways` + demais campos de `Pull` como
     `ground`, `casts`, `orbs`, `unitAuras`, `pickups`, `soaks`, `blasts`, `pools`, `areas`): JSON
     com `roundNumbers` embutido no fim do buffer (comprimido junto pelo Zstd).

#### Pack de replays da noite — `WCK1` (anti-bloqueio no mass upload)

O plano grátis do Cloudflare KV permite **1.000 gravações (`PUT`/`DELETE`) por dia** e até **25 MiB
por chave**. Antes, publicar uma noite de 20–30 pulls fazia 21–31 `PUT`s separados (estourando a
cota diária em ~30–40 noites no mass upload) em 3 workers paralelos sem retry.

Com o formato compacto `WCP1` + Zstd, todos os replays de uma noite inteira cabem em ~1–2 MB. Ao
publicar uma noite completa (2 ou mais replays novos, até `MAX_REPLAY_PACK_BYTES = 20 MiB`),
`publishNight` empacota todos os replays em um único blob `part = 'replays'` (`WCK1`: magic + índice
`[pullName, byteLength]` + payloads Zstd concatenados):

- **Apenas 2 gravações KV por noite** (`report` + `replays`), permitindo ~500 noites/dia no plano grátis.
- **0 requests extras ao trocar de pull:** o visitante baixa o pack uma vez por noite (`fight_replays`,
  header `x-wipe-codec: pack-v1`), indexa zero-copy com `indexReplayPack` e descomprime só o pull aberto.
- **Modo ao vivo e noites antigas preservados:** pulls incrementais do ao vivo (1 pull por vez) seguem
  usando `p/<pull>` com `keepPack: true`, e noites antigas sem pack continuam lendo `fight_replay`.
- **Retry com backoff e ritmo controlado:** `api()` faz até 3 retries com backoff exponencial (respeitando
  `Retry-After`) em `429` transitório, `502`/`503`/`504` e falhas de rede — sem repetir quando o
  servidor sinaliza limite diário do KV (`daily: true`). Os blobs sobem em sequência (com pausa de
  150 ms quando há > 2 arquivos) e `GuildBulkPublish` aguarda 400 ms entre noites.

#### Formato da Análise — `WCR1`

1. **Pools globais da noite:** `strPool` (strings) e `jsonPool` (objetos deduplicados via
   `JSON.stringify(o, roundNumbers)`).
2. **Deduplicação no `jsonPool`:**
   - `player.setup`: `items`, `talents`, `stats` deduplicados na noite inteira; `auras` como tuplas
     `[spellId, nameIdx, sourceIdx]`.
   - `player.rotation`: `keyPoints`, `prioritySt`, `priorityAoe`, `sources`, `opener.expected`, e
     `findings[].title` / `findings[].tip`.
   - `pull.mechanics`: `tip`.
3. **Seções binárias colunares:**
   - `pull.tracks`: RDP 0,25 yd + deltas (mantido no `report`, ver Open Question 1).
   - `rotation.buffs`: delta de `start` + duração `end - start`, nome via `strPool`.
   - `player.casts`: delta de `times`, nome via `strPool`.
   - `player.damageByTarget`: esparso (somente segundos ≠ 0, delta de índice) + `amt10`, alvo via
     `strPool`.
   - `deaths.recap`:
     - Mortes com `ignored === true` vão com `recap: []` (o resumo da morte, golpe final, debuffs e
       recursos continuam intactos).
     - Mortes consideradas vão em formato colunar: `dt`, `kind` (`u8`), `spellId`, `spellName`
       (`strPool`), `source` (`strPool`), `amount`/`overkill`/`absorbed` (`amt10`), `hpPct` em passos
       de 0,5% (`u8`, `255 = null`), `mechanic` (`strPool`).
4. **Esqueleto restante:** JSON arredondado (`roundNumbers`) referenciando os índices das pools e
   seções binárias, tudo comprimido em um único frame Zstd.

### 3. Protocolo da API (`functions/lib/api.ts`)

Nenhuma alteração no schema D1 (`functions/schema.sql`) nem nos nomes das chaves do KV/R2
(`g/<guild>/n/<night>/<part>.json.gz` permanece igual, evitando arquivos órfãos na republicação e
mantendo `dropNight`/`head`/`keep` inalterados).

Na entrega de blobs em `invoke()` (`history_load`, `guild_trend`, `fight_replay`):

- Uma função auxiliar `serveBlob(body, cache)` inspeciona os primeiros 4 bytes do `ArrayBuffer` ou do
  primeiro chunk do `ReadableStream` (remontando um `ReadableStream` que reemite o primeiro chunk e
  encaminha o restante — custo < 0,1 ms de CPU, sem carregar o blob inteiro na memória):
  - Começa com `0x28 0xb5 0x2f 0xfd` (**Zstd**): responde com `content-type: application/octet-stream`,
    `x-wipe-codec: zstd-v1`, `cache-control: private, no-cache`, `encodeBody: 'manual'`.
  - Começa com `0x57 0x43 0x4b 0x31` (`WCK1`, **pack de replays**): responde com `content-type:
    application/octet-stream`, `x-wipe-codec: pack-v1`, `cache-control: private, no-cache`,
    `encodeBody: 'manual'`.
  - Qualquer outro (incluindo `0x1f 0x8b` **gzip** legado): responde como hoje (`content-type:
    application/json`, `content-encoding: gzip`, `encodeBody: 'manual'`).
- Em `invoke()`: adiciona `fight_replays` (`part = 'replays'`). Em `commit` e `dropNight`: reutiliza
  uma única query D1 `env.DB.nights(guild)` e evita `head`/`delete` em chaves KV que não existem. Erros
  de limite diário do KV retornam `429` com `{ error: 'limit', daily: true }`.
- Em `CORS`: adiciona `access-control-expose-headers: x-wipe-codec` (caso o site acesse de outra
  origem em dev/GitHub Pages).

No cliente (`src/lib/guild.ts` e `src/lib/guildView.ts`):

- `api()` (em `src/lib/guild.ts`, com opção `decode`): se a resposta trouxer
  `x-wipe-codec: zstd-v1` (ou `content-type: application/octet-stream`), lê `r.arrayBuffer()`,
  descomprime com `fzstd` e decodifica com `decodeReport` / `decodeReplay`. Caso contrário, mantém
  `r.json()` (noites antigas).
- `publishNight` passa a gravar `report` com `encodeReport` + `compressZstd(..., 12)` e cada replay
  com `encodeReplay` + `compressZstd(..., 9)`.

### 4. Resultados medidos (2026-12-14)

Medição real com o código de produção (`src/lib/guildCodec.ts` + `@bokuweb/zstd-wasm` na compressão
+ `fzstd` em JS puro na descompressão) sobre as noites reais da guilda:

| Cenário | Hoje (JSON + gzip) | Novo (`WCR1`/`WCP1` + Zstd) | Redução | Decode no cliente (`fzstd` + decode) |
| :--- | :---: | :---: | :---: | :---: |
| **16 Replays** (`02/12`, Coiled Altar Mythic, nível 9) | 5,10 MB | **1,23 MB** | **4,15×** (-76%) | **4,5 ms** média (12,5 ms no pull de 501 s) vs 10,2 / 66 ms hoje |
| **Report 16 pulls** (`02/12`, nível 12, com `pull.tracks` RDP) | 3,22 MB | **1,24 MB** | **2,60×** (-61%) | **91,9 ms** vs 122 ms hoje |
| **Noite completa 16 pulls** | **8,32 MB** | **2,47 MB** | **3,36×** (-70%) | **~96 ms** total (encode 16 replays + report: 601 ms) |
| **Report 31 pulls** (`09/11`, Ula'tek Mythic, nível 12) | 5,22 MB | **1,58 MB** | **3,30×** (-70%) | **101,5 ms** vs 266 ms hoje |

## Alternatives Considered

| Alternativa | Por que não foi escolhida |
| :--- | :--- |
| **Manter `gzip` nativo por cima do binário** | Zero dependência externa, mas perde ~300–350 KB no `report` por causa da janela de 32 KB do `gzip` (noite de 16 pulls fica em ~2,75 MB vs ~2,33 MB com Zstd). O desenvolvedor optou pelo máximo de compressão com Zstd. |
| **Brotli (`Content-Encoding: br`)** | Excelente taxa, mas o encoder Brotli em WASM no nível alto (q=9–11) é bem mais lento para publicar que Zstd e exige biblioteca pesada de compressão no cliente. |
| **Zstd em Rust (`crates/wipe-core` + `crates/wipe-wasm`)** | A crate oficial `zstd` depende de C (`zstd-sys`), dificultando cross-compile para `wasm32-unknown-unknown` no Windows e no CI; além disso, exige manter dois caminhos (Rust no app, WASM no site). Com `fzstd` + `@bokuweb/zstd-wasm`, o codec fica 100% em TypeScript e funciona igual nos dois ambientes. |
| **100% Lossless (Nível A)** | Reduz apenas ~1,95× (~4,27 MB na noite de 16 pulls) porque os dígitos finais aleatórios de dano/cura e o excesso de ticks de HP/eventos mantêm alta entropia. |
| **Omitir `pull.tracks` do `report` e carregar do replay sob demanda** | Economizaria mais ~140 KB/noite, mas exigiria alterar `DeathList`, `MechanicsView`, `PullView` e `SoloPullView` para carregamento assíncrono nos mini-replays e quebraria mini-replays de pulls cujo replay completo falhou. Mantida como Open Question 1. |
| **Salvar apenas o código do WCL e reanalisar no navegador** | Ocuparia ~1 KB, mas quebra os objetivos de [guild-share.md](guild-share.md): exige login WCL do visitante casual, demora ~2 min por noite e não cobre logs locais. |

## Non-Functional Requirements

- **Armazenamento:** um tier de ~65 noites (~500 MB hoje) cai para **~130–145 MB** no KV (ou ~1,4% de
  um bucket R2 de 10 GB).
- **CPU no Cloudflare:** < 0,5 ms por requisição (apenas inspeção dos 4 primeiros bytes do stream;
  zero compressão/descompressão no Worker, mantendo folga larga abaixo do limite de 10 ms).
- **Desempenho no cliente:**
  - Abrir noite: < 80 ms no PC (vs 120–265 ms hoje) + ~3,5× menos bytes na rede.
  - Abrir replay: < 10 ms no PC (vs 10–66 ms hoje) + ~4,4× menos bytes na rede.
  - Publicar no ao vivo (1 pull): < 50 ms para codificar e comprimir.
- **Compatibilidade retroativa:** 100% das noites já publicadas em `.json.gz` continuam abrindo sem
  alteração; nenhuma migração de D1 ou KV/R2 é necessária.
- **Tamanho do bundle para o visitante:** +~3 KB gzip (`fzstd`). O WASM de compressão (`@bokuweb/zstd-wasm`)
  só é baixado via dynamic `import()` quando o usuário publica.
- **Fidelidade visual:**
  - Trajetórias com erro máximo de 0,25 yd (imperceptível na escala do mapa).
  - Valores de dano/cura no replay e `damageByTarget` com erro relativo ≤ 1,6% (imperceptível em `487k`/`1.2M`).
  - HP da raid frame atualizado a cada 250 ms (alinhado ao passo do mapa), com morte exata via `deaths[].t`.
  - Dano de todas as mecânicas do boss (`ruleSpells`) 100% preservado no feed e nos overlays de área.

## Detailed Implementation Plan

1. **Dependências e CSP:**
   - Instalar `fzstd` e `@bokuweb/zstd-wasm` em `package.json`.
   - Adicionar `script-src 'self' 'wasm-unsafe-eval'` na CSP de `src-tauri/tauri.conf.json`.
2. **Wrapper Zstd (`src/lib/guildZstd.ts`):**
   - `decompressZstd(bytes: Uint8Array): Uint8Array` usando `fzstd` (síncrono, bundle mínimo).
   - `compressZstd(bytes: Uint8Array, level: number): Promise<Uint8Array>` com lazy `import('@bokuweb/zstd-wasm')`
     (cacheando `init()` em uma promise única, testado diretamente no Vitest).
3. **Codec binário (`src/lib/guildCodec.ts` + `src/lib/guildCodec.test.ts`):**
   - `encodeReport(report: LogReport): Uint8Array` / `decodeReport(buf: Uint8Array): LogReport` (`WCR1`).
   - `encodeReplay(fight: Pull, maxHpRef?: number): Uint8Array` / `decodeReplay(buf: Uint8Array): Partial<Pull>` (`WCP1`).
   - Utilitários exportados e testados: `BinWriter`/`BinReader`, `encodeAmt10Value`/`decodeAmt10Value`, `rdpSimplify`/`rdpReconstruct`.
4. **API Cloudflare (`functions/lib/api.ts` + `functions/lib/api.test.ts`):**
   - Implementar `serveBlob(body, cache)` que espia os 4 primeiros bytes (suportando `ArrayBuffer` e
     `ReadableStream` sem consumir o resto) e devolve headers de `zstd-v1` ou `gzip` legado.
   - Expor `x-wipe-codec` em `CORS`.
   - Testes em `functions/lib/api.test.ts`: blob gzip antigo devolve `content-encoding: gzip` + JSON;
     blob Zstd novo devolve `application/octet-stream` + `x-wipe-codec: zstd-v1` com os bytes intactos;
     republicar uma noite antiga com Zstd substitui corretamente e recalcula o tamanho.
5. **Publicação e leitura (`src/lib/guild.ts`, `src/lib/guildView.ts`, `src/lib/guild.test.ts`):**
   - `publishNight` passa a enviar `report` (`WCR1` + Zstd nível 12) e cada `p/<pull>` (`WCP1` +
     Zstd nível 9), passando a vida máxima mediana da raide para o filtro de 2% de micro-dano.
   - `api()` / `guildViewInvoke` detectam `x-wipe-codec: zstd-v1` (ou `application/octet-stream`) e
     descomprimem + decodificam `WCR1` / `WCP1` automaticamente, mantendo o caminho JSON para noites
     antigas.
6. **Documentação:**
   - Atualizar `docs/APP-MAP.pt-BR.md` e `docs/designs/guild-share.md` (nota sobre o formato compacto).
   - Atualizar este design e `docs/designs/SITEMAP.md` para `Implemented` no último commit antes do merge.

### Verification Plan

- **Testes unitários (`npm test`):**
  - Round-trip de `encodeReport`/`decodeReport` e `encodeReplay`/`decodeReplay` (verificando campos
    preservados, limites de erro de `encodeAmt10Value`/`decodeAmt10Value` ≤ 1,6% e RDP ≤ 0,26 yd
    após arredondamento inteiro em décimos de jarda, preservação de 100% dos eventos em
    `ruleSpells`, `interrupt`, `dispel`, `resurrect` e `cast`, e ausência de `recap` em mortes
    `ignored: true`).
  - Round-trip real com Zstd (`compressZstd` → `decompressZstd`).
  - Testes da Pages Function (`functions/lib/api.test.ts`) cobrindo leitura mista de blobs `gzip`
    legados e blobs `Zstd` novos (tanto `ArrayBuffer` quanto `ReadableStream`).
- **Build & Typecheck:** `npm run typecheck`, `npm run build` e `npm run build:web` (verificando que
  o bundle principal do visitante não inclui o WASM do compressor — chunk separado carregado só no
  lazy import).
- **Verificação ponta a ponta (local com `wrangler pages dev` ou preview no Cloudflare):**
  - Publicar uma noite real (pelo site e pelo app desktop Tauri — validando a CSP `'wasm-unsafe-eval'`).
  - Abrir `?g=<guilda>#k=<chave>` em aba anônima e conferir: resumo da noite, resumo do boss, pull,
    mortes (considerada com recap + mini-replay; ignorada sem quebra), mecânicas, aba Replay completo
    (mapa, raid frames HP, medidores, feed lateral, overlays de áreas/orbs/ondas) e Evolução.
  - Abrir uma noite antiga (ainda em `.json.gz`) na mesma sessão e confirmar compatibilidade total.
- **Links de docs:** `npm run docs:links` saindo com 0.
