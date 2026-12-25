# Designs

Índice dos design docs do wipe-cause. Cada design novo ganha uma linha em
"Designs", com a coluna Status mantida à mão. O projeto não usa mais o EGM
desde 2026-11-20: os designs são escritos à mão, pelo template abaixo.
Quando usar o fluxo: seção "Fluxo de feature" do
[guia de contribuição](../CONTRIBUTING.pt-BR.md#fluxo-de-feature).

## Designs

| Link | Status | Data | Autor | Componentes | Descrição |
| :--- | :----- | :--- | :---- | :---------- | :-------- |
| [egm-adoption.md](egm-adoption.md) | Implemented | 2026-10-26 | @keter45 | `docs/`, `CLAUDE.md`, `.claude/skills/`, `scripts/` | Regras do projeto e auditoria dos docs (o fluxo EGM saiu em 2026-11-20) |
| [gloombomb-assignment.md](gloombomb-assignment.md) | Implemented | 2026-10-27 | @keter45 | `crates/wipe-core`, `encounters/`, `data/defensives.json`, `scripts/replay-check.mjs` | Atribuição por posição: quem da Gloombomb não chegou ao add |
| [heal-cd-note.md](heal-cd-note.md) | Implemented | 2026-10-27 | @keter45 | `src/`, `data/heal-cooldowns.json`, `crates/wipe-core` | Note de CDs de cura: timing, uso, momentos sem CD e note sugerida |
| [heal-cd-timeline.md](heal-cd-timeline.md) | Implemented | 2026-11-03 | @keter45 | `src/` | Timeline dos CDs de cura: buracos na cura e CDs que renderam pouco |
| [replay-unit-exit.md](replay-unit-exit.md) | Implemented | 2026-11-09 | @keter45 | `crates/wipe-core`, `encounters/`, `scripts/replay-check.mjs`, `docs/replay-methods.md` | Saída do replay para unidade sem UNIT_DIED: última linha do log ou aura de quem pegou (ovos do Ula'tek) |
| [replay-cast-waves.md](replay-cast-waves.md) | Implemented | 2026-11-12 | @keter45 | `crates/wipe-core`, `src/`, `encounters/`, `scripts/replay-check.mjs`, `docs/replay-methods.md` | Ondas do replay disparadas por cast de NPC, na direção dos acertos (caudas do Ula'tek) |
| [boss-new.md](boss-new.md) | Implemented | 2026-11-20 | @keter45 | `scripts/`, `crates/wipe-core`, `encounters/`, `data/arenas.json`, `.claude/skills/` | Boss novo num comando: coleta do Journal/BigWigs/WCL, rascunho da regra, `wipe-cli probe`, forma medida no `replay:check`, `history` por data |
| [tier-review.md](tier-review.md) | Implemented | 2026-12-01 | @keter45 | `src/`, `src-tauri/`, `src/web/` | Resumo do tier: tempo do tier pelo WCL, colocação e pulls contra o realm pelo Raider.IO, faixa típica pelo progstats.io, cartão curto por boss com estrela e meme |
| [web-logs-folder.md](web-logs-folder.md) | Implemented | 2026-12-10 | @keter45 | `src/web/`, `crates/wipe-wasm`, `src/components/` | Pasta de logs no site: escolher a pasta Logs uma vez, a lista de noites como no app e o ao vivo com a aba aberta (Chrome/Edge) |
| [tier-share.md](tier-share.md) | Implemented | 2026-12-01 | @keter45 | `src/` | Compartilhar o Resumo do tier: cartões por seção (resumo e completo), vídeo WebP dos cartões e a tela Tier no link de visualização (#tier) |
| [tier-titles.md](tier-titles.md) | Implemented | 2026-12-01 | @keter45 | `src/` | Títulos do tier: um título para cada jogador da prog, escolhido pelo número em que mais se destaca, sem repetir |
| [web-clip-arena.md](web-clip-arena.md) | Implemented | 2026-12-08 | @keter45 | `public/arenas/`, `data/arenas.json`, `scripts/`, `src/`, `src-tauri/` | Imagens das arenas no projeto, gravadas pelo `arena-fit --write` do fluxo do boss: arena no clipe da web, replay sem depender do raidplan e crédito ao RaidPlan.io |
| [guild-share.md](guild-share.md) | Implemented | 2026-12-09 | @keter45 | `functions/`, `src/`, `src/web/`, `src-tauri/`, `.github/workflows/` | Análises da guilda no site: publicar a noite com os replays no Cloudflare (Pages, R2, D1), link da guilda com chave para o casual e login do WCL para membro e para publicar |
| [page-share.md](page-share.md) | Implemented | 2026-12-09 | @keter45 | `src/` | Compartilhar a noite e o boss como a própria página: cartões marcados ou a página inteira, e hits de cada um como "81× · 14/14" |
| [guild-live-publish.md](guild-live-publish.md) | Implemented | 2026-12-10 | @keter45 | `functions/`, `src/` | Publicar para a guilda sozinho no ao vivo, um pull por vez; botão Guilda só nas noites passadas e no conflito de duas pessoas na mesma noite |
| [web-first-run.md](web-first-run.md) | Implemented | 2026-12-09 | @keter45 | `src/components/`, `src/web/`, `src/lib/` | Primeira visita no site: o essencial em 3 passos (combat log no jogo, pasta Logs e Warcraft Logs), o opcional numa linha, e uma linha de status depois de pronto |
| [guild-compact-storage.md](guild-compact-storage.md) | Approved | 2026-12-14 | @keter45 | `src/lib/`, `functions/`, `src-tauri/` | Armazenamento compacto da guilda: formato binário colunar e deduplicado (`WCR1`/`WCP1`) com Zstd descompactado no navegador (~3,6× menor e 3–10× mais rápido) |
| [mechanic-customization.md](mechanic-customization.md) | Implemented | 2026-12-16 | @keter45 | `src/`, `crates/wipe-core`, `encounters/`, `scripts/boss-new.mjs` | Mecânicas do jeito da guilda: cinco níveis (Causa, Grave, Leve, Só dados, Escondida) que valem na hora e no histórico, apelido por mecânica e tela Mecânicas do boss |
| [raid-tiers.md](raid-tiers.md) | Implemented | 2026-12-19 | @keter45 | `data/raids.json`, `src/`, `scripts/`, `encounters/` | Tier como escopo do app: registro dos tiers e raides, seletor na lateral, Tier com várias raides, divisória e selo de PTR, `raid:new` (preparo para The Worldcore) |
| [performance-redesign.md](performance-redesign.md) | Implemented | 2026-12-19 | @keter45 | `src/` | Desempenho em três níveis: placar com barras contra a referência, uma lista só do que corrigir pelo custo e o detalhe em abas (Onde perdeu dano, Cooldowns, Abertura, Casts, Guia da spec) |
| [raid-turn.md](raid-turn.md) | Implemented | 2026-12-21 | @keter45 | `functions/`, `src/`, `src-tauri/` | Várias pessoas com o app na mesma raide: um responsável por noite no Discord e no site, com reservas que assumem, e a noite do site em partes, sem perder replays |
| [burst-comparison.md](burst-comparison.md) | Implemented | 2026-12-24 | @keter45 | `crates/wipe-core`, `rotations/`, `src/`, `src-tauri/`, `src/web/` | Por que a referência bate mais: a diferença em quatro causas, bursts comparados por ordem com dano e crítico, uma referência para a noite toda e os momentos na página Você |

Status: Proposed → Approved → Implemented → Superseded by `<design>`.

Regras e docs de método: seção
[Regras do projeto](../CONTRIBUTING.pt-BR.md#regras-do-projeto) e os blocos de
"Processos padrão" do guia de contribuição.

## Template

Cabeçalho com Author, Status e Date;
depois, nesta ordem:

1.  Overview
2.  The Problem
3.  Goals
4.  Non-Goals
5.  Open Questions
6.  Critical User Journeys
7.  Technical Plan
8.  Alternatives Considered
9.  Non-Functional Requirements
10. Detailed Implementation Plan (com Verification Plan)

Exemplo completo: [egm-adoption.md](egm-adoption.md).
