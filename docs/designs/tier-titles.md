# Títulos do tier: um título para cada jogador da prog

* **Author:** @keter45
* **Status:** Implemented
* **Date:** 2026-12-01 (pedido do desenvolvedor depois da v0.62.1: "vamos dar um titulo para cada um dos
  jogadores que participou esse tier com base nos nosso dados, pode ser piada, bom ou ruim, deixo a
  criatividade com voce"; aprovado em 2026-12-01 com subtítulo e o motivo na tooltip: "Aprovo")

Convenção: títulos do template em inglês; o resto, em português.

## Overview

A tela Tier ([tier-review.md](tier-review.md)) ganha a seção **Títulos do tier**: cada jogador que
apareceu em algum pull da prog recebe um título só dele, escolhido pelo número em que ele mais se
destaca no tier (bom ou ruim), com o número embaixo. Quem jogou pouco ganha um título de "participação".
Os títulos entram no compartilhar ([tier-share.md](tier-share.md)) como um cartão a mais.

## The Problem

Os Prêmios do tier mostram o top 3 de 16 critérios: no máximo umas 30 vagas, e quem não é extremo em
nada não aparece. O pedido é o contrário: **todo mundo** aparece, cada um com uma frase sobre o tier dele.

## Goals

1. Todo jogador da prog (os 40 da Dynamic) com um título, sem repetir título. Só podem repetir a
   participação especial (mais de 9 jogadores abaixo de 10%) e a Engrenagem da raide (sobra).
2. O título vem dos dados (o número aparece embaixo), não de sorteio: rodar de novo dá o mesmo.
3. Bom ou ruim, no tom dos memes e prêmios: brincadeira de guilda, sem ofensa.
4. Visual curto: nome na cor da classe, o título grande e um **subtítulo** (a piada que explica o
   título); o **motivo** com os números fica na tooltip (pedido: "alem do titulo podemos colocar na
   tooltip o motivo do titulo ou uma subtitulo").
5. Textos em pt-BR e inglês.

## Non-Goals

- Título por boss (os cartões de boss já têm estrela e nêmesis).
- Escolher ou editar títulos à mão na tela.
- Healers com critério próprio (o placar do tier não separa healer; fica para depois).

## Open Questions

1. **Corte de quem "jogou pouco".** Proposta: menos de 10% dos pulls da prog = participação especial
   (8 jogadores na Dynamic). Quem tem 10–50% entra na comparação sem desconto e tem também a família
   de reserva (nota + 0,3).
2. **Entra no vídeo?** Proposta: não; o vídeo segue com os 4 cartões do resumo. Os títulos entram na
   imagem da página inteira e como um cartão no Discord (resumo e completo).

## Critical User Journeys

### CUJ 1: ver os títulos

Na tela Tier, depois dos Prêmios, a seção **Títulos do tier** mostra todos os jogadores, de quem mais
jogou para quem menos: nome (cor da classe), título e subtítulo ("Só pode haver um... e está vivo").
Passando o mouse (ou com o foco do teclado), a tooltip mostra o motivo com os números: "0,06 mortes por
pull · a raide: 0,15 · jogou 98% da prog".

### CUJ 2: mandar para a guilda

No Compartilhar, o cartão **Títulos do tier** vai numa mensagem própria no Discord e entra na imagem da
página inteira.

## Technical Plan

### Dados

O placar do tier (`tierBoard` em `src/lib/trends.ts`) com corte 0: todos os jogadores, com pulls, nota,
mortes, mortes com defensivo livre, primeira morte, erros de mecânica, dano evitável tomado, wipes
causados e tank; e a lista "caiu de rendimento" do placar com corte de 50%.

### Escolha (`tierTitles` em `src/lib/tierReview.ts`, puro e testado)

1. Participação = pulls do jogador / pulls da prog. Menos de 10%: participação especial (passo 5).
2. Para os outros, cada critério vira um desvio da média do grupo (z): nota, mortes, primeira morte,
   mortes com defensivo livre (fração das mortes), erros de mecânica e dano evitável (sem tanks), wipes
   causados, participação (só ≥ 90%). Tank: família própria pela nota (+0,5) e pelos erros; quem caiu
   de rendimento no placar de 50% vale 1; os "reservas" (< 50%) têm família própria pela nota (+0,3).
3. Cada família de título tem 2 ou 3 nomes, do mais forte ao mais fraco (tabela abaixo).
4. Atribuição gulosa: todos os pares (jogador, família) com z > 0, do maior para o menor; o jogador
   leva o próximo nome livre da família e sai da fila. Ninguém repete título.
5. Participação especial: o de maior nota leva "Veio, carregou e foi embora"; os outros, na ordem da
   nota, levam os nomes da lista de participação.
6. Sobrou alguém sem família com z > 0 (grupo muito parelho): "Engrenagem da raide".

| Família (critério) | Nomes (pt) | Nomes (en) |
| :--- | :--- | :--- |
| nota alta | Cérebro da raide · Nota de professor · Aluno exemplar | The raid's brain · Teacher's grade · Model student |
| nota baixa | Em treinamento · Aprendendo na marra · Versão beta | In training · Learning the hard way · Beta build |
| poucas mortes | Highlander · Pele de dragão · Difícil de matar | Highlander · Dragonhide · Hard to kill |
| muitas mortes | Inspetor de chão · Abraça o chão · Sócio do spirit healer | Floor inspector · Floor hugger · Spirit healer regular |
| primeira morte | Detector de minas · Vai na frente testar · Abre-alas | Mine detector · Goes first to test it · Trailblazer |
| morreu com defensivo livre | Morreu rico · Defensivo de enfeite · Guardou para o próximo tier | Died rich · Decorative defensive · Saved it for next tier |
| poucos erros (sem tank) | Leu o guia duas vezes · Decorou a luta · Mecânica no sangue | Read the guide twice · Knows the fight by heart · Mechanics in the blood |
| muitos erros (sem tank) | Mecânica? Que mecânica? · Freestyle · Interpretação livre do guia | Mechanics? What mechanics? · Freestyle · Loose reading of the guide |
| pouco dano evitável | Dança na chuva sem se molhar · Liso · Escorregadio | Dances in the rain, stays dry · Smooth · Slippery |
| muito dano evitável | Esponja oficial · Para-raios · Ímã de dano | Official sponge · Lightning rod · Damage magnet |
| muitos wipes causados | Botão de reset · Apertou o F · Gatilho do wipe | Reset button · Pressed F · Wipe trigger |
| poucos wipes causados | Mãos limpas · Álibi perfeito · Inocente até que se prove | Clean hands · Perfect alibi · Innocent until proven otherwise |
| participação ≥ 90% | Bateu ponto todo dia · Mobília da raide · Nunca tirou férias | Never clocked out · Raid furniture · Never took a vacation |
| tank, nota alta | Parede de concreto · Muralha | Concrete wall · The wall |
| tank, muitos erros | Tank aventureiro · Tank turista | Adventurous tank · Tourist tank |
| caiu de rendimento | Cansou no final · Gás acabou | Ran out of steam · Out of gas |
| reserva (< 50%), nota alta | Reforço de luxo · Reserva de ouro | Premium sub · Golden bench |
| sobra (nada acima da média) | Engrenagem da raide | Raid cog |
| participação < 10% | Veio, carregou e foi embora · Participação especial · Turista de luxo · Visita relâmpago · Apareceu no Discord · Estagiário de verão · Passou para dar oi · Figurante · Cameo do diretor | Came, carried and left · Special guest · Luxury tourist · Flying visit · Showed up on Discord · Summer intern · Just stopped by · Extra · Director's cameo |

Cada família tem um **subtítulo** (a piada, igual para os nomes da família) e um **motivo** com o número
do jogador, a média da raide e a participação ("0,06 mortes por pull · a raide: 0,15 · jogou 98% da
prog"); na participação especial, "N pulls (X% da prog)"; em "Bateu ponto", só a participação e a
média da raide ("98% dos pulls da prog · a raide: 61%"); em "Cansou no final", a nota no começo e no
fim ("nota 90 no começo e 78 no fim da prog · jogou 78% da prog").

| Família | Subtítulo (pt) | Subtítulo (en) |
| :--- | :--- | :--- |
| nota alta | Jogou a prog como quem lê a resposta no fim do livro. | Played the prog like reading the answers at the back of the book. |
| nota baixa | Cada wipe é uma aula. Presença em todas. | Every wipe is a lesson. Perfect attendance. |
| poucas mortes | Só pode haver um... e está vivo. | There can be only one... still standing. |
| muitas mortes | Conhece cada pedra do chão da raide. | Knows every stone on the raid floor. |
| primeira morte | Alguém tinha que descobrir onde a mecânica bate. | Someone had to find out where the mechanic hits. |
| morreu com defensivo livre | Os CDs voltaram intactos para a mochila. | The cooldowns went back to the bag untouched. |
| poucos erros | A mecânica passou e nem deu tempo de piscar. | The mechanic went by without a blink. |
| muitos erros | O guia é uma sugestão. | The guide is a suggestion. |
| pouco dano evitável | O dano procurou e não achou. | The damage went looking and found nobody. |
| muito dano evitável | Se tem dano no chão, foi encontrado. | If there's damage on the floor, it got found. |
| muitos wipes causados | Quando cai, a raide cai junto. | One goes down, the whole raid follows. |
| poucos wipes causados | O wipe aconteceu, mas o culpado foi outro. | The wipe happened, but someone else did it. |
| participação ≥ 90% | Nem quinta-feira com chuva tirou da raide. | Not even a rainy Thursday meant skipping raid. |
| tank, nota alta | O boss bateu e ficou com a mão doendo. | The boss hit hard and hurt its own hand. |
| tank, muitos erros | Levou o boss para conhecer a sala inteira. | Took the boss on a tour of the whole room. |
| caiu de rendimento | Começou o tier no 220V e terminou no 110V. | Started the tier at full power and ended on battery saver. |
| reserva, nota alta | Veio pouco, mas quando veio, entregou. | Didn't come often, but delivered every time. |
| sobra | Sem exagero para nenhum lado: a raide gira em volta. | Nothing extreme either way: the raid turns around them. |
| participação < 10% | Esteve aqui. Temos o log para provar. | Was here. We have the log to prove it. |

(Os subtítulos não usam pronome do jogador, nas duas línguas.)

### Prévia com os dados da Dynamic (01/12, 762 pulls de prog, 40 jogadores)

Antithesis: Bateu ponto todo dia · Shufflezin: Mobília da raide · Phënomz: Highlander · Shamazinea:
Difícil de matar · Happynes: Pele de dragão · Rainface: Sócio do spirit healer · Kuraa: Vai na frente
testar · Reidane: Tank aventureiro · Hazuki: Cérebro da raide · Limamaria: Inocente até que se prove · Maravalhas:
Morreu rico · Thigaz: Mãos limpas · Markíno: Cansou no final · Viviäni: Em treinamento · Vessinir: Abraça o
chão · Drambrew: Apertou o F · Varggass: Gatilho do wipe · Eternål: Nota de professor · Darq: Detector de
minas · Aspectallus: Ímã de dano · Anaxxi: Abre-alas · Zerokis: Reforço de luxo · Poisonlock: Mecânica no
sangue · Spieli: Reserva de ouro · Sukidruid: Esponja oficial · Portallus: Decorou a luta · Bettaozor:
Dança na chuva sem se molhar · Pjl: Leu o guia duas vezes · Divo: Álibi perfeito · Ravenzao: Botão de reset
· Vessinia: Inspetor de chão · Dhknul: Para-raios · Lahudmønster: Veio, carregou e foi embora · os outros 7
com menos de 10%: títulos de participação.

### Tela e compartilhar

- `TierTitles` em `src/components/TierPanels.tsx`: grade de cartões pequenos (nome na cor da classe,
  título em `--font-display`, subtítulo em `small`; o motivo na tooltip do cartão, com `title` e
  `aria-describedby` para o teclado e o leitor de tela), na ordem da participação; os títulos "ruins" com o
  tom de wipe, os bons com o de kill, a participação neutra (sem faixa colorida lateral: regra 5).
- Seção depois dos Prêmios na `TierView`.
- `tierCards` ganha o cartão `titles` (resumo e completo), depois dos prêmios; o vídeo não muda. A
  imagem não tem tooltip: no cartão de compartilhar, o motivo aparece embaixo do subtítulo, em letra
  menor.
- Textos e nomes em `TierView.i18n.ts`.

## Alternatives Considered

- **Um título por critério (só o mais extremo).** Dá ~16 títulos e repete a ideia dos Prêmios; metade da
  raide fica de fora.
- **Título repetido permitido** (cada um leva o do critério em que mais se destaca). Mais simples, mas
  na Dynamic 8 pessoas viravam "Engrenagem da raide" e 11 "Reserva de confiança": as famílias com 2–3
  nomes resolvem isso.
- **Sorteio entre os títulos possíveis.** Mudaria a cada abertura e não daria para explicar o porquê.

## Non-Functional Requirements

- Cálculo puro sobre o placar que a tela já monta (sem busca nova); menos de 50 ms.
- Determinístico: empate desfeito pelo nome.
- Bilíngue; nomes de jogador na cor da classe; acessível (o título e o porquê são texto).

## Detailed Implementation Plan

1. `tierTitles(all, eligible)` em `tierReview.ts` + catálogo de famílias (chaves) e testes em
   `tierReview.test.ts` (todo mundo com título, sem repetir, participação < 10%, tank só em família de
   tank, determinismo).
2. Nomes e porquês em `TierView.i18n.ts` (pt e en).
3. `TierTitles` em `TierPanels.tsx`, seção na `TierView`, estilos `.tier-title*` em `styles.css`.
4. Cartão `titles` em `TierCard.tsx`/`tierCards` e teste em `TierCard.test.tsx`.
5. Docs: guia de uso (pt e en) e APP-MAP.

### Verification Plan

- `npx vitest run src/lib/tierReview.test.ts src/components/share/TierCard.test.tsx`.
- `npm run typecheck`.
- Tela e imagem conferidas no navegador de desenvolvimento com o histórico da Dynamic.
- Auditoria do design contra o código com o prompt de design de `egm-adoption.md`, num subagente só de
  leitura, antes de aprovar a feature.
