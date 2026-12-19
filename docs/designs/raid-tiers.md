# Tiers: o tier como escopo do app (preparo para The Worldcore)

* **Author:** @keter45
* **Status:** Implemented
* **Date:** 2026-12-19 (pedido do desenvolvedor: "começar a preparar nossa interface e de como vamos
  dividir os tiers/raids diferentes no nosso app", com The Worldcore no PTR; aprovado no mesmo dia, com a
  mudança "um tier às vezes conta com mais de uma raid, eles devem estar juntos, ou seja separação por tier
  e não por raid" e as propostas das perguntas abertas aceitas)

Convenção: títulos do template em inglês; o resto, em português.

## Overview

Hoje o app conhece uma raide só: `src/lib/raids.ts` tem The Venomous Abyss escrita no código, com
Nymrissa e Kith'ix como "extras", e o Tier abre sempre `TIER_RAIDS[0]`. Em 23/02/2027 entra a Temporada 3,
e o histórico vai ter dois tiers misturados. Um tier (a temporada) pode ter mais de uma raide: a Temporada 2
tem The Venomous Abyss, The Tidebound Grotto (Nymrissa) e The Unbinding of Kith'ix; a Temporada 3 tem
The Worldcore e The Gearhold (Noctinaxx). Este design faz do **tier o escopo** das telas que somam noites:

1. **Registro dos tiers** em `data/raids.json`: cada tier com a expansão, a temporada, a data de
   lançamento e as raides dele; cada raide com os bosses na ordem do Encounter Journal, a zona do Warcraft
   Logs e o slug do Raider.IO. O estado sai da data: sem data ou data no futuro é **PTR**; o último lançado é
   o **Atual**; os outros são **Anteriores**.
2. **Seletor de tier** na lateral, acima de Evolução e Tier: um botão com o ícone do boss final da raide
   principal, o nome do tier ("Midnight · Temporada 3") e o selo de estado. O padrão é **Automático**, o
   tier da noite salva mais recente fora do PTR. A escolha vale para a Evolução, o Tier e os chips de boss da
   Nova análise.
3. **Lista de noites** continua em ordem de data e ganha uma divisória com o nome do tier onde o tier
   muda. Noite de PTR ganha o selo **PTR**.
4. **PTR**: pulls de uma raide antes da data de lançamento dela são de PTR. Enquanto o tier está em PTR,
   eles aparecem na Evolução dele, que só tem esses pulls. Depois do lançamento, saem da Evolução e do Tier.
5. **Tela Tier com o tier inteiro**: todos os bosses de todas as raides do tier que a guilda jogou na
   dificuldade do tier, numa tela só; a colocação e a comparação do Raider.IO continuam por raide, porque o
   Raider.IO ranqueia cada raide à parte.
6. **Raide nova num comando**: `npm run raid:new -- <journalInstance> --tier <id> [--branch wowxptr]` lê o
   Encounter Journal (wago.tools), escreve a raide no tier e cria `encounters/<raide>/`. O `boss:new` ganha
   `--branch`, para cadastrar boss do PTR, e põe o arquivo na pasta da raide do registro.

### Os dois tiers de Midnight no registro

Do Encounter Journal (wago.tools, branches `wow` e `wowxptr`) e do `raiding/static-data` do Raider.IO
(19/12/2026). Os bosses da Temporada 3 ainda vão mudar; só os ids entram agora.

| Tier | Lançamento (EUA) | Raide | Journal | Bosses (encounter, na ordem do Journal) |
|---|---|---|---|---|
| Midnight · Temporada 2 | 18/08/2026 | The Venomous Abyss | 1320 | 3470, 3445, 3497, 3455, 3420, 3421, 3429, 3492 |
| | | The Tidebound Grotto | 1317 | 3379 (Nymrissa Wavecaller) |
| | 13/10/2026 | The Unbinding of Kith'ix | 1324 | 3513 (Kith'ix) |
| Midnight · Temporada 3 | 23/02/2027 | The Worldcore | 1327 | 3540, 3541, 3542, 3543, 3545, 3544, 3546, 3547 |
| | | The Gearhold | 1328 | 3549 (Noctinaxx) |

