# Replay: como medir e desenhar as habilidades do boss

O replay é um motor para todos os bosses, os de hoje e os que vierem. O Coiled Altar (21/10/2026) foi
o primeiro boss a passar por ele inteiro; os números dele estão em
[coiled-altar-replay-audit.md](coiled-altar-replay-audit.md). O Twin Fangs e o Vashnik vieram depois,
com o mesmo método ([twin-fangs-vashnik-replay-audit.md](twin-fangs-vashnik-replay-audit.md)), e o
Ula'tek em 09/11 ([ulatek-replay-audit.md](ulatek-replay-audit.md)). Aqui
ficam as regras e o método, que valem para qualquer boss.

## Princípios do motor

1. **Boss é dado, não código.** Tudo que um boss mostra no mapa sai da regra dele
   (`encounters/<raid>/<boss>.yaml`: `cone`, `ground`, `area`, `soak`, `blast`, `line`, `pool`,
   `waves`, `pickup`, `unit_aura`, `detect.orbs`, `detect.gaze`, `detect.assign`, `units.replay`) ou de um arquivo de dados
   (`data/arenas.json`, `data/defensives.json`, `data/utility.json`). Quando um boss pede algo que não
   existe, crie, pelo [Fluxo de feature](CONTRIBUTING.pt-BR.md#fluxo-de-feature) (critério b), um campo
   genérico novo, pensando em como outro boss usaria, nunca um `if` para aquele boss. Suposições de mecânica (a poça some quando a fase troca) viram opção da regra.
2. **O log manda; o resto é hipótese.** Tooltip, guia, outro site: servem para saber o que procurar.
   O número vem do log (o Widow's Kiss diz 40 jd e o log mostra 45). Anote de onde veio cada número
   (data, logs, quantos casos) no comentário da regra.
3. **Medir com o que aconteceu e com o que não aconteceu.** Onde alguém tomou dano mostra onde a raide
   estava, não onde a habilidade estava. Compare quem tomou com quem estava perto e não tomou; separe
   por vez que o cast sai e por fase.
4. **O que não pode sair da arena calibra a arena.** Orbs, adds, fantasmas, machados: 100% dentro do
   chão. Só player aparece fora, e aí está caindo. A exceção é quem vive fora do chão de verdade (o
   boss que nada no ácido em volta da plataforma, o add que sai do poço): `offFloor` na arena, depois
   de olhar o desenho das posições.
5. **Sem posição no log, inferir com o que o log dá, e dizer que é inferido.** A posição de quem pegou
   é a do fragmento; a viagem pelo portal dá as duas pontas; o caminho do fantasma é simulado.
6. **É replay: o futuro está no log.** Contagem até o soak, o próximo frontal, o próximo cast. Só não
   conte até o que depende da raide (o boss zerar não tem hora marcada).
7. **Animação pela hora do replay, nunca por CSS.** O slider, a pausa e os clipes desenham igual.
8. **Tudo liga e desliga, e a escolha fica salva.** Cada camada nova entra num menu do mapa (Camadas,
   Áreas, No chão).
9. **Texto genérico, nome do boss só no dado.** O motor fala de "orbs", "o que pegar", "poça"; o nome
   da habilidade vem da regra (e sempre com ícone, nas duas línguas).
10. **Confira a premissa antes de desenhar.** A unidade tem posição no log? O dano cai mesmo com a
    distância? A aura da regra é a do player ou o cast? Um desenho em cima de premissa errada engana
    mais que nenhum (o círculo da Caustic Explosion diria "afaste-se", e o dano é igual a 5 ou a 50 jd).
11. **Cada coisa nova vem com teste** (no Rust, a captura; no front, a conta) e com a auditoria do boss
    dizendo o que foi medido e o que ficou de fora e por quê.
12. **Legível em qualquer tamanho de mapa.** Texto em px de tela, não do mapa; nomes sem um em cima do
    outro, por prioridade; uma etiqueta por mecânica, não uma por player. Detalhes em "Desenhar".

## Medir

### A imagem da arena: no projeto

A imagem do raidplan.io fica em `public/arenas/<encounter>.webp` (`image` em `data/arenas.json`; a URL de
origem em `source`). O `arena-fit --write` grava a imagem junto com o encaixe, e o `npm run arenas:images`
baixa as que faltam (com os ids, `-- 3420 3455`, baixa de novo: o raidplan trocou a versão). O app e o site servem a imagem da mesma origem: sem
depender do raidplan na hora de usar, e o clipe pode desenhá-la (o CDN do raidplan não manda CORS). O mapa
dá o crédito no canto ("Mapa: RaidPlan.io"). Design: [web-clip-arena.md](designs/web-clip-arena.md).

### O tamanho da arena: pelo que nunca sai dela

O encaixe da imagem (`scripts/arena-fit.mjs`) usa onde os players pisaram. Quando a raide evita a
borda (poças nas laterais, como no Altar), os pisões encolhem a plataforma: o Altar saiu com 83 jd de
lado e tem 100,8.

- Confira com as unidades que não podem sair da arena: orbs, fantasmas, machados, adds. Todas as
  posições delas no log têm que cair dentro do chão. Só players aparecem fora, e aí estão caindo.
- Se algo fica fora, meça a largura pelos extremos dessas unidades e trave em `spanYd` no
  `arena-fit.mjs`: a escala fica fixa e só a posição é procurada.
- `node scripts/arena-check.mjs <log> <encounter> --draw <saída.svg>` faz a conta por tipo de unidade
  (quanto ficou fora, até onde, quanto no buraco) e desenha as posições em cima da imagem. Olhe o
  desenho antes de mexer no chão: no Twin Fangs os dois bosses ficam 100% fora, mas é o certo (eles
  nadam no ácido em volta da plataforma, e os Spawns saem do poço do meio). Esses vão em `offFloor`
  (ids de npc) na arena, e a conferência passa a dizer FORA OK.

### Arena com uma fase fora da sala principal: a sala inteira

Quando uma fase leva a raide para fora da imagem (a P2 do Ula'tek, nas bordas dos lados), troque pela
imagem da sala inteira do raidplan (o seletor "Map" do editor tem as variantes; "Full Room") em vez de
ignorar quem sai (`core`). A escala e a posição vêm da imagem que já encaixava: meça a mesma peça (o
octógono do meio) nas duas imagens e grave como `fixed`. O que não é chão (veneno, água) vira `holes`,
e quem vive nele vai em `offFloor`. A nota do `arena-fit` cai (o F1 conta o chão que a raide não
usa), então a arena ganha `anchored: true`.

### Arena com a raide numa parte da sala: lugares que o log fixa

O encaixe pelos pisões assume que a raide anda pela sala toda e que a imagem tem o norte para cima. No
Vashnik as duas coisas falham: a luta fica só na metade das fontes (laranja e roxa), e a sala é girada
no mundo (-58,4°; a imagem do raidplan segue a sala, não o norte). O encaixe espalhou a raide pela sala
inteira (17,7 px/jd, norte para cima). Um segundo encaixe, pela região da luta com giro de 90°, também
errou (13,4 px/jd): os Burning Venom não nasciam na fonte de fogo. O que acertou:

1. **Lugares que o log fixa**, cada um com um add que nasce ali: a primeira posição de cada add, voltando
   o caminho até a primeira linha dele (velocidade dos primeiros 1,5 s). Os Shrouded Venom nascem onde o
   boss é tankado, na fonte de sombra (465; -329); os Burning Venom vistos mais cedo, na de fogo (395;
   -287; eles andam 1,6 jd/s); o Clotting Venom, na de sangue (489,6; -206,8).
2. **Semelhança pelos três pares** (lugar no log × fonte na imagem), com giro livre: deu -59° e 9,4 px/jd,
   cada fonte a até 5 jd. Giro que não é múltiplo de 90° é o sinal de sala girada no mundo; as ondas da
   Plague Froth (nos eixos do mundo) aparecem na diagonal da sala, como no Hexweaver.
3. **Refino pelas paredes:** escala, giro e posição para os pisões ficarem dentro do contorno da sala,
   com as fontes perto: 98,9% dentro, cada fonte a até 6 jd (os adds nascem na frente dela).
4. **Confira:** `arena-check` (players fora: 1,66% → 0,24%; boss e adds: 0%) e o desenho dele.

A transformação vai fixa no `arena-fit.mjs` (`fixed: { rotation, s, u, v, cx, cy }`, com o contorno da
sala em `poly`), e a arena ganha `rotation` (graus; o app gira a imagem), `anchored: true` (o `fit` é a
parte dos pisões dentro da sala, e o `replay:check` não cobra os 0,9 do encaixe pelos pisões) e `marks`
(lugares com nome, como as fontes; camada "Lugares da sala") em `data/arenas.json`.

### Poça em lugar fixo da sala: quem tomou e quem não tomou

Os ticks mostram onde a raide estava, não onde a poça estava: olhar só para eles engana (no Altar, a
primeira análise concluiu que nenhum círculo servia).

1. Em janelas de 1 s a partir do cast que abre a poça, guarde a posição de cada player vivo e se ele
   tomou tick ou não.
2. Procure centro e raio (e a simetria: dois lados, topo/baixo, anel) que melhor separam os dois
   grupos. Nota: índice de Youden (acertos dentro + seguros fora − 1). No Altar, dois círculos
   laterais deram 0,41 contra 0,13 dos outros formatos.
3. Separe por vez que o cast sai: o tamanho pode mudar (no Altar, a 1ª poça deixa um corredor de
   10 jd; da 2ª em diante elas se encontram no meio).
4. O tempo (atraso e duração) vem dos ticks contados a partir do cast.
5. Vira regra `pool` na mecânica: `cast_id`, `delay_s`, `duration_s`, `grow_s` e um `shapes` por vez,
   com os centros nas coordenadas do log. Com `ends_on_phase_change: true` a poça some na troca de
   fase; sem o campo, ela fica até o fim de `duration_s`.
6. Procure o mesmo formato em outras fases: no Altar, o Defiled Ground da P3 é a mesma poça lateral,
   aberta por cada Defilement (18 de 21 contatos dentro do modelo). Pouco dado de uma fase? Confira o
   modelo de outra fase contra os contatos dela em vez de medir do zero.

### Área em volta de quem tem o debuff: por pulso

DoT que pega quem está perto do marcado (Coiling Ichor, Plague Froth): o raio sai de cada **pulso**,
não de janelas de 1 s. Os ticks de um portador caem no mesmo ms; em cada lote, quem tomou e quem
estava a até 25 jd do portador e não tomou, pela distância ao portador mais perto. Youden escolhe o
raio. Janelas de 1 s misturam o segundo do pulso com o segundo sem pulso e jogam o "não tomou" para
dentro do círculo (deu 26% de falso positivo no Coiling Ichor; por pulso, 14%). Separe pela idade do
debuff para ver se a área cresce.

Antes de desenhar uma área de "afaste-se do marcado", confira se o dano cai mesmo com a distância:
dano bruto (o `baseAmount`, antes da mitigação) por faixa de 5 jd. A Caustic Explosion do Vashnik dá
~222k de 0 a 55 jd: o guia fala em queda, o log não mostra, e o mapa fica sem círculo.

### Soak que acerta o raid inteiro: pela aura de quem soakou

Quando o soak só reduz o dano e todo mundo toma (Spectral Coils do Ula'tek), quem tomou não diz quem
estava no círculo. Use a aura que cai só nos soakers (Soul Constrictor) no mesmo ms do dano: o dano no
raid traz a posição exata de todos naquele instante. Por impacto, o meio é a média dos soakers; o raio
é onde os soakers acabam e os outros começam. Se o círculo fica a uma distância fixa de quem lança,
confira a direção dele no fim do cast e use `soak.ahead`.

### Golpe na frente do boss (soak `ahead`)

Smash que cai num ponto marcado na frente do boss (Stone Breaker): compare onde o tank estava no
acerto com o ponto `posição do boss + R × (cos, sin)(direção no fim do cast)`. No Twin Fangs o tank
ficou a 0,9 jd desse ponto na mediana com R = 25, em 365 smashes. Vira `soak: { radius, players,
ahead: R }` com o `cast_id`: um círculo por cast, mesmo sem ninguém dentro, e o que ninguém pegou
aparece vazio. Nas falhas, o player mais perto do ponto dá o teto do raio.

### Ondas (`waves`)

#### Onda que sai do marcado (`aura`)

Onda não tem unidade nem posição no log: só os acertos (com a posição de quem tomou) e a aura de quem
a solta. Para achar a direção, teste hipóteses em vez de olhar histogramas: para cada base (eixos do
mundo, direção do marcado na saída, na aplicação, do boss até ele) e cada ângulo φ, conte quantos
acertos a mais de 4 jd da fonte ficam a até 2,5 jd de algum raio `φ + k·90°` de alguma fonte ativa.
Na Plague Froth do Vashnik, os eixos do mundo com φ = 0 explicam 264 de 273 acertos; um ângulo ao acaso,
176. O histograma de ângulos pelo marcado mais perto não mostrava nada: com 5 marcados ao mesmo tempo,
a fonte mais perto quase nunca é a certa.

Com a direção, a velocidade sai do envelope de baixo de "distância ao longo × tempo desde a saída" por
faixa de 250 ms (o acerto mais cedo em cada distância é a frente da onda): começa a ~4 jd e anda
~12,3 jd/s. A largura é o maior desvio de lado dos acertos (2,9 jd: 6 jd de largura). Vira `waves: {
aura, directions, angle, start, speed, width, duration_s }` na mecânica do dano da onda; o mapa mostra
as setas em volta do marcado até a saída e as barras andando, cortadas na borda da arena.

Unidade que só a onda mata e que não tem posição no log (os tumores do Vashnik) não dá para achar pela
hora da morte: cada morte cabe em ~12 pontos (5 marcados × 4 direções, dentro do chão), e as ondas
anteriores quase não descartam nenhum (eles morrem na primeira Plague Froth depois de nascer).

#### Onda de cast, direção pelos acertos (`cast_id`)

Quando a onda sai do cast de um inimigo e a direção muda de cast para cast sem estar no log (as caudas
da Ula'tek), nenhuma forma fixa explica os acertos. Confira isso antes: com o teste de hipóteses de
cima, conte quantas passagens da frente por um player acertam; se uma direção fixa explica a maioria,
use `aura` ou outra forma. Se não explica, a regra é `waves: { cast_id, speed, width, duration_s }`, e o
núcleo tira a direção dos acertos:

- cada acerto do dano da mecânica (sem tick periódico, com o `min_amount`) é candidato dos casts cujo
  raio (`start` + `speed` · tempo desde o fim do cast) passa a até 7 jd dele;
- os acertos de um cast se juntam por ângulo visto de onde ele saiu: um grupo novo começa quando o vão
  entre ângulos vizinhos passa de 6° (com a volta de ±180°);
- um acerto que serve a dois casts quase igual (menos de 3 jd de diferença) é ambíguo e só entra se
  cair a até 6° de um grupo de um só deles;
- a onda vai até o acerto mais longe do cast (de todos os grupos) mais 5 jd, sem passar de
  `duration_s`, sai no fim do cast e é marcada como
  inferida (frente tracejada saindo de um ponto).

A velocidade sai como no `aura`: o envelope de baixo de distância × tempo. A largura, pelo desvio de
lado dos acertos de um grupo. As quatro distâncias (7 jd, 6°, 3 jd e 5 jd) são do motor, em
`crates/wipe-core/src/analysis.rs` (`CAST_WAVE_*`); viram campo da regra só se outro boss pedir outro
valor. Dois casts no mesmo instante e perto (as caudas em par) deixam parte dos acertos ambígua: na
Ula'tek, ~18% (medido no [design](designs/replay-cast-waves.md)). Onda que não acertou ninguém não aparece, e o `replay:check` conta esses casts
(`castWaves`: casts, sem posição, sem acerto, com onda, acertos, ambíguos, sem cast).

### Raio de explosão: o par de danos dentro e fora

Quando a habilidade tem um dano perto e outro longe (Widow's Kiss até X jd, Widow's Touch além),
meça a distância de cada atingido até o centro (o meio do soak) e escolha o raio com menos erros
(Kiss fora + Touch dentro). O tooltip pode errar: o Kiss diz 40 jd e o log mostra 45.

### Frontal

- Desenhe como setor: a borda em arco, no alcance. O triângulo antigo esticava os cantos além do
  alcance.
- O tamanho vem dos atingidos e das contagens do log (stacks de quem toma por orb quebrado). Orbs
  não têm `UNIT_DIED`: "o orb sumiu do log" mistura orb pego com orb quebrado e não serve para medir.

### Hotfix que muda um tamanho: `history`

- Qualquer campo de uma mecânica (menos `key`, `type` e o próprio `history`) pode ter histórico por data (`history: [{ until, <campos> }]`, UTC):
  pull que começou antes de `until` usa os campos da entrada no lugar dos da mecânica (depois dos
  `overrides`). Raio de poça, de área, largura de onda, alcance de frontal: meça no log de antes e no de
  depois do hotfix, deixe o valor novo na mecânica e o antigo na entrada. Os orbs têm o seu próprio
  (`detect.orbs.before`), que continua valendo.

### O que o log não põe no chão

- **Fragmentos para pegar** (regra `pickup`): o acerto ao pegar traz a posição de quem pegou; o
  fragmento fica ali desde que o dono ganhou o debuff. As stacks iniciais do debuff não aparecem no
  log (o `SPELL_AURA_APPLIED` não traz contagem, só as quedas trazem): conte quantos faltam pelos
  fragmentos que ainda vão ser pegos.
- **Escudo ou véu num inimigo** (regra `unit_aura`): stacks iniciais vêm como vários
  `SPELL_AURA_APPLIED` seguidos; com `absorb: true`, o absorvido é a soma dos `SPELL_ABSORBED` com o id
  do escudo no campo do spell que absorveu. Guarde um ponto a cada 250 ms: são centenas de acertos por segundo.
  Quando o log só repete a mesma linha (o escudo do orb do Twin Fangs sai duas vezes no mesmo ms,
  com o mesmo valor), use `stacks: false`.
- **Inimigo sem posição enquanto o escudo segura**: todo acerto vira `SPELL_ABSORBED`, que não traz o
  bloco advanced, e a unidade só ganha posição quando o escudo cai (o Shrouded Venom do Vashnik, ~4 s
  depois de nascer). O motor põe a unidade parada no primeiro lugar conhecido desde o começo da aura
  (`unit_aura`), se ele vem até 10 s depois.
- **Unidade que o log nunca mata** (o orb do Twin Fangs, sem `UNIT_DIED`): sem regra ela fica no mapa
  até o fim. `units` com `cleared_by: <mecânica>` tira a unidade no primeiro acerto daquela mecânica
  a até o raio dela + 3 jd (o soak que limpou o orb: quem pegou estava a 4,5 jd na mediana, 99% até
  8 jd de um orb de 5 jd), e `lifetime_s` põe um teto.
  Quando a vida varia muito (o ovo do Ula'tek vive de 0 a 82 s) e o log fica até 22 s sem citar a
  unidade ainda viva, "N s sem linha" não serve: `until_last_line: true` tira a unidade na última linha
  que a cita (como source ou dest; `SPELL_AURA_REMOVED` não conta, porque os debuffs dos players caem
  depois). Isso serve para todo jeito de sair (pego, quebrado, virou outro add), porque a última linha
  vem antes do add que nasce. Quando alguém pega a unidade e ganha uma aura, mas os DoTs ainda batem nela
  por uns 2 s, `cleared_by_aura: { aura, radius, within_s }` a tira antes, na hora da aura. A aura não diz
  qual unidade foi pega (vem do boss), então vale a mais perto do player, até `radius`, cuja última linha
  vem até `within_s` depois. Cada aura tira uma só. Vale o que vier antes entre `cleared_by`, `lifetime_s`,
  `until_last_line` e `cleared_by_aura`.
- **Unidade que só tem posição no fim** (os tumores do Vashnik: nascem por `SPELL_SUMMON`, começam um
  cast de 85 s e só o fim do cast traz o bloco advanced): `units` com `from_first_line: true` desenha a
  unidade desde a primeira linha que a cita, no lugar que o log der depois. Os que morrem antes (a onda os
  destrói) não têm posição em linha nenhuma: `count: true` conta quantos estão vivos (da primeira linha ao
  `UNIT_DIED`) e o quadro dos bosses mostra ("Malignant Totem · 24 vivos"). Antes de `replay: true`,
  confira com `arena-check` que a unidade tem posições.
- **Vida de add**: `units` com `replay: true` guarda a vida (barra embaixo dele no mapa).
- **Quem é quem**: com vários tipos de add, cada um ganha `color` e `icon` em `units` (o ícone de uma
  habilidade dele num anel da cor; a cor pela origem: fonte de fogo laranja, de sombra roxa). Os bosses
  ficam com o ícone da luta num anel vermelho (o losango vermelho só sem `encounterId`).

### Utilidades dos players (CC, portal do warlock)

- **CC** fica em `data/utility.json` (como os defensivos em área em `data/defensives.json`): `at:
  caster` com `radius` (Leg Sweep, Capacitor Totem...) ou `at: target` (Storm Bolt, Hammer of Justice;
  com `radius`, uma área em volta do alvo, como o Gorefiend's Grasp). Só entra CC com lugar confiável:
  os de mira no chão (Ring of Frost, Ursol's Vortex, Ring of Peace) não dizem onde caíram.
- **Portal do warlock**: o log não tem as pontas. Uma é onde o warlock estava no cast (`111771`, com
  início e fim, a barra em cima dele); a outra vem de quem passou (aura `113942`). A viagem não é
  instantânea (~0,9 s, o log mostra o meio do caminho): a ponta de chegada é o ponto mais longe nos
  1,5 s depois de entrar. Portal aberto antes do pull sai só das passagens, sem lançador.

## Desenhar

- **Tudo liga e desliga.** Cada camada nova entra num menu do mapa (Camadas: contagens, próximo cast,
  animações, CC, portais, quem cortou; Áreas e No chão: as habilidades do boss), salvo entre sessões.
  O usuário decide o que vê.

- **É replay: o futuro está no log.** Soak, explosão, debuff de quem carrega algo e orb que o boss vai
  limpar mostram sozinhos o arco que fecha e os segundos; o próximo frontal aparece tracejado 10 s
  antes, com o nome e os segundos dentro; o próximo cast de um add, 10 s antes. Só não conte até o que
  depende do dano da raide (o boss zerando): isso não tem hora marcada.
- **Animação pela hora do replay, nunca por CSS.** Pulso, estouro, clarão e preenchimento do cast
  são função de `now`: o slider, a pausa e os clipes desenham igual.
- **Impactos:** anel que sai e some no instante do golpe (soak, explosão, orb que o frontal quebra,
  fragmento pego); o frontal enche durante o cast, do boss até a borda, e dá um clarão no golpe.
- **Mapa:** a proporção da arena (sem sobra nas laterais) e a imagem recortada a 6 jd do chão.
- **Legibilidade (`mapLabels.ts`):** o texto do mapa tem tamanho fixo na tela (`--tk`: quanto o SVG
  encolheu; nomes com 11 px em qualquer janela ou zoom); marcadores de boss, add e marca de chão
  crescem junto, com limite. Na visão geral, com os nomes ligados, cada player mostra o próprio nome fixo embaixo da bolinha (sem agrupar
  em "+N" e sem pular de lado durante a luta). Bosses e adds entram por prioridade (bosses sempre
  aparecem, evitando cobrir bolinhas de players, marcas de chão, a área de quem o replay acompanha e
  etiquetas de mecânica). Adds iguais lado a lado viram um nome com "×N".
  Contagem de debuff em vários players: o arco em cada um e **uma** etiqueta com ícone + nome + "×N"
  + os segundos do mais próximo. Boss é o ícone da luta num anel (o losango confundia com a marca de
  chão) e o nome numa pílula; quem é boss vem de `pull.bosses`. As 8 marcas de chão são preenchidas,
  do mesmo tamanho e com o mesmo contorno escuro.
- **Unidades no mapa (`spreadMarkers`):** boss, add com ícone e o centro de área ou explosão são o
  ícone recortado num círculo com o anel na cor da unidade (nunca um ícone quadrado dentro de um
  círculo). No mapa aberto o ícone de um add encolhe até 70% (cobre no máximo `MARK_YD` jardas) e
  volta ao tamanho cheio com o zoom. Adds iguais que se encostam viram **um** ícone com o número no
  canto (a vida é a média; quem casta representa o monte); marcadores diferentes colados saem do lugar
  no máximo 1,6 raio, com um fio até a posição real (o boss quase não anda). Cones e linhas saem
  sempre da posição real; com zoom, os montes se abrem sozinhos.
- **Cor diz se é perigo ou ajuda.** Perigo (áreas, chão, poças) é cheio e quente (laranja, rosa,
  amarelo, roxo; vermelho só para bosses e acertos); o que ajuda (defensivo de raid) é verde,
  pontilhado e sem preenchimento, com quem usou no ícone e na dica. Tracejado continua sendo "vai
  cair" (aviso). O fundo da arena fica cinza e escuro (`saturate` + `brightness`), para as cores de
  classe e de perigo aparecerem por cima.
- **Linha do tempo por mecânica:** uma faixa por mecânica, traço alto na cor do erro = deu errado,
  traço baixo e fino, verde = aconteceu e tudo bem. Faixas finas, com rolagem própria, e os controles colados no mapa: a linha
  do tempo não pode empurrar o mapa para fora da tela. A faixa por mecânica é opcional (desligada,
  as falhas ficam numa faixa e os frontais em outra). Cada mecânica tem um nível, que o usuário troca em
  **Níveis** (padrão: a `severity` da regra; o mesmo nível da tela Mecânicas do boss, design
  [mechanic-customization](designs/mechanic-customization.md)): Causa do wipe e Grave ficam à vista;
  Leve e Só dados, num grupo recolhido; as escondidas somem. Os momentos principais do pull (`fightMoments` em
  `timelineMoments.ts`) aparecem em chips em cima dos controles.

## Ferramentas

- **Boss novo:** `npm run boss:new -- <encounter_id> [--log <log>] [--tops N]` roda coleta, rascunho, as
  medidas abaixo, arena e conferência (skill `boss-new`, design [boss-new.md](designs/boss-new.md)).
- **Medidas versionadas:** os métodos de medida têm um subcomando no
  `wipe-cli probe <medida> <log | pasta do WCL>[,...] --encounter <id> [--difficulty 16] [--json]`:
  `ids` (papel de cada spell no log), `units` (posição, vida e onde cada npc nasce), `falloff` (dano bruto por
  faixa de 5 jd), `pulse-radius` (raio por pulso, Youden), `ahead` (ponto na frente de quem lança), `cone`,
  `wave-dir` (hipóteses de direção e envelope de velocidade) e `pool` (centro e raio por vez do cast). Use
  antes de escrever script descartável.
- **Forma medida:** o `replay:check` confere cada forma desenhada contra o log (acertos dentro × quem não
  tomou dentro, `scripts/lib/shapeFit.mjs`), os ids da regra pelo papel e a queda do dano com a distância.
- Recorte de um pull para medir: `tail -c +<logOffset+1>` do log até o `ENCOUNTER_END`. As posições vêm
  do bloco advanced de cada linha, então o recorte funciona sem a primeira linha do log; sem ela, o
  relatório só marca `advancedLogging: false` (e o app avisa que o Advanced Combat Logging está desligado).
  Conferido em 09/11 com o pull do Ula'tek de 05/11. `wipe-cli fight <recorte> --pull 0` gera o replay completo.
- Recorte das lutas de um boss (só mítico) de vários logs, para medir rápido: um script que copia as
  linhas entre `ENCOUNTER_START,<id>,...,16` e `ENCOUNTER_END`, com a primeira linha do primeiro log.
  `wipe-cli analyze <recorte> --json` lista os pulls (o `id` de cada um vai no `fight --pull`).
- `node scripts/arena-check.mjs <log> <encounter> [--draw saída.svg]`: unidades fora do chão, por tipo.
- Sem log local (ou para usar os logs de outras guildas depois de um hotfix), meça nos eventos do
  Warcraft Logs (`scripts/wcl-fetch.mjs`): cada evento com advanced logging traz `x`/`y` em
  centésimos de jarda, do `resourceActor` (1 = quem lançou, 2 = o alvo), com os eixos girados em
  relação ao log, x do log = y do WCL ÷ 100 e y do log = −x do WCL ÷ 100, e o `facing` em centésimos de radiano no
  sentido horário: direção no log = −facing ÷ 100 − π/2. `wipe-cli wcl <pasta> --spells` lista as spells do boss.
- Posição numa linha com advanced logging: os dois decimais seguidos de um inteiro (o uiMapID) e de
  outro decimal (a direção) são x e y, em qualquer tipo de evento. O bloco é de quem lançou, menos no
  dano (`SPELL_DAMAGE`, `SPELL_PERIODIC_DAMAGE`) e na cura (`SPELL_HEAL`, `SPELL_PERIODIC_HEAL`), em que é do alvo. `SPELL_SUMMON`, `SPELL_ABSORBED`
  e `UNIT_DIED` não trazem o bloco; no `SPELL_CAST_START` de inimigo, o motor lê o bloco quando ele vem
  (`advanced_at` em `analysis.rs`). A direção é em radianos no mesmo sistema das
  posições: o ponto à frente fica em `(x + R cos f, y + R sin f)`.
- Referência externa: o demo do Hexweaver (`hexweaver.win/demo/altar/`) baixa um `sample.json` com o
  modelo de cada mecânica (poças, orbs, fantasmas, fragmentos, escudos). Bom para saber o que existe
  e comparar números; os nossos vêm sempre do log.
