# Resumo do tier: o tier inteiro numa tela, com a guilda contra as outras

* **Author:** @keter45
* **Status:** Implemented
* **Date:** 2026-12-01 (pedido do desenvolvedor no fim do tier do The Venomous Abyss, depois da kill do
  Ula'tek Mythic em 30/11; aprovado em 2026-12-01: "gostei do design, só vamos desconsiderar players que
  participaram pouco, ou menos de 50% da prog não devem ser contados")

Convenção: títulos do template em inglês; o resto, em português.

Rascunho visual com os números reais da Dynamic: o mockup que acompanha este design (artifact privado
"Resumo do tier", com os dados de 01/12). Ele é só para escolher o que fica e o que sai; o visual final
segue a regra 5 e os componentes do app.

## Overview

Uma página nova, **Tier**, ao lado da Evolução na barra lateral. A Evolução mostra um boss de cada vez;
o Tier mostra a raide inteira de uma vez, quase toda em gráficos:

1. **Cabeçalho:** raide, progresso (8/8 M) e a colocação no realm, na região e no mundo (Raider.IO).
2. **Tempo:** tempo corrido (do primeiro pull Mythic à última kill), tempo em noites (soma das noites de
   raide), tempo em combate (soma dos pulls) e o que sobrou (entre pulls). Calendário das noites.
3. **Linha do tempo da prog:** uma faixa por boss, do primeiro pull à kill, com as noites marcadas e a data
   em que o realm matou o mesmo boss (mediana).
4. **Contra as outras guildas:** por boss, os pulls de cada guilda do realm que matou o boss, com a nossa em
   destaque; a ordem da kill no realm; o boss em que fomos melhores que o resto.
5. **Um cartão curto por boss:** quanto durou a prog (noites, pulls, horas em combate), a curva do melhor %
   por noite, a estrela da prog, a mecânica que mais derrubou a raide e uma frase de meme escolhida pelos
   números.
6. **Prêmios do tier e números curiosos:** quem foi estrela em mais bosses, quem mais melhorou, o wipe mais
   perto da kill, o pull mais longo, horas "no chão" entre pulls.

## The Problem

- **A Evolução é por boss.** Não há onde ver quanto o tier custou (noites, horas, pulls) nem como a prog se
  distribuiu entre os bosses.
- **Não há comparação com as outras guildas.** A pergunta "em qual boss fomos melhores que o resto" hoje
  pede abrir o Raider.IO e o progstats.io e contar à mão. O Raider.IO tem os pulls e a data da kill de cada
  guilda do realm (`/api/v1/raiding/raid-rankings`); o progstats.io tem a faixa típica de pulls e de horas de
  prog de cada boss no mundo.
- **O histórico local não cobre o tier todo.** As noites salvas da Dynamic começam em 16/09; a primeira kill
  Mythic (Nek'zali) foi em 24/08 (Raider.IO). Contar só o histórico mente o tempo do tier. O Warcraft Logs
  tem todos os reports da guilda, com cada fight (boss, dificuldade, kill, começo e fim), sem baixar eventos.

## Goals

1. Página **Tier** com as seis partes do Overview, por raide (a mais nova por padrão; escolha entre as raides
   com noites salvas ou reports no WCL).
2. **Tempo do tier completo** pelo Warcraft Logs (reports da guilda na zona da raide), com o histórico local
   como reserva quando não há login.
3. **Colocação e comparação** pelo Raider.IO: realm, região e mundo da raide; por boss, ordem da kill no realm
   e posição pelos pulls entre as guildas do realm que mataram o boss.
4. **Faixa típica do mundo** por boss pelo progstats.io (pulls e horas de prog), quando a API responder.
5. **Estrela e números de player só das noites analisadas**, com a cobertura escrita ("estrela das 40
   noites salvas; 7 noites só no WCL"). Estrela e prêmios só entre quem jogou ao menos 50% dos pulls da
   prog do boss.
6. **Memes por regra genérica:** frases escolhidas por limiares dos números (pulls contra a mediana do realm,
   wipe mais perto da kill, kill no primeiro pull, mecânica que derrubou mais), nunca um texto escrito para um
   boss (regra 1). Tudo em pt-BR e inglês.
7. Tudo visual: barras, ícones (boss, habilidade), cor de classe, gráficos; texto só como rótulo.

## Non-Goals

- Comparar players com players de outras guildas (só a guilda contra guildas).
- Analisar os reports que só existem no WCL (baixar eventos para ter estrela e mecânicas dessas noites).
  Eles entram só no tempo e nos pulls.
- Mudar a Evolução por boss.
- Gravar o resumo no histórico: ele é calculado ao abrir, com cache das respostas externas.

## Open Questions

Fechadas na aprovação (o desenvolvedor aprovou o design com as propostas abaixo e uma mudança: o corte
de 50%):

1. **Lugar:** página própria "Tier" na barra lateral.
2. **Começo do tempo corrido:** primeiro pull Mythic; a abertura da raide na região aparece como marca na
   régua.
3. **Heroic da semana 1:** entra no tempo em noites e em combate, numa cor à parte.
4. **progstats.io:** só a faixa típica do mundo (`EncounterStats`), nunca os nossos números (o time "Main
   core" da Dynamic está com os logs privados lá, e o "Untagged Logs" não bate com o Raider.IO).
5. **Compartilhar:** fica para uma segunda versão.
6. **Tom dos memes:** podem citar players, sempre pelos números da prog e só entre quem passou no corte de
   participação.
7. **Participação mínima (decisão da aprovação):** estrela, prêmios de boss e prêmios do tier só contam
   quem jogou **ao menos 50% dos pulls da prog** daquele boss (`TIER_MIN_SHARE = 0.5`, contra os 30% da
   Evolução). Um prêmio do tier (ex.: estrela em mais bosses) só soma os bosses em que o player passou no
   corte.

8. **Noites que faltam (pedido de 2026-12-01, depois da aprovação):** "nós conseguimos identificar que
   temos logs passados, mas não temos mais esses logs, vamos colocar uma função de preencher os dias
   faltantes da nossa prog e analisar". A tela acha as noites da prog que estão nos reports do Warcraft
   Logs e não nas análises salvas, mostra quais são (no aviso e no calendário) e analisa todas pelo
   Warcraft Logs, com confirmação.

9. **Ajustes da v0.61.0 (pedido de 2026-12-01, depois da v0.60.0):** "nos Prêmios do tier vamos tentar
   incluir mais pessoas, ou uma estatística mais global (...) podemos adicionar mais prêmios também, podem
   ser ruins ou bons (...) na parte Boss a boss, vamos colocar os bosses na ordem que foram mortos (...)
   vamos dar a possibilidade do usuário escolher com qual mediana ele quer ser comparado". Ficou assim:
   - **Prêmios do tier inteiro:** a prog de todos os bosses somada (`tierBoard` em `trends.ts`, a mesma
     conta dos destaques da Evolução, generalizada para vários bosses), tudo por pull, só com quem jogou ao
     menos 50% dela. 16 prêmios com top 3, 9 bons e 7 ruins (`tierAwards`); cada pessoa lidera no máximo um
     prêmio de cada lado, para caber mais gente. As estrelas por boss continuam nos cartões.
   - **Boss a boss na ordem das kills** (sem kill no fim, pelo primeiro pull).
   - **Grupo de comparação:** realm (todas as guildas do realm), região ou mundo (só as guildas que fecharam
     a raide, a mesma conquista; a região e o mundo inteiros seriam milhares de guildas). A escolha fica
     lembrada (`wipe-cause:tier-compare`) e vale para a linha do tempo, a comparação, o melhor boss e os
     memes.

## Critical User Journeys

### CUJ 1: fim do tier, com login do Warcraft Logs

O raid leader abre **Tier**. A tela usa a guilda do login (Dynamic, Azralon, US), a raide mais nova (The
Venomous Abyss) e mostra: 8/8 M, #10 Azralon, #314 US, #1092 mundo; 98 dias, N noites, X h de raide, Y h em
combate; a linha do tempo dos 8 bosses; a comparação com o realm ("Twin Fangs: 54 pulls, mediana do realm
95, só 2 de 27 guildas precisaram de menos"); os oito cartões e os prêmios.

### CUJ 2: sem login (ou no navegador)

Sem o WCL, o tempo e os pulls saem só das noites salvas, com o aviso "o histórico começa em 16/09; entre
no Warcraft Logs para o tier completo". A colocação do Raider.IO aparece se a guilda for conhecida (nome e
reino do log); sem guilda, a parte "contra as outras guildas" some.

### CUJ 3: tier em andamento

Com boss sem kill, a faixa dele na linha do tempo fica aberta até hoje, o cartão mostra o melhor % e a
comparação usa as guildas do realm que ainda estão no boss também (posição pelo melhor %).

### CUJ 5: preencher as noites que faltam

O histórico começa em 16/09, mas os reports do WCL têm a prog desde 24/08. Acima do tempo aparece "N noites
da prog estão só no Warcraft Logs", com a data e os bosses de cada uma; no calendário essas noites ganham
contorno. **Analisar N noites** pede confirmação (leva alguns minutos e gasta pontos da API) e roda o mesmo
lote do "Analisar todos" da lista de logs, com os caminhos `wcl:A,B` de cada noite. Cada noite analisada
entra no histórico; a tela relê o histórico e passa a ter estrela, nêmesis, prêmios e memes dessas noites
(e a Evolução também).

### CUJ 4: raide antiga

Trocando a raide no topo, a tela recalcula para ela (Raider.IO e WCL por zona; progstats.io pelo id da
zona).

## Technical Plan

### Dados

| O quê | De onde | Observação |
| :--- | :--- | :--- |
| Pulls, noites, tempo em combate e em noite | WCL: `reportData.reports(guildID, zoneID, startTime)` com `fights(killType: Encounters)` (o `REPORTS_QUERY` de `src/lib/guildNights.ts`, com `zoneID` e paginação) | Junta reports da mesma noite (como o `guildNights` já faz) e tira pulls repetidos (`samePullStart`) |
| O mesmo, sem login | `historyTrends()` (noites salvas) | Cobertura parcial, com aviso |
| Estrela, mecânicas, mortes, curva do melhor % | `buildTrends` por boss (`src/lib/trends.ts`), nas noites salvas | Reaproveita `progAwards`, `deathTable`, `causes`, `progression` |
| Colocação realm/região/mundo | Raider.IO `GET /api/v1/guilds/profile?fields=raid_rankings,raid_progression` | Guilda e reino vêm do login do WCL (`WclGuild`) ou do log |
| Pulls e data da kill das guildas do realm | Raider.IO `GET /api/v1/raiding/raid-rankings?raid=&difficulty=mythic&region=&realm=` (páginas de 20 até acabar) | `encountersDefeated[].firstDefeated` e `encountersPulled[].numPulls` |
| Abertura da raide, slugs dos bosses | Raider.IO `GET /api/v1/raiding/static-data?expansion_id=` | Liga o slug do Raider.IO ao `encounterId` pelo nome |
| Faixa típica do mundo | progstats.io `POST /graphql` `EncounterStats(encounterId, difficulty)` | Opcional; some sem resposta |

### Busca externa (`src-tauri/src/extstats.rs`)

Comando novo `ext_stats(source, params)` que monta a URL no Rust para dois hosts fixos (`raider.io` e
`progstats.io`), sem URL livre vinda da interface, com cache em disco por 6 horas (pasta `ext-cache/` ao
lado da `wcl-cache/`). As listas vão um pedido por vez (as páginas do ranking do realm e as faixas de cada
boss no progstats.io, em `tierSources.ts` e `TierView.tsx`). No navegador (versão web), `src/web/commands.ts`
chama os dois sites direto (os dois aceitam CORS).

### Cálculo (`src/lib/tierReview.ts`, puro e testado)

- `tierPulls(reports | nights)`: lista única de pulls do tier com boss, dificuldade, kill, começo, duração e a
  noite (a noite vira às 06h, no fuso do log).
- `tierTimes`: tempo corrido, noites, horas de noite (primeiro pull → fim do último pull de cada noite),
  horas em combate, horas entre pulls, noites por dia da semana.
- `bossProg`: por boss da dificuldade mais alta, primeiro pull, kill, pulls até a kill, noites, horas em
  combate, melhor % por noite.
- `versusRealm`: por boss, ordem da kill no realm, nossos pulls, mediana, mínimo e quantas guildas
  precisaram de mais; "melhor boss" = o de maior fração de guildas com mais pulls (empate: a ordem da kill).
- Estrela de cada boss: `progAwards.bestScore[0]` de `buildTrends(nights, boss, TIER_MIN_SHARE)`, só quem
  jogou ao menos 50% dos pulls da prog do boss (`minShare` novo em `buildTrends`, `progressionOf`,
  `progAwards` e `progDeathTable`; a Evolução segue com 30%).
- `tierAwards(tierBoard)` (v0.61.0): a prog de todos os bosses somada, por pull, só quem jogou ao menos 50%
  dela. Bons: Estrela do tier (nota), Imortal (mortes), Ficha limpa (wipes causados), Intocável (dano
  evitável, sem tanks), Manual decorado (erros de mecânica), Último de pé (tempo vivo), Quem mais subiu,
  Nunca faltou (pulls), Brilhou nas kills (parse nas primeiras kills). Ruins: Kamikaze, Culpado de plantão,
  Saco de pancada, Ímã de mecânica, Primeiro a cair, Morreu com tudo no bolso, Caiu de rendimento. Top 3 em
  cada; ninguém lidera mais de um prêmio do mesmo lado; no ruim, ninguém do top do bom do mesmo critério;
  top todo empatado no zero some.
- Grupo de comparação (v0.61.0): `fetchRioGroup(group)` lê o ranking do realm inteiro, ou da região/mundo
  até a primeira guilda que não fechou a raide; `clearedRaid` filtra as que fecharam; `versusRealm` acha a
  nossa guilda pelo nome e pelo reino.
- `memeFor(boss)`: escolhe uma frase por limiar (`MEME` em `tierReview.ts`; os textos em
  `src/components/TierView.i18n.ts`), em ordem de prioridade. Exemplos de modelo: kill em 1 pull; pulls ≥ 1,5× a mediana do realm; pulls ≤ 0,65× a
  mediana; wipe a menos de 1% da kill; uma mecânica com ≥ 25% dos wipes; prog de mais de 10 noites.

### Noites que faltam (`missingNights` em `tierReview.ts`)

Agrupa os reports da guilda por noite (`groupNights`, o mesmo da lista de logs), pega os pulls da raide na
dificuldade do tier até o fim do tier e marca a noite quando mais da metade deles não está no histórico
(mesmo boss e começo, `samePullStart`); a noite ao vivo fica de fora. O botão chama o `analyzeAll` do
`App.tsx` com os caminhos dessas noites; sem como analisar (link de visualização), só o aviso aparece.

### Tela (`src/components/TierView.tsx` + `TierPanels.tsx`)

Componentes novos, todos com ícone de boss e de habilidade e nome na cor da classe (regra 5), sem faixa
colorida na lateral:

- `TierHero`: raide, progresso, três medalhas de colocação (realm, região, mundo) com link para o
  Raider.IO.
- `TierTime`: três barras grandes com o mesmo eixo de horas (noite, combate, entre pulls) e a régua do tempo
  corrido; calendário das noites (um quadrado por dia, cor pelo boss da noite, tom pelos pulls).
- `TierTimeline`: Gantt dos bosses na ordem da raide, pontos nas noites, marca da mediana do realm.
- `TierVersus`: por boss, uma linha de pontos (pulls de cada guilda do realm que matou) com a nossa maior e
  rotulada, a ordem da kill ao lado e a faixa típica do mundo (progstats.io) por baixo; o "melhor boss" em
  cima, maior.
- `TierBossCard`: cartão curto por boss (ícone, noites, pulls, horas, sparkline do melhor %, estrela, nêmesis
  com ícone da habilidade, frase de meme).
- `TierAwards`: cartões dos prêmios do tier e dos números curiosos.

Barra lateral: item "Tier" abaixo da "Evolução" (`Sidebar.tsx`, `SidebarRail`, `Page` em `App.tsx`).

## Alternatives Considered

- **Aba dentro da Evolução.** Menos um item na barra lateral, mas a Evolução tem o seletor de boss no topo, que
  não faz sentido no tier inteiro.
- **Só o histórico local.** Sem integração nova, mas o tempo do tier sai errado sempre que o app entrou no
  meio do tier (é o caso da Dynamic).
- **WCL para a comparação com as guildas.** O WCL tem rankings de guilda por velocidade, não pulls por boss
  de cada guilda do realm; o Raider.IO tem os dois prontos numa chamada por página.
- **Analisar os reports só do WCL** para ter estrela em todas as noites: caro (eventos de cada pull) e fora do
  escopo; a cobertura fica escrita na tela.

## Non-Functional Requirements

- Abrir a página com cache quente em menos de 1 s; a primeira vez, com WCL e Raider.IO, em menos de 10 s,
  mostrando o que já chegou (as partes carregam separadas).
- Falha de uma fonte externa não derruba a página: cada parte tem estado de carregando, vazio e erro.
- Nenhum dado pessoal sai do app além do nome da guilda, reino e região nas chamadas ao Raider.IO e ao
  progstats.io.
- Textos nas duas línguas na mesma mudança; nomes de boss e de habilidade em inglês.
- Acessível: gráficos com rótulo de texto equivalente (`aria-label` com o número), contraste AA nos dois
  temas.

## Detailed Implementation Plan

1. `src/lib/tierReview.ts` + testes com pulls e respostas do Raider.IO e do progstats.io montadas no
   próprio teste, no formato das reais (`src/lib/tierReview.test.ts`); `minShare` em `src/lib/trends.ts`.
2. `src-tauri/src/extstats.rs` (comando, hosts fixos, cache) e a busca em `src/lib/tierSources.ts`; versão
   web em `src/web/commands.ts`.
3. Busca dos reports do tier no WCL (`tierSources.ts`: `fetchTierReports(guild, raid)`, 50 reports por
   página por causa do limite de complexidade do WCL); `guildNights.ts` exporta `toReport` e ganha
   `fightPercentage`; `TIER_RAIDS` em `raids.ts`.
4. `TierView.tsx`, `TierPanels.tsx`, textos e memes em `TierView.i18n.ts`, item na barra lateral.
5. Noites que faltam: `missingNights` (`tierReview.ts`), `TierMissing` e o contorno no calendário
   (`TierPanels.tsx`), `analyzeAll` passado pelo `App.tsx`.
6. Doc de uso: seção "Tier" no guia de uso (`docs/USAGE.pt-BR.md` e `docs/USAGE.md`; o README não lista as telas) e seção no APP-MAP.

### Verification Plan

- `npx vitest run src/lib/tierReview.test.ts`: tempos, pulls únicos entre reports repetidos, ordem da kill
  e posição pelos pulls contra uma resposta do Raider.IO montada no teste, escolha de meme por limiar.
- `npx vitest run src/components/TierPanels.test.tsx`: o aviso das noites que faltam (noites, bosses,
  botão; sem botão quando não dá para analisar). `tierReview.test.ts` cobre `missingNights` (noite só no
  WCL com o caminho; noite quase toda no histórico não conta; Heroic e farm depois do tier fora).
- `tierReview.test.ts` (v0.61.0): prêmios do tier (top 3, um prêmio por pessoa de cada lado, tank fora do
  dano tomado, empate no zero some), guildas com o mesmo nome em reinos diferentes, quem fechou a raide.
- `npm run typecheck` e `cargo test -p wipe-cause-app extstats` (o comando externo recusa fonte e parâmetro
  fora da lista).
- App aberto (CDP, como na memória "testar o desktop antes da release"): com login, a Dynamic mostra 8/8 M,
  #10 / #314 / #1092 e Twin Fangs como melhor boss; sem login, o aviso de cobertura; tema claro e escuro;
  largura de 1024 px.
- Auditoria do design contra o código com o prompt de design de `egm-adoption.md`, num subagente só de
  leitura, antes de aprovar a feature.