The Worldcore no PTR 12.2.0: Azhemoth (3540), Keth'rezar (3541), Forgewatcher Eccutus (3542), Vixilath
(3543), Gemellus Prime (3545), The Oracle (3544), Echo of Archaedas (3546) e Xal'atath (3547). A ordem do
Journal põe Gemellus antes de The Oracle e, na Venomous Abyss, The Lost Explorers (3497) antes de Vashnik
(3455); o `raids.ts` de hoje tinha as duas últimas trocadas.

## The Problem

- **Uma raide no código.** `TIER_RAIDS` e a ordem dos bosses (`raidOrder`) só conhecem The Venomous Abyss.
  Um boss da Worldcore cai no fim de toda lista, e o Tier continua mostrando o tier velho.
- **O tier não é uma raide.** Nymrissa e Kith'ix são raides de um boss da mesma temporada; hoje ficam fora
  do Tier como "extras", e numa temporada com duas raides grandes o Tier não teria como juntar as duas.
- **A Evolução mistura tiers.** A lista de bosses vem das noites salvas (`trendBosses`): em março teria
  bosses dos dois tiers misturados, os de um tier que a guilda já fechou.
- **Os chips de boss da Nova análise dobram.** São um por boss com noite.
- **O PTR suja a prog.** Quem testa a raide no PTR e analisa o log ganha pulls da Worldcore antes do
  lançamento: o Tier contaria o tempo da prog a partir do PTR e a Evolução somaria pulls com outro tuning.
- **Nada diz qual tier está aberto.**
- **Raide nova é trabalho manual.** O `boss:new` escreve a regra em `encounters/<slug do Journal>/`, que
  para The Worldcore daria `the-worldcore/`, fora do padrão `venomous-abyss/`; ninguém mantém a ordem dos
  bosses; e o `boss:new` só lê o Journal da versão live.

## Goals

1. Um registro de tiers só (`data/raids.json`), lido pela interface, pelo site, pelos scripts e pelos testes.
2. Um escopo de tier global, sempre à vista na lateral, com Automático como padrão.
3. Evolução, Tier e chips de boss da Nova análise mostram só o tier do escopo; o nome dele aparece no
   título das duas telas.
4. A tela Tier junta as raides do tier: tempo, linha do tempo, cartões por boss, prêmios e títulos sobre
   todos os bosses que a guilda jogou na dificuldade do tier.
5. Lista de noites com divisória por tier e selo de PTR, sem esconder noite nenhuma.
6. Pulls de PTR fora da Evolução e do Tier depois do lançamento; dentro, enquanto o tier é PTR.
7. `npm run raid:new` e `boss:new --branch`, com relatório OK / ATENÇÃO / REVISAR (regra 4).
8. A Temporada 3 entra no registro já agora, em PTR até 23/02/2027.
9. Tudo em pt-BR e inglês; nomes de raide e boss ficam em inglês.

## Non-Goals

- **As regras dos bosses da Temporada 3.** Cada boss vai pelo processo padrão (skill `boss-new`), com logs
  do PTR. As habilidades ainda vão mudar.
- **Arena e replay da Worldcore.** Precisam de log e de imagem do raidplan.io; vêm com cada boss.
- **Escopo por raide dentro do tier.** O tier é a unidade; para olhar um boss, a Evolução já escolhe o boss.
- **Colocação do tier inteiro.** O Raider.IO ranqueia cada raide; o cabeçalho mostra a colocação da raide
  principal (a primeira do tier) e a comparação com as guildas vem por raide, boss a boss.
- **Detectar PTR pelo log** (build, reino). A data de lançamento basta.
- **Mítica+ e masmorras.** Continuam fora das contas, como hoje.
- **Núcleo em Rust.** O núcleo já acha a regra pelo `encounter_id` em qualquer pasta de `encounters/`.

## Open Questions

Respondidas na aprovação (19/12/2026):

1. **Padrão do escopo:** Automático, o tier da noite salva mais recente que não é PTR.
2. **Data de lançamento:** uma para todos, a dos EUA. Uma raide pode ter a sua (Kith'ix saiu depois do
   resto da Temporada 2); sem ela, vale a do tier.
3. **Ícone:** o do boss final da raide principal do tier.
4. **Pasta:** sem o "The": `encounters/worldcore/`, como `venomous-abyss/`. O id da raide é o nome da pasta.
5. **Temporada:** The Venomous Abyss é a Temporada 2 de Midnight; The Worldcore, a Temporada 3.

