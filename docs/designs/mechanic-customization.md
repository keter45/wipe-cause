# Mecânicas do jeito da guilda: gravidade, só dados e apelidos

* **Author:** @keter45
* **Status:** Implemented
* **Date:** 2026-12-16 (pedido do desenvolvedor: "a customização de qual mecânica do boss é ou não é
  grave, e se alguma dessas mecânicas não for grave, mas a gente quiser ter os dados dela, também
  deveriam ser possíveis [...] ele pode dar apelidos para cada mecânica"; aprovado em 2026-12-16 com as
  propostas das Open Questions: "Aprovo as propostas")

Convenção: títulos do template em inglês; o resto, em português.

## Overview

Cada mecânica do boss ganha um único controle, **Como aparece**, com cinco níveis que valem no app
inteiro: **Causa do wipe · Grave · Leve · Só dados · Escondida**. O padrão vem do processo do boss
(`npm run boss:new` e a regra em `encounters/`); o usuário troca na hora, sem reanalisar, e a troca
vale também para as noites que já estão no histórico. Cada mecânica pode ter um **apelido** ("Fantasmas
se encostando" no lugar de "Malevolent Resonance"), mostrado em todas as telas com o ícone e o nome
original ao lado. Uma tela nova, **Mecânicas do boss**, reúne isso, e um atalho em cada cartão, achado
e faixa do replay muda o nível e o apelido sem sair de onde se está.

## The Problem

Já existe customização, mas espalhada, com nomes diferentes para a mesma ideia e com efeitos que a
tela não conta.

1. **Duas configurações para a mesma coisa.** Os *Ajustes das regras*
   (`RuleTuning.tsx`, trocada por `BossMechanics.tsx` nesta feature) chamam os níveis de Causa / Grave /
   Atenção / Info e mudam a análise. Os *Pesos* do replay
   ([timelineMoments.ts](../../src/lib/timelineMoments.ts), salvos em
   [replayPrefs.ts](../../src/lib/replayPrefs.ts)) chamam de Gravíssimo / Grave / Leve / Esconder e
   mudam só a linha do tempo. Um peso salvo no replay vence a gravidade dos ajustes: mudar a
   gravidade depois não muda o replay.
2. **"Quero os dados, mas não é erro" não tem nome.** Desligar a mecânica (`enabled: false`) tira ela
   da análise ([rules.rs](../../crates/wipe-core/src/rules.rs), `RuleSet::tuned`) e os dados somem. O
   que faz o pedido hoje é o nível **Info** (`severity: none`): sai do veredito, das causas da noite,
   do placar e dos cartões ([verdict.ts:128](../../src/lib/verdict.ts#L128),
   [night.ts:141](../../src/lib/night.ts#L141), [score.ts:20](../../src/lib/score.ts#L20),
   [PullCard.tsx:128](../../src/components/share/PullCard.tsx#L128)) e continua nas Mecânicas e
   nas Métricas. O rótulo "Info" não diz nada disso. E **Atenção** (`minor`) só vira achado no
   veredito com a estrela de foco: outra regra que a tela não mostra.
3. **A troca não vale para o passado.** A gravidade fica gravada em cada pull analisado. Noites
   antigas, a Evolução e o Tier seguem com a gravidade velha até "Reanalisar todas as noites".
4. **Sem apelido.** O nome vem do YAML, em inglês. Para explicar a mecânica, o YAML já embute um
   apelido fixo e só em inglês no nome: `"Malevolent Resonance (ghosts touching)"`,
   `"Putrid Membrane (Viper hatched)"`, `"Virulent Mutation (detonation)"`.
5. **Difícil de achar e de usar.** Só se chega pelo pull aberto → aba Mecânicas → "Ajustar regras
   deste boss" (e não no link de visualização). A lista é plana, sem busca e sem número de falhas:
   41 linhas no The Coiled Altar e 44 no Ula'tek. Switch e botão Salvar convivem na mesma tela, e o
   switch só vale depois do Salvar. Criar regra para uma habilidade que o boss não cobra fica em
   outro lugar (Habilidades inimigas → [CreateRule.tsx](../../src/components/CreateRule.tsx)).
6. **Dificuldade.** Ajustar a gravidade apaga o `overrides` por dificuldade da regra: Caustic Waves,
   Leve no Normal/Heroico e Grave no Mítico, vira um nível só.

## Goals

1. **Um controle, cinco níveis, o mesmo nome em todo o app** (tela de ajustes, replay, Métricas,
   Evolução). O que cada nível faz aparece numa tabela de ícones na própria tela:

   | Nível | Veredito do pull | Placar e erros do jogador | Métricas, Evolução, Tier | Linha do tempo do replay | Discord e cartões |
   | :---- | :--------------- | :------------------------ | :----------------------- | :----------------------- | :---------------- |
   | Causa do wipe | causa principal | peso alto | sim | faixa à vista + momento | sim |
   | Grave | outros erros | peso médio | sim | faixa à vista + momento | cartão completo |
   | Leve | só com a estrela de foco | peso baixo | sim | faixa recolhida | não |
   | Só dados | não | não conta | sim, sem culpa | faixa recolhida | não |
   | Escondida | não | não conta | não (dado guardado) | não | não |

2. **Troca na hora e para todas as noites**, sem reanalisar: nível, apelido e escondida são uma
   camada de leitura por cima dos pulls já analisados.
3. **Apelido por mecânica**, visto onde o nome aparece; ícone e nome original sempre juntos (regra 5:
   ícone + nome; o original na linha de baixo ou na tooltip).
4. **Padrões vêm do processo do boss.** A gravidade do YAML continua sendo o padrão; um campo novo,
   `callout`, traz um apelido padrão bilíngue. O usuário sobrescreve os dois e volta ao padrão por
   linha ou tudo de uma vez.
5. **Achável.** Entrada pelo resumo do boss (o item do boss na lateral), pela aba Mecânicas e por um
   menu "⋯" em cada cartão e achado do veredito; a faixa do replay troca o nível pelo menu Níveis.
6. Textos em pt-BR e inglês.

## Non-Goals

- **Detecção nova pela interface.** Mecânica que o motor ainda não mede (forma nova, culpa nova) vai
  pelo `npm run boss:new` e pela skill `boss-rules`. Exemplo do pedido: "quando o ovo choca, cai aura
  nas pessoas" já é a regra `viper_hatched` do Ula'tek (aura 1301268 no raid, culpado pelo Noxious
  Shell); o usuário só escolhe o nível e o apelido dela.
- Editar YAML pela interface.
- Mudar como tolerância, stacks, dispel, tempo de fase e culpa por papel funcionam: ficam como estão,
  num bloco **Avançado**, com reanálise.
- Sincronizar os ajustes entre membros da guilda sozinho (exportar/importar continua sendo o caminho).

## Open Questions

1. **Leve no veredito.** Hoje Leve só vira achado com a estrela. Manter (proposta) ou mostrar
   sempre no fim de "outros erros"?
2. **Apelido no Discord e nos cartões.** Proposta: `Apelido (Nome original)` no texto do Discord;
   nos cartões, apelido com o ícone. Ou nome original fora do app?
3. **Apelido por idioma.** Proposta: um texto só, como as regras do usuário hoje (o `callout` do
   boss é bilíngue; o do usuário, não).
4. **Golpe fatal.** A morte mostra a spell que matou, não a mecânica. Usar o apelido quando a spell é
   o `damage_ids` de uma mecânica? Proposta: sim, com o nome original na tooltip.
5. **Gravidade por dificuldade** no Avançado (ex.: Leve no Heroico, Grave no Mítico)? Proposta:
   sim, mas o controle principal muda todas as dificuldades e avisa quando o boss tinha níveis
   diferentes por dificuldade.
6. **Link de visualização e site da guilda.** Proposta: mostram com os níveis e apelidos de quem
   compartilhou, como as regras já funcionam hoje.
7. **Call de wipe.** Ela usa a gravidade no momento da análise (só Causa e Grave disparam). Aceitar
   que a troca de nível só muda a call na próxima análise (proposta) ou reanalisar a noite aberta
   em segundo plano?

## Critical User Journeys

### CUJ 1: "isso não é erro, mas quero o número"

1. No veredito de um wipe aparece "Coalesced Venom (pulse)" como Grave.
2. O líder abre o "⋯" do achado → **Como aparece** → **Só dados**.
3. O achado sai do veredito na hora; o número de pulsos continua na aba Mecânicas e nas Métricas do
   grupo, em todas as noites do histórico. Um aviso curto: "Só dados: não conta como erro" com
   **Desfazer**.

### CUJ 2: dar apelido

1. Na tela **Mecânicas do boss** do The Coiled Altar, o líder busca "resonance".
2. Clica no nome e digita "Fantasmas se encostando"; Enter salva.
3. Veredito, cartões, faixa do replay, Métricas e Discord mostram "Fantasmas se encostando", com o
   ícone da Malevolent Resonance e o nome original embaixo ou na tooltip.

### CUJ 3: revisar um boss novo

1. Depois do primeiro raid no boss novo, o líder abre **Mecânicas do boss** pela lateral.
2. Filtra **Com falha nesta noite**: vê cada mecânica com a barra "falhou em 6 de 14 pulls" e o
   nível padrão.
3. Sobe uma para Causa do wipe, rebaixa duas para Só dados e esconde uma que só polui. Cada linha
   mudada mostra "Padrão do boss: Grave" e o botão de voltar.

### CUJ 4: passar para outro oficial

Exportar → arquivo `.json` com níveis, apelidos e ajustes avançados → o outro importa (o fluxo de
hoje, agora com apelidos e escondidas).

## Technical Plan

### Referências consultadas

| Fonte | O que diz | Decisão |
| :---- | :-------- | :------ |
| NN/g, [Customization vs. personalization](https://www.nngroup.com/articles/customization-personalization/) e [customization of UIs](https://www.nngroup.com/articles/customization-of-uis-and-products/) | Customizar custa esforço e pouca gente faz; o padrão tem de ser bom sozinho; não transformar todo debate de design em opção | Padrões vêm do processo do boss; a tela abre filtrada no que falhou; os campos técnicos ficam no Avançado |
| NN/g, [Progressive disclosure](https://www.nngroup.com/articles/progressive-disclosure/) | Mostrar primeiro o que importa, o resto atrás de um passo | Linha com nível + apelido; tolerância, stacks, culpa, textos e "Não analisar" no Avançado |
| NN/g, [Toggle switch guidelines](https://www.nngroup.com/articles/toggle-switch-guidelines/) | Switch vale na hora; switch com Salvar confunde | Nível, apelido, foco e escondida valem na hora (sem Salvar); só o Avançado tem "Aplicar e reanalisar" |
| NN/g, [10 heurísticas](https://www.nngroup.com/articles/ten-usability-heuristics/): consistência, controle e liberdade, visibilidade do estado | Mesmo nome para a mesma coisa; desfazer fácil; mostrar o que mudou | Um vocabulário só; "Desfazer" no aviso; "Padrão do boss: X" e ↺ em cada linha ajustada |
| Baymard, [drop-down usability](https://baymard.com/blog/drop-down-usability) | Com poucas opções, deixar todas à vista em vez de esconder num drop-down | Os cinco níveis num controle segmentado (ícone + texto), não num `<select>` |
| BigWigs (addon de boss do WoW, [guia](https://noobtoboss.com/addon/bigwigs/); renomear habilidades [desde 06/2026](https://seramate.com/news/2026/06/02/bigwigs-rename-boss-abilities-timeline-1f15ecea)) | Uma linha por habilidade com ícone, opções por habilidade e nome próprio da guilda | Linha por mecânica com ícone; apelido editável na própria linha |
| Sentry/Datadog ([mute](https://docs.sentry.io/product/alerts/), [severity modifiers](https://docs.datadoghq.com/security/automation_pipelines/modify_severity/)) | Silenciar não apaga o evento; a gravidade ajustada é lida por tudo que vem depois | "Só dados" e "Escondida" guardam o dado; o nível valendo é lido num ponto só, antes de toda tela |

### Dados

- **Ajuste do usuário.** `Tuning.mechanics[key]` ([rules.ts](../../src/lib/rules.ts),
  [rules.rs](../../crates/wipe-core/src/rules.rs)) ganha `alias?: string` e `hidden?: boolean`.
  O núcleo não usa os dois (o `tuned()` só copia `TUNABLE_FIELDS`); ficam no mesmo arquivo para
  exportar, importar e guardar no IndexedDB da versão web como hoje. `severity` continua indo ao
  núcleo (call de wipe e ordem).
- **Apelido padrão do boss.** Campo novo e opcional na regra: `callout: { pt, en }` (critério b do
  fluxo de feature). O nome volta a ser só o da spell: `name: "Malevolent Resonance"`,
  `callout: { pt: "Fantasmas se encostando", en: "Ghosts touching" }`. O núcleo repassa em
  `MechanicResult.callout`. O `boss:new` escreve o rascunho a partir do parêntese do nome ou do
  Journal; a skill `boss-new` revisa. As regras atuais com parêntese no nome passam o parêntese para
  o `callout` (só dado de boss, sem `if`).
- **Migração do replay.** Na primeira abertura, `replayPrefs.mechanicWeights` vira ajuste
  (`wipe/major/minor` → `severity`, `hidden` → `hidden: true`), sem sobrescrever o que já houver em
  `Tuning`; a chave antiga fica só com o peso dos orbs (faixa do replay, não uma mecânica) e com o que
  não deu para gravar. O menu Pesos do replay vira **Níveis** e passa a ler e gravar o mesmo ajuste.

### Camada de leitura (o ponto único)

`src/lib/mechanicView.ts`, novo e puro:

- `loadMechanicViews()` lê os ajustes de todos os bosses uma vez (app: comando novo
  `rules_tunings`; web: o `tunings()` que já existe em
  [commands.ts](../../src/web/commands.ts)) e fica num store com assinatura. Lê também o padrão de
  cada mecânica (nome, `callout`, `severity` e a gravidade por dificuldade) pelo comando novo
  `rules_view_base` (app, WASM e link de visualização), para noites antigas e mecânicas que não
  falharam. Salvar espera essa leitura: o ajuste gravado substitui o do boss inteiro.
- `viewPull(pull)` devolve o pull com cada `mechanics[i]` reescrito: `severity` valendo,
  `name` = apelido do usuário › `callout` do boss › nome; `originalName`; e sem as escondidas.
  Os achados do veredito, as causas da noite, o placar, as Métricas, a Evolução, o Tier, as faixas do
  replay, o Discord, os cartões e o contexto da IA já leem `pull.mechanics`, então passam a seguir o
  ajuste sem mudar cada um.
- Onde os pulls entram no estado (análise, histórico, corte da Evolução, link de visualização),
  passa por `viewPull`, pelos hooks `useViewedPulls`, `useViewedPull` e `useViewedNights` (App,
  Evolução, Tier, Solo). Trocar um ajuste refaz só a memória (`useMemo` com a versão do store), sem
  ir ao núcleo.
- Uma cópia só de leitura (nível, apelido, foco e escondida) vai para o localStorage
  `wipe-cause:mechanic-view`, que está em `SHARED_KEYS`: é por ela que o link de visualização e o site
  da guilda mostram o que quem compartilhou escolheu (Open Question 6). A fonte continua sendo o
  `Tuning`; a Alternativa 2 rejeitada é guardar o apelido só ali. Os cortes em cache da Evolução (`<id>.trends2.json`) guardam o pull cru; a camada
  roda na leitura.
- Mudanças do Avançado (tolerância, stacks, culpa, "Não analisar") continuam indo ao núcleo e pedem
  reanálise, como hoje.

### Tela Mecânicas do boss

Substitui o `RuleTuning`. Entradas: botão **Mecânicas** no resumo do boss (que abre pelo item do boss
na lateral), botão na aba Mecânicas e "Ver todas" no popover rápido. Um menu "⋯" no próprio item da
lateral ficou de fora: o resumo do boss já está a um clique e a lateral não tem menus por item.

- **Topo:** ícone e nome do boss, "4 ajustadas", Exportar, Importar, Restaurar tudo; a tabela
  "O que cada nível faz" (a de Goals, em ícones), recolhível e aberta na primeira vez.
- **Filtros:** busca (apelido e nome original) e chips: Todas · Com falha nesta noite (padrão quando
  há noite aberta) · Ajustadas · Escondidas.
- **Grupos por nível** (Causa, Grave, Leve, Só dados, Escondidas). A linha que muda de nível fica no
  lugar até fechar a tela, para a lista não pular embaixo do mouse.
- **Linha:** ícone + apelido editável na própria linha (placeholder = nome original) e o nome
  original pequeno embaixo · controle segmentado dos cinco níveis (ícone + texto + cor; `radiogroup`)
  · barra "falhou em 6 de 14 pulls" da noite aberta · estrela de foco · ↺ com "Padrão do boss: Grave"
  quando difere · "⋯" para o Avançado.
- **Avançado** (por linha): tolerância, stacks, atraso do dispel, tempo de fase, culpa por papel,
  dica, mensagem e **Medir esta mecânica** (desligado = não analisar). Botão "Aplicar e reanalisar".
  Gravidade por dificuldade (Open Question 5): nesta versão, só o aviso de que o boss tinha níveis
  diferentes por dificuldade e de que o nível da linha vale para todas; o controle por dificuldade
  precisa de um campo novo no ajuste e fica para depois.
- **Rodapé:** "+ Acompanhar outra habilidade do boss": a lista de habilidades inimigas da noite
  (`EnemySpellsTable`, que abre o `CreateRule` de hoje), com a regra nova começando em Só dados.
  Aparece quando o pull tem habilidades inimigas.
- **Popover rápido** (menu "⋯" do cartão da aba Mecânicas e do achado do veredito): o controle
  segmentado, o campo do apelido e "Ver todas as mecânicas". Mudança vale na hora, com **Desfazer**.
  Na faixa do replay, o menu **Níveis** troca o nível de cada mecânica (o mesmo ajuste), sem apelido.

Regra 5: ícone + nome em toda linha; nada de faixa colorida na lateral; a cor do nível fica só no
segmento escolhido e no ícone, sempre com texto.

## Alternatives Considered

1. **Manter a gravidade só no núcleo e reanalisar ao salvar (hoje).** Lento para o histórico inteiro
   e deixa noites antigas com a gravidade velha. Rejeitada.
2. **Apelido só no navegador (localStorage), como os Pesos.** Não exporta, não vai para o site da
   guilda e repete o problema de duas configurações. Rejeitada.
3. **Nível num drop-down.** Esconde as opções (Baymard). Rejeitada; drop-down só se a tela for
   estreita demais.
4. **"Só dados" como switch separado da gravidade.** Dá combinações sem sentido (Causa do wipe + só
   dados). Rejeitada: é um nível.
5. **Escrever o apelido no YAML do usuário.** Mistura dado do boss com gosto da guilda e se perde na
   atualização da regra. Rejeitada; o `callout` do YAML é só o padrão.

## Non-Functional Requirements

- Trocar nível, apelido ou escondida re-renderiza em menos de 100 ms com uma noite de 30 pulls aberta;
  nenhuma chamada ao núcleo.
- Arquivo de ajustes antigo continua válido (campos novos opcionais); exportação de hoje importa
  igual.
- Acessível: controle segmentado como `radiogroup` com setas; nível nunca só pela cor; campo do
  apelido com rótulo.
- Textos em pt-BR e inglês na mesma mudança; nomes de spell e de boss ficam em inglês (o apelido é
  do usuário).
- `coreParity.test` e os testes do núcleo continuam passando; regra 1 (boss é dado) mantida.

## Detailed Implementation Plan

1. **Núcleo e regras:** `callout` em `Mechanic`/`MechanicResult` (`crates/wipe-core`), WASM e tipos
   TS; `alias` e `hidden` aceitos no `Tuning` (campos opcionais; o motor os ignora). Mover os parênteses dos
   nomes de `encounters/` para `callout`, com pt e en.
2. **`boss:new`:** rascunho do `callout`; o relatório marca REVISAR quando falta.
3. **Camada de leitura:** `src/lib/mechanicView.ts` + testes; ligar nos pontos de entrada dos pulls;
   comando `rules_tunings` no app.
4. **Migração** dos Pesos do replay e troca do menu Pesos para o ajuste comum.
5. **Tela Mecânicas do boss** (substitui `RuleTuning`), entradas no resumo do boss e na aba
   Mecânicas, popover rápido nos cartões e achados, menu Níveis nas faixas do replay;
   `EnemySpellsTable` no rodapé.
6. **Rótulos:** "Info" → "Só dados", "Atenção" → "Leve", "Gravíssimo" → "Causa do wipe" em todos os
   i18n; Discord e cartões com o apelido (Open Question 2).
7. Docs: [APP-MAP](../APP-MAP.pt-BR.md) (tela nova) e o formato da regra (`callout`); Status no SITEMAP.

### Verification Plan

- Testes de `mechanicView`: precedência apelido › callout › nome; escondida some de `mechanics`;
  `severity` valendo chega a `verdict`, `night`, `score`, `bossMetrics` e às faixas do replay.
- Teste de migração dos Pesos (com e sem ajuste já salvo, segunda abertura, orbs e falha ao gravar).
- `cargo test` no núcleo (callout repassado; ajuste com `alias`/`hidden` aceito e ignorado pelo
  motor); `npm test`; `npm run replay:check` sem mudança nos números.
- No app (CDP, como em "Testar o desktop antes da release"), com o log do The Coiled Altar:
  CUJ 1 a 4; conferir que a troca muda uma noite antiga do histórico e a Evolução sem reanalisar.
- Versão web: mesmo roteiro com ajustes no IndexedDB.
