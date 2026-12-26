# Por que a referência bate mais: causas, bursts e uma referência para a noite

* **Author:** @keter45
* **Status:** Implemented
* **Date:** 2026-12-24 (pedido do desenvolvedor: "vamos analisar tambem o que a referência faz dentro da
  sua janela de burst e o que o raider selecionado fez, compara os 2, o tanto de dano que deram de
  diferente, mostrar a taxa de crit. isso para todos os bursts dentro da luta"; e depois: "a gente tem que
  entender o porquê dessa pessoa estar batendo mais" [...] "de forma gráfica, com pouquíssimo texto").
  Aprovado em 2026-12-24, com as propostas das Open Questions: "Aprovo o design"

Convenção: títulos do template em inglês; o resto, em português.

Rascunho visual: [mockups/burst-comparison.html](mockups/burst-comparison.html), com nomes e números
inventados. Ele serve para escolher o que fica e o que sai. O visual final segue a regra 5 e os componentes
do app.

## Overview

O Desempenho passa a responder **por que** a referência bate mais, e **onde**:

1. **Quatro causas no topo.** A diferença de dano por segundo é dividida em Ritmo, Casts, Crítico e Força
   do golpe. A soma das quatro é a diferença. Clicar numa causa mostra os números por trás dela.
2. **Aba Bursts.** O 1º burst contra o 1º, o 2º contra o 2º, com o dano, o crítico e os casts dos dois.
   Tempo diferente é avisado, e a comparação sai mesmo assim.
3. **Uma referência para a noite.** O log dela é baixado uma vez, fica na memória até fechar o app e vale
   para todos os pulls do boss.
4. **Página Você:** "Onde você perdeu dano", com os três momentos que mais custaram e o link para cada um.
5. **O robô na mesma tela:** o resultado do SimulationCraft passa a usar as mesmas causas e abas.

A peça que permite tudo isso: a referência passa a ser lida **pelo mesmo núcleo** que lê o raider. Hoje ela é
montada à mão com seis consultas e chega sem tempo parado, rotação, procs, movimento nem crítico.

## The Problem

- **A tela diz quanto, não por quê.** Mostra −19% contra o top e uma lista de erros. Não diz quanto veio do
  ritmo, da escolha de casts, do crítico ou do equipamento.
- **O burst está escondido.** Só abre no clique num uso, na aba Cooldowns, e só compara casts. Não tem dano
  nem crítico.
- **O crítico não existe no app.** O núcleo lê o golpe crítico do log e joga a informação fora.
- **O burst nem sempre é reconhecido.** A lista de cooldowns de `src/lib/cooldowns.ts` não acha nenhum em
  Frost Mage, Survival Hunter e Devourer (0 de 8 tops em cada). No Havoc, só acha The Hunt.
- **A referência se perde.** Ela é cortada no tempo vivo de cada pull e guardada dentro da tela: trocar de
  jogador ou de boss baixa de novo.
- **A tela do robô ficou para trás**, e cada uma tem coisa que a outra não tem:

| Informação | Robô hoje | Abas hoje | Neste design |
| :--- | :---: | :---: | :--- |
| Casts por minuto no total | ✓ | não | Causa Ritmo |
| Tempo parado, rotação, procs e movimento **da referência** | não | não | Causas Ritmo e Casts |
| Com o proc ativo: você casta X, ela casta Y | ✓ | só em "Mais N" | Aba Casts |
| Buffs de fora (Bloodlust, Power Infusion) e consumíveis | ✓ | só as poções | Aba Personagem |
| Itens, status e talentos lado a lado | não | escondido em Casts | Aba Personagem e causa Força |
| Alvos, movimento e vida do boss ao longo da luta | ✓ | não | Fica no robô, recolhido |
| % do potencial, com a faixa da sorte | ✓ | não | Fica no robô, no lugar do "−19%" |
| Linha do tempo de cooldowns, trecho a trecho, casts com régua | não (versão antiga) | ✓ | Passa a valer no robô |
| Taxa de crítico | não | não | Causa Crítico e aba Bursts |

## Goals

1. **Explicar a diferença em quatro causas que somam o total**, em dano por segundo.
2. **Comparar todos os bursts da luta, por ordem**, com dano, crítico e casts, avisando o tempo diferente e o
   burst que faltou.
3. **Baixar a referência uma vez** e usar em todos os pulls do boss na noite.
4. **Ler a referência com a mesma régua do raider**: o mesmo núcleo dos dois lados.
5. **Levar a perda para a página Você**, com link que abre o burst ou o trecho certo.
6. **Uma tela só** para Tops, Na raide e Robô.
7. **Gráfico antes de texto.** Cada número com barra ou posição; rótulo de até três palavras.

## Non-Goals

- **Healer.** A comparação de cura segue como está, só com logs de fora (regra 2).
- **Augmentation Evoker nas causas.** Boa parte do dano dela é creditada aos aliados. Fica só a comparação de
  casts, com o aviso.
- **Mudar a nota da rotação ou o custo dos erros** de "Para o próximo pull".
- **Afirmar sorte com certeza.** A tela mostra quando o crítico não se explica pelo status, nada além disso.
- **Comparar com a média de vários tops.** É uma pessoa por vez; os tops do boss continuam no `bench`.

## Open Questions

Cada uma com a proposta deste design.

1. **O placar de hoje (dano, tempo parado, cooldowns, rotação).**
   *Proposta:* com uma referência, as quatro causas entram no lugar dele. Tempo parado e rotação viram os
   números de Ritmo e de Casts; cooldowns já têm a aba. Sem referência, o placar de hoje continua.
2. **Aba Abertura.** O primeiro burst é a abertura.
   *Proposta:* a aba sai, e o burst 1 mostra também o que faltou na abertura. Ficam seis abas: Onde perdeu
   dano, Bursts, Cooldowns, Casts, Personagem e Guia da spec.
3. **Quanto dura a janela.** Se cada um tivesse a sua duração, o dano não seria comparável.
   *Proposta:* a mesma duração para os dois, por spec, tirada do buff principal (padrão 20 s). Começa no
   primeiro cooldown de burst.
4. **Baixar a referência sozinho na página Você.** Custa 8 a 9 dos 3.600 pontos por hora do Warcraft Logs,
   uma vez por boss.
   *Proposta:* sim, quando a conta do Warcraft Logs estiver ligada. Sem ela, usa o melhor da mesma spec na
   noite, como hoje.
5. **Noites já salvas.** Elas não têm crítico nem bursts.
   *Proposta:* a tela mostra o que tem e um botão "Reanalisar". Nada é refeito sozinho.

## Critical User Journeys

### CUJ 1: "por que ele bate mais?"

O raider abre Desempenho. Vê −19%, e Ritmo com a maior barra: −27 mil. Embaixo, ficou parado 12% do tempo
contra 4%, e andou 31% contra 22%. Clica em Crítico: 27% contra 33%, com o status quase igual e o selo
"sorte".

### CUJ 2: "meus bursts foram bons?"

Na aba Bursts, as duas linhas do tempo mostram os cinco bursts da referência e os quatro dele. As ligações
tortas mostram que ele saiu 14 s depois a partir do segundo. O quinto está tracejado: ele não usou. Abre o
burst 2: −27% de dano, crítico 22% contra 36%, um buraco de 3 s parado e dois Lava Burst a menos.

### CUJ 3: a noite inteira contra a mesma pessoa

Escolhe a referência no pull 14. A faixa Noite mostra a % dele contra ela em cada pull, no mesmo tempo de
luta. Clica no pull 7: a referência é a mesma, a aba também, e nada é baixado.

### CUJ 4: página Você

No modo Solo, abre o pull. O gráfico mostra as duas linhas e três trechos marcados. Clica em
"Burst 5 · não usou · −6,8 mi", e o Desempenho abre na aba Bursts, com o burst 5 aberto.

## Technical Plan

### Referências consultadas

| Fonte | O que orientou |
| :--- | :--- |
| NN/g, dashboards e atributos pré-atentivos ([artigo](https://www.nngroup.com/articles/dashboards-preattentive/)) | Dano em comprimento, crítico em posição na mesma régua; cor só com significado |
| NN/g, tabelas de comparação ([artigo](https://www.nngroup.com/articles/comparison-tables/)) | Os dois lados sempre visíveis na mesma linha, um burst por linha |
| NN/g, mostrar aos poucos ([artigo](https://www.nngroup.com/articles/progressive-disclosure/)) | Primeiro a causa, depois os números dela; os casts só no clique |
| Baymard, ferramentas de comparação ([artigo](https://baymard.com/blog/provide-comparison-features)) | A referência escolhida sempre à vista; no celular, os dois lados empilhados na mesma linha, e não em colunas |
| WoWAnalyzer, cada uso de cooldown com a sequência de casts e o dano ([guia no Wowhead](https://cn.tbc.wowhead.com/how-to-use-wowanalyzer)) | Uma linha por burst, com casts e dano |
| Viserio, "Compare vs Top" ([v2.4.0](https://wowutils.com/viserio-cooldowns/news/v2.4.0-wcl-compare-top)) | Escolher uma pessoa e pôr as duas linhas do tempo juntas |
| Telemetria de simulador de corrida, volta contra volta ([Delta Data](https://coachdaveacademy.com/announcements/delta-data-telemetry-tool/)) | O tempo perdido por trecho; daí "Onde você perdeu dano", com três momentos clicáveis |
| Datawrapper, gráfico de cascata ([guia](https://www.datawrapper.de/blog/waterfall-charts-guide)) | As causas somam o total. Em vez da cascata, um cartão por causa: elas podem ser positivas, e o cartão é clicável |

Não achamos ferramenta que divida a diferença entre dois jogadores em causas. Essa parte é nossa.

### O que foi medido (2026-12-24)

- **A referência pelo núcleo dá os mesmos números.** Num pull mítico de 9:39, recortamos os eventos de cinco
  DPS (Assassination, Arcane, Frost Mage, Devourer e Elemental) e comparamos com a luta inteira. Dano, casts,
  usos de cooldown, movimento, linha do tempo e itens saíram iguais. O tempo parado e a nota diferem, porque
  o núcleo só conta parado quando a raide está batendo. Com o dano de um colega junto, como o
  `scripts/rotation/tops.mjs` já faz, a diferença fica em até 9 s (1,5% da luta) e 1 ponto de nota.
- **Custa menos.** Três tops: hoje são 11 pontos em 6 consultas. A consulta filtrada custa 8 a 9 (1 a 3
  páginas, 10 a 28 mil eventos, cerca de 3 s).
- **É rápido:** 0,3 s para analisar a referência; 4 s para o pull inteiro no mesmo teste.
- **As causas somam o total e fazem sentido.** 22 pares da mesma spec em seis lutas. Exemplo: Arcane Mage
  −28% = ritmo −11%, casts −9%, crítico +1%, força −12%.
- **Limite: specs de pet.** Só 12 a 18% do dano da Demonology sai de uma habilidade com o mesmo nome do cast
  (Havoc 31%, Frost Death Knight 32%). Nelas, a causa Casts não é confiável.
- **Crítico numa janela é ruidoso:** 100 a 250 golpes por janela. Cinco pontos de diferença podem ser acaso.
- **Nos 15 s depois dos cooldowns principais, o dano é de 2 a 4 vezes a média.**
- **Trecho de perda × burst ganho (2026-12-25).** 144 comparações da mesma spec em duas noites: em 62, algum
  trecho marcado como perda caía com metade ou mais num burst da referência que o jogador tinha ganhado. Com a
  regra de "Onde perdeu dano", nenhuma. 133 das 144 ainda mostram três momentos.
- **Janela cortada (2026-12-25).** Nas mesmas 144, 14 tinham um burst em que a janela da referência acabou antes: a
  aba Bursts dava uma diferença e Cooldowns dizia "cortado" (16 usos). Agora as duas dizem "cortado". Em outros 11
  pares a referência morreu no meio da janela, e eles também deixam de ser comparados.
- **A sua morte num cooldown sem burst (2026-12-25).** Em 178 comparações, 19 usos diziam "cortado" por causa dela.
  Agora os 19 mostram a perda. Nenhuma janela em que a luta acabou ou a referência morreu passou a ser comparada.
- **O maior momento (2026-12-25).** Em 83 das 144 ele é um burst, e "Onde perdeu dano" não o mostrava. Agora mostra.
- **Dano em escudo de inimigo (2026-12-25).** O app contava só o que tirava vida. Com o escudo, o dano da raide
  subiu 15,5% no Vashnik, 8,2% no Ula'tek mítico, cerca de 4% no Nek'zali e 3% no The Coiled Altar.

### As quatro causas

Conta em `src/lib/causes.ts`, pura e testada. Usa os dois no mesmo tempo vivo. Para cada lado: `D` é o dano
por segundo, `n` os casts por segundo das habilidades do guia da spec (`rotations/`), e `B` o dano por segundo
sem o bônus do crítico (`D` − metade do dano crítico).

| Causa | Razão entre você e a referência | Números ao abrir |
| :--- | :--- | :--- |
| **Ritmo** | casts por segundo | parado, intervalo entre casts, andando, casts por minuto |
| **Casts** | dano por cast da **sua** escolha ÷ o da escolha **dela**, os dois com o dano por cast **dela** | nota da rotação, habilidade com a maior falta, procs perdidos, usos do cooldown principal |
| **Crítico** | `D/B` seu ÷ `D/B` dela | % de golpes críticos, status, % nos bursts, % do dano |
| **Força do golpe** | o que sobra | item level, status com a maior falta, % do dano dentro dos bursts, poções e Power Infusion |

- O produto das quatro razões é a razão total. Para virar dano por segundo que **soma**, cada causa vale
  `(D₁ − D₂) ÷ ln(D₁/D₂) × ln(razão)`; com os dois iguais, o fator é `D₁`.
- **Cobertura:** se menos de metade do dano da referência sai de habilidade do guia com cast, Casts e Força
  viram uma causa só, **Golpes e pets**.
- **Selo do crítico:** "sorte" quando o efeito no dano cabe no que o acaso explica (2 desvios); "status"
  quando passa disso e o status de crítico difere 5% ou mais no mesmo sentido; sem selo nos outros casos
  e abaixo de 0,5% do dano da referência.
- **Contagens** (cooldown principal, poções, Power Infusion, dano nos bursts) valem no tempo em que os dois
  estavam vivos. A poção tomada antes do pull conta: o núcleo a vê pela saída do buff.
- Força é resto de conta. A tela mostra os números ao lado, sem dizer que um item específico causou a perda.

### Dados novos

| Onde | Campo | Para quê |
| :--- | :--- | :--- |
| `rotations/*.yaml` | `burst: true` na habilidade; `burst_buffs` na spec, para o que entra sem cast no log (Void Metamorphosis); `burst_ms` na spec (padrão 20000) | O que abre uma janela e quanto ela dura |
| `SpellAmount` (`report.rs`, `types.ts`) | `hits`, `crits`, `critAmount`, opcionais | Causa Crítico |
| `SpellCasts` | `guide`, opcional: a habilidade é do guia da spec | Ritmo e Casts |
| `PlayerStats` | `bursts`, opcional: início, cooldowns, dano, golpes, críticos e dano por habilidade | Aba Bursts |
| `data/consumables.json` | `combat_potion`: ids e nomes das poções de combate | Poção tomada antes do pull |

- Outro cooldown de burst com a janela aberta entra nela, sem esticar. Assim um Kingsbane 8 s depois do
  Deathmark não vira um burst a mais e não desalinha o pareamento por ordem.
- O núcleo guarda o burst já somado, com as 8 habilidades de mais dano, e não o dano por segundo: 56 KB num
  pull de 7 minutos com 25 jogadores. A versão enxuta da Evolução não leva os bursts.
- `src/lib/guildCodec.ts` leva os campos novos no JSON dos jogadores, sem mudança de formato (as
  habilidades do guia numa lista ao lado dos casts, que são binários). Noite antiga sem eles abre como hoje.
- Marcar as 27 specs de dano e conferir: `scripts/rotation/burst-check.mjs` lista, por spec, os cooldowns com
  os quais o dano sobe. OK quando o marcado sobe 1,2 vez ou mais e nenhum outro do guia (recarga de 40 s ou
  mais, 10 usos ou mais) sobe 1,5 vez fora das janelas; REVISAR quando não; SEM DADO sem usos nos logs.

### Dano em escudo de inimigo

O dano em inimigo é o golpe sem o overkill mais o que o escudo absorveu, como no Warcraft Logs. O golpe
absorvido inteiro também conta: no log ele é um `*_MISSED` com `ABSORB`; na API, um evento de dano com valor 0 e
`absorbed`. Vale para dano, golpes, críticos, linha do tempo e bursts. Cura, dano tomado e mortes não mudam.

- Bater num add de escudo passa a contar como raide ativa, então o tempo parado pode subir nesses bosses.
- Noite salva antes fica com o dano antigo até reanalisar. Nos bosses com escudo, não dá para comparar o DPS
  dela com o de uma noite nova.
- **Fora:** o desconto que a tabela do Warcraft Logs aplica a alguns adds do Ula'tek (Weakened Doomscale e
  Blightscale Rawling).

### Onde perdeu dano

- A perda dentro de um burst vem do par da aba Bursts (`pairBursts`). Um trecho de 15 s só vale fora deles: com
  metade ou mais dentro de um burst da referência, não conta. Assim as duas abas não se contradizem.
- A lista é uma só (`lossMoments`): os bursts e trechos com a maior perda, na mesma ordem e numeração, na aba, na
  página Você e nas imagens. Healer fica como antes, só com trechos.
- Na aba, um burst abre com as peças da aba Bursts: barras, crítico, casts e "A menos". Se os dois usaram o burst em
  horas diferentes, o gráfico marca também a janela da referência, tracejada e com o mesmo número.
- O link da página Você abre o burst na aba Bursts e o trecho em "Onde perdeu dano".
- Sem bursts lidos dos dois lados (noite antiga), valem todos os trechos.

### A referência

- **Comando novo `wcl_reference`** (`src-tauri/src/wcl_source.rs` e o worker do site): recebe o report, o
  fight, o jogador e o corte. Recebe a consulta do fight, que a tela já fez, e faz a de eventos com um filtro: os dela e dos pets, o que
  cai nela, as mortes, os casts do boss e o dano de um tank (diz quando a raide batia, com poucos eventos).
  Passa pelo `WclAnalyzer` que já existe e
  devolve o mesmo `Pull` de sempre, só com ela.
- **Na memória até fechar:** o resultado, por jogador e corte (até 40). Os eventos ficam no disco (no site, no
  IndexedDB), das 30 referências mais recentes: mudar o corte (o tempo vivo do pull) refaz a análise sem baixar,
  e reabrir o app também não baixa.
- **`src/lib/refStore.ts`:** a referência escolhida por boss, dificuldade e spec, fora da tela. Vale para o
  Desempenho e a página Você.
- **Substitui** a montagem à mão do `loadTop` para DPS e tank. Healer fica no caminho atual.
- **Na raide:** a referência já está na noite, com tudo, mas o pull dela não é recortado: a comparação é por
  segundo vivo de cada um. A escolhida sozinha viveu pelo menos 60% do seu tempo, para um pull curto, que só
  tem o burst do começo, não virar a régua; sem ninguém assim, o Desempenho escolhe entre todos.

### Tela

- **`perf/CauseCards.tsx`:** a diferença total e as quatro causas (cartão com valor, barra e uma linha), e os
  números da causa aberta em `PairBars`. Abre na causa que mais custou. Causa a seu favor em 1% ou
  mais fica em verde.
- **`perf/NightStrip.tsx`:** uma barra por pull com a % da referência no mesmo tempo. Contra um top, usa a
  linha do tempo dele no corte do seu pull mais longo: no máximo uma análise a mais, sem baixar de novo. As duas
  leituras do mesmo top vão uma de cada vez (`refStore.ts`): juntas, na primeira abertura, baixavam o log em dobro.
- **`perf/Bursts.tsx`:** o mapa (duas faixas ligadas por ordem) e uma linha por burst: horário, "+14 s" quando
  passa de 5 s, cooldowns com ícone, duas barras de dano, diferença e crítico dos dois na mesma régua, com o
  número de golpes na dica. O clique abre o `CastTimeline` que já existe e "A menos"; o ▶ do vídeo fica na linha.
  Janela cortada, de qualquer lado, aparece como "cortado", sem diferença: a luta de um dos dois acabou no meio, ou a
  referência morreu nela. A sua morte não corta, porque é ela que explica a perda. A regra é a mesma em Cooldowns,
  abrindo burst ou não. Contra um top, que só é lido até o seu tempo vivo, essa janela fecha com uma segunda leitura
  dele, até 20 s além da sua morte e sem passar do fim do seu pull (`Sample.beyond`). Só as janelas a usam.
  Burst sem par fica na lista: "não usou", com o seu dano naquele trecho, ou "só você". O da referência que
  começou perto da sua morte (menos de meia janela antes) não conta como falta.
- **`perf/DamageCompare.tsx`:** as duas barras, a diferença e o crítico numa peça só, usada na aba Bursts, nos
  momentos de "Onde perdeu dano" e na janela de um cooldown. O crítico só existe dentro de um burst. Fora dele, o
  dano vem da linha do tempo de 5 s: o do uso de um cooldown leva "≈", e nenhum crítico é estimado.
- **`perf/CastTimeline.tsx`:** até 640 px, o nome e a contagem ficam acima da faixa. No teclado, cada faixa é uma
  parada do Tab; ← →, Home e End andam pelos casts.
- **Janela de um cooldown:** o uso que abre um burst seu se compara com o par dele na aba Bursts (`pairedWindow`), para
  as duas abas darem a mesma diferença. Os outros usos ficam com o uso mais perto no tempo.
- **Tempo parado:** sempre listrado, no gráfico e nos casts. A referência aparece pelo nome.
- **`perf/Character.tsx`:** itens diferentes numa tabela (o seu, a diferença de item level e o da referência na
  mesma linha), status em barras, buffs, consumíveis e talentos. Sai do rodapé
  da aba Casts.
- **Casts:** ganha os cartões "com o proc ativo" (`DecisionCards`, hoje só do robô).
- **Para o próximo pull:** a mesma lista, à esquerda dos números da causa (pedido do desenvolvedor).
- **Você (`SoloPullView.tsx`):** "Onde você perdeu dano", com o gráfico e até três momentos: os bursts e
  trechos com a maior perda, sem sobrepor. `onOpenPerf` passa a levar também o burst ou o trecho.
- **Robô:** `BotComparison` monta a referência com `botSample` e usa as mesmas causas e abas. A ficha da
  simulação fica recolhida. O robô não dá golpes críticos por janela: o crítico some, sem número inventado.
  Os bursts dele abrem só com os cooldowns que abriram os seus.
- **Imagens de compartilhar (`PerfCard`, `SoloCard`):** as peças da tela, sem botões nem dicas de clique. O resumo
  traz "Onde você perdeu dano"; o completo abre todos os bursts e os cooldowns.

### Utilidade e raciais

- Poção de vida e Healthstone não se comparam (`isHealthConsumable`).
- Utilidade não se compara com a referência: movimento, CC, buffs de raide, defensivos, Bloodlust e racial sem dano
  (`isUtility`). A lista de cooldowns da classe vale mais: Spirit Link Totem é cooldown do healer.
- Racial de dano só se compara entre dois da mesma raça. O log não diz a raça: a prova é ter usado uma racial dela.
- Vale em "Para o próximo pull", Cooldowns, na causa Casts e em "A menos", dos bursts e dos trechos
  (`comparableCast`). As faixas de casts mostram tudo.
- Medido em 154 comparações da mesma spec, em duas noites: Cooldowns tinha 386 linhas de utilidade e 60 de racial de
  outra raça; "Para o próximo pull", 85 e 28; "A menos", 123 de utilidade. Agora, nenhuma.

Racial que só um dos dois tem não abre burst: só abrem janela as habilidades com `burst: true` e os
`burst_buffs` do guia da spec.

## Alternatives Considered

- **Parear pelo horário mais próximo.** Descartada pelo desenvolvedor: "a gente tem que comparar o primeiro
  burst com o primeiro burst". O horário diferente vira aviso.
- **Só somar o crítico à montagem atual** (tabela com `critHitCount`). É mais barato de fazer, mas a referência
  continuaria sem tempo parado, movimento, procs e nota, e a causa Ritmo não teria explicação.
- **Baixar o fight inteiro da referência.** Mais de 580 mil eventos em vez de 10 a 28 mil.
- **Guardar dano e golpes por segundo no núcleo.** Permitiria mudar a janela sem reanalisar, mas pesa mais em
  toda noite salva e publicada.
- **Usar a lista de cooldowns do TypeScript para o burst.** Falha em três specs, e o núcleo não a enxerga.
- **Texto que explica a causa.** O pedido é bater o olho. As barras dizem o mesmo.

## Non-Functional Requirements

- **Rede:** nada é baixado ao trocar de pull, jogador da mesma spec ou aba. Até 10 pontos por referência.
- **Tempo:** trocar de pull com a referência na memória em menos de 1 s.
- **Tamanho:** o JSON do pull cresce até 5%.
- **Compatível:** noite antiga, noite da guilda e site sem Warcraft Logs abrem sem erro, com o que têm.
- **Acessível:** abas e linhas com teclado; cada barra com os dois números no `aria-label`; diferença com
  sinal e texto, nunca só cor.
- **Idiomas:** pt-BR e inglês na mesma mudança; habilidades e bosses em inglês. Habilidades são casadas pelo
  id, porque o report pode vir em outro idioma.
- **Privacidade:** a consulta leva só dados públicos da referência.

## Detailed Implementation Plan

1. **Núcleo:** crítico em `SpellAmount`, `burst` e `burst_ms` em `rotation.rs`, `bursts` no `PlayerStats`,
   `types.ts` e codec da guilda.
2. **Dados:** `burst-check.mjs` e a marca nas specs de dano; passo novo na skill `rotation-refresh`.
3. **Referência:** `wcl_reference` no app e no site, `refStore.ts`, e o `loadTop` de DPS e tank por ele.
4. **Contas:** `causes.ts`, pareamento por ordem e momentos de maior perda.
5. **Tela do Desempenho:** causas, noite, Bursts, Personagem, Casts.
6. **Página Você** e o link até o burst.
7. **Robô** e imagem de compartilhar nas peças novas; o que ficou sem uso sai.
8. **Docs:** APP-MAP, USAGE (pt e en), CONTRIBUTING (o campo `burst`).

### Verification Plan

- **Rust:** crítico por habilidade; janela com cooldowns juntos e no corte; toda spec de dano com
  pelo menos um `burst`.
- **TypeScript:** as causas somam a diferença (inclusive iguais e com ganho); cobertura baixa junta duas;
  selo de sorte e de status; pareamento por ordem com sobra dos dois lados; janela cortada de cada lado, em Bursts e
  em Cooldowns; os mesmos momentos na aba e na página Você; utilidade e racial de outra raça fora
  de cooldowns, causas e "A menos"; codec ida e volta, com e sem os
  campos.
- **Contra a luta inteira:** o teste do recorte refeito com três lutas de bosses diferentes. Dano, casts e
  golpes iguais; tempo parado a até 2% da luta.
- **Contra o Warcraft Logs:** dano e críticos de três bursts conferidos à mão.
  Refeito com o dano em escudo (2026-12-25), contra os eventos da API: 104 de 106 janelas exatas em dano, golpes
  e críticos, em cinco lutas; as outras duas, no Ula'tek mítico, diferem em um golpe. O total da luta bateu nos 11
  jogadores conferidos.
- **Sem baixar de novo:** contar as consultas ao passar por todos os pulls da noite.
- **No navegador e no app instalado:** Tops, Na raide e Robô; DPS, tank, healer e Augmentation; noite antiga;
  celular; teclado.
- Antes de aprovar a feature: a auditoria do design contra o código, com o prompt da variante de design de
  [egm-adoption.md](egm-adoption.md), num subagente comum só de leitura.