Sem resposta ainda: a zona do Warcraft Logs da Temporada 3 (o WCL ainda não abriu). Fica `null`, e o
`raid:new` marca ATENÇÃO até alguém preencher.

## Critical User Journeys

1. **Primeira noite da Temporada 3 (fevereiro).** O líder analisa a noite. Na lateral, acima dela,
   aparece a divisória "Midnight · Temporada 3". O seletor estava em Automático e agora mostra a Temporada
   3 com o selo Atual. A Evolução lista os bosses da Worldcore e o Noctinaxx, na ordem do tier, e o Tier
   mostra a prog que começou.
2. **Olhar o tier anterior.** No seletor, o líder escolhe a Temporada 2 (Anterior). A Evolução e o Tier
   passam a mostrar o nome dela no título. Para voltar, escolhe Automático. A escolha fica salva e segue
   para o link de visualização (`sharedPrefs`).
3. **Testar no PTR (agora).** Um raider analisa um log do PTR. A noite aparece na lateral com o selo PTR,
   e no pull a linha "Regras de PTR, podem mudar" acompanha os achados. A Evolução da Temporada 2 não muda.
   Quem escolhe a Temporada 3 (PTR) no seletor vê a Evolução dos testes, e o Tier mostra o estado vazio
   "Lança em 23/02/2027" com as raides e os bosses.
4. **Cadastrar a raide e um boss (desenvolvedor).**
   `npm run raid:new -- 1327 --tier midnight-3 --branch wowxptr` escreve a Worldcore no tier e cria
   `encounters/worldcore/`. Depois, `npm run boss:new -- 3540 --branch wowxptr --log <log do PTR>` escreve
   `encounters/worldcore/azhemoth.yaml`. No lançamento, preencher `wclZone`. O `boss:new` marca ATENÇÃO
   numa regra com `updated` anterior ao lançamento: "feita no PTR, conferir com log live".

## Technical Plan

### `data/raids.json`

```json
{
  "tiers": [
    {
      "id": "midnight-3",
      "expansion": "Midnight",
      "season": 3,
      "release": "2027-02-23",
      "rioExpansion": 11,
      "raids": [
        { "id": "worldcore", "name": "The Worldcore", "journalInstance": 1327, "wclZone": null, "rioSlug": "the-worldcore",
          "encounters": [3540, 3541, 3542, 3543, 3545, 3544, 3546, 3547],
          "bosses": { "3540": "Azhemoth", "3541": "Keth'rezar, Oblivion's Grasp", "…": "…" } },
        { "id": "gearhold", "name": "The Gearhold", "journalInstance": 1328, "wclZone": null, "rioSlug": "the-gearhold",
          "encounters": [3549], "bosses": { "3549": "Noctinaxx" } }
      ]
    }
  ]
}
```

- Tiers do mais novo para o mais antigo; dentro do tier, a raide principal primeiro. Um encounter só pode
  estar numa raide. A pasta de regras da raide é `encounters/<id da raide>/`.
- `release` da raide (opcional) só quando ela saiu depois do tier (Kith'ix, `2026-10-13`).
- `wclZone`: a zona do WCL onde a guilda tem os reports da raide; várias raides podem dividir a mesma
  (na Temporada 2, as três estão na zona 53).

### `src/lib/raids.ts`

Passa a ler o JSON. Funções:

- `TIERS`, `tierById(id)`, `raidOf(encounterId)`, `tierOf(encounterId)`, `bossName(encounterId)` (o nome
  do `bosses`), `tierEncounters(tier)`;
- `raidOrder(encounterId)`: posição do tier, da raide e do boss, para as listas com bosses de vários tiers;
- `tierStatus(tier, now)`: `'ptr' | 'current' | 'past'`;
- `isPtr(encounterId, startMs)`: pull antes do lançamento da raide dele; `raidReleaseMs`, `tierReleaseMs`,
  `latestTier(now)`;
- `TierRaid` (nome, zona, slug, expansão do Raider.IO, bosses) continua o tipo das buscas do Tier, uma por
  raide (`tierRaidOf(tier, raid)`); `wholeTier(tier, raids)` junta as raides numa só para as contas, com
  zona e slug nulos.

O nome do tier, `tierLabel(tier)` ("Midnight · Temporada 3" / "Midnight · Season 3", no idioma atual), fica
em `tierScope.ts`, junto dos textos.

### Escopo: `src/lib/tierScope.ts`

- Preferência `wipe-cause:tier-scope` = `'auto'` ou o id do tier, com `useTierPref()`; `useTier(history)`
  resolve o tier (o Automático pelo histórico). Entra em `SHARED_KEYS`.
- `resolveTier(pref, history)`: com `'auto'`, o tier do `encounterId` da noite salva mais recente que não é
  PTR; sem nenhuma, o tier lançado mais novo.
- Entrada do histórico sem `encounterId` (análise antiga) não decide o Automático e não ganha divisória.

### Interface

| Onde | O que muda |
|---|---|
| Lateral, menu das páginas | `TierPicker` acima de Evolução e Tier: botão (ícone do boss final, nome do tier, selo de estado). Abre uma lista: Automático no topo, depois os tiers, do mais novo para o mais antigo. Cada linha tem o ícone, o nome do tier, as raides dele, o selo (Atual em verde, PTR em âmbar, Anterior em cinza, sempre com o texto) e o número de noites salvas. Item escolhido muda só o fundo (regra 5). |
| Lateral recolhida (`SidebarRail`) | O ícone do tier, com tooltip "Tier: <nome>", abrindo a mesma lista. |
| Lista de noites | Divisória com o nome do tier onde o tier muda entre duas noites. Selo PTR na noite de PTR. Nada some. |
| Evolução | `trendBosses` só do tier do escopo; título com o nome do tier. Pulls de PTR fora quando o tier já foi lançado. |
| Tier | O tier do escopo no lugar de `TIER_RAIDS[0]`. Os reports do WCL de cada zona das raides; tempo, linha do tempo, cartões, prêmios e títulos sobre as raides que a guilda jogou na dificuldade do tier; Raider.IO por raide (cabeçalho com a raide principal; comparação boss a boss de todas). `wclZone` nulo: só as noites salvas. Tier em PTR: estado vazio "Lança em <data>" com as raides e os bosses. |
| Nova análise | Chips de boss só do tier do escopo, mais um chip "n bosses de outros tiers" que mostra os outros (e vira "Só este tier"); sem boss do tier nos logs, mostra todos. |
| Cabeçalho da noite e do pull | Selo PTR. No pull de PTR, a linha "Regras de PTR, podem mudar" acima de "O que mais pesou". |

O selo usa ícone e texto, não só cor.

### Scripts

- `scripts/raid-new.mjs` (`npm run raid:new`): lê `JournalInstance` e `JournalEncounter` do wago.tools
  (com `--branch`), escreve ou atualiza a raide no tier (`--tier`, criado se não existe; ordem por
  `OrderIndex`) e cria a pasta. Relatório: OK para os bosses; ATENÇÃO para `wclZone` ou `release` nulos;
  REVISAR para um encounter que já está em outra raide.
- `boss:new`: `--branch` repassado ao `loadDb2`; a pasta da regra vem de `raidOf(encounterId)`, com REVISAR
  se o encounter não está no registro ("rode o raid:new antes"); ATENÇÃO para a regra feita antes do
  lançamento.
- `raids.test.ts` (vitest): todo `encounters/<id>/*.yaml` tem `raid: <id>` e um `encounter_id` dessa raide;
  nenhum encounter em duas raides; `raidOrder` segue o registro.

### Site e link de visualização

O site usa o mesmo `src/lib`, então o JSON entra no bundle. O link de visualização recebe a preferência
pelo `sharedPrefs`; o `#tier` abre o Tier do escopo de quem compartilha.

## Alternatives Considered

1. **Escopo por raide** (a primeira versão deste design). Trocada na aprovação: um tier pode ter várias
   raides, e elas são jogadas e comparadas juntas.
2. **Uma escolha de tier em cada tela** (abas no topo da Evolução e do Tier). Descartada: o mesmo controle
   em vários lugares, e as telas podem ficar em tiers diferentes sem o usuário notar.
3. **Filtrar a lista de noites pelo tier.** Descartada: a lista é o registro em ordem de data; a divisória
   mostra o tier sem tirar nada.
4. **Árvore tier → noites na lateral.** Descartada: mais um nível para chegar em toda noite.
5. **PTR pela build ou pelo reino do log.** Descartada: o log não marca PTR de forma confiável, e o
   histórico antigo não guarda isso.

## Non-Functional Requirements

- **Sem reanálise.** Tier e PTR saem do `encounterId` e da data que o histórico já guarda.
- **Desempenho.** `raidOf` é um `Map`; filtrar a Evolução e o Tier pelo escopo diminui o que eles somam.
- **Acessibilidade.** O seletor é um botão com `aria-haspopup="listbox"`; a lista anda pelo teclado (setas,
  Enter, Esc) e diz o estado em texto.
- **Bilíngue.** Selos, divisória, títulos, estados vazios e relatórios em pt-BR e inglês.
- **Compatibilidade.** Sem a preferência salva, o escopo é Automático, que hoje dá a Temporada 2.

## Referências consultadas

| Fonte | O que orientou |
|---|---|
| NN/g, [10 heurísticas](https://www.nngroup.com/articles/ten-usability-heuristics/): visibilidade do estado | O nome do tier sempre no seletor e no título da Evolução e do Tier. |
| NN/g, 10 heurísticas: reconhecer em vez de lembrar; consistência | Um seletor só, sempre à vista, no mesmo lugar da lateral. |
| NN/g, [Tabs, Used Right](https://www.nngroup.com/articles/tabs-used-right/) | Abas servem para visões de uma página, não para escopo que cresce a cada tier; por isso uma lista. |
| NN/g, [Filters vs. Facets](https://www.nngroup.com/articles/filters-vs-facets/) | O tier é a dimensão que importa para o líder: vira controle principal, não um filtro escondido. |
| NN/g, [Breadcrumbs](https://www.nngroup.com/articles/breadcrumbs/) | Com um nível de escopo, o nome no título faz o papel da trilha. |
| Raider.IO, API `raiding/static-data` | Cada raide com começo e fim por região; o tier de Midnight 1 aparece como um "tier" com três raides (VS / DR / MQD): a mesma ideia de juntar raides da temporada. As páginas do site recusam leitura automática. |
| Warcraft Logs | Uma zona do WCL junta as raides da temporada (zona 53). As páginas recusam leitura automática (403). |
| Baymard | Não tem pesquisa para escopo de app de análise; não orientou decisão aqui. |

## Detailed Implementation Plan

1. **Registro.** `data/raids.json` com os dois tiers; `raids.ts` lendo o JSON; `raids.test.ts`.
2. **Escopo.** `tierScope.ts`, `TierPicker` na lateral e na lateral recolhida, `SHARED_KEYS`.
3. **Telas.** Evolução, Tier (várias raides) e chips da Nova análise pelo escopo; pulls de PTR fora.
4. **Lista de noites e cabeçalhos.** Divisória por tier e selo PTR.
5. **Scripts.** `raid:new`, `boss:new --branch`, pasta pela raide do registro, ATENÇÃO de regra do PTR.
6. **Docs.** CONTRIBUTING, APP-MAP, USAGE.

### Verification Plan

- `npx vitest run` inteiro (os de `trends`, `tierReview` e do `TierCard` seguem passando sem mudança), com
  casos novos em `raids` e `tierScope`: pull de PTR antes e depois do lançamento, Automático com noites dos
  dois tiers, encounter fora do registro, tier com duas raides.
- `scripts/lib/raidRegistry.test.mjs` (no Vitest, como os outros de `scripts/lib`) com um Journal falso
  para o `raid:new`; o `raid:new` de verdade nas duas raides da Temporada 3 refaz o `data/raids.json` igual.
- `npm run dev` com `?demoTrends=history` e o histórico de demonstração: seletor, divisória, selo PTR,
  Evolução e Tier nos dois tiers, Tier vazio do tier em PTR; capturas em pt-BR e em inglês.
- `npm run build:web` e `npm run docs:links`.
- Antes de aprovar a feature: conferência do design contra o código num subagente comum só de leitura
  (prompt de "Auditoria" de [egm-adoption.md](egm-adoption.md)).
