# Schema das regras de boss

Um arquivo por boss: `encounters/<raid-slug>/<boss-slug>.yaml`.

**Regras globais** (valem para todos os encontros, somadas às do boss) ficam em `encounters/_global/*.yaml` com `scope: global` no cabeçalho e sem `encounter_id`. Use para o que não depende do boss (ex.: dano de ambiente/queda, spell id 0). Análises genéricas — morte lenta, defensivos, poções, interrupts — já são feitas pelo wipe-core e não precisam de regra.

## Cabeçalho

Exemplo ilustrativo (os valores reais estão em `encounters/venomous-abyss/the-twin-fangs.yaml`):

```yaml
schema_version: 1
raid: venomous-abyss            # slug da raid
boss: the-twin-fangs            # slug do boss
name: "The Twin Fangs"
encounter_id: 3421              # ID do ENCOUNTER_START no log (null se desconhecido)
source:                         # de onde as regras vieram
  - https://www.mythictrap.com/en/venomous-abyss/the-twin-fangs/mythic
updated: 2026-09-28
difficulties: [normal, heroic, mythic]

units:                          # bosses e adds relevantes (nome em inglês → npc_id)
  - { key: vexhul, name: "Vexhul", npc_id: null, boss: true }   # `boss` é só anotação: o app não lê
  - { key: broodling, name: "Broodling of Ithraz", npc_id: null }

phases:                         # opcional; luta de fase única pode omitir
  - { key: p1, name: "Phase 1", start: pull, hp: [vexhul] }
  - { key: transition, name: "Vile Flood", start: { cast: vile_flood } }
  - { key: p2, name: "Phase 2", start: { zero: vexhul } }   # abre quando essa unit zera
# hp: keys de `units` cuja vida conta naquela fase (vida por fase do robô e das fases no relatório)

mechanics: [ ... ]              # lista de regras (abaixo)
```

## Campos comuns a toda mecânica

| campo | obrig. | descrição |
|---|---|---|
| `key` | sim | slug único no arquivo (`caustic_globule`) — outras regras referenciam por ele |
| `name` | sim | nome em inglês da habilidade, sem parêntese explicativo |
| `callout` | não | apelido padrão `{ pt, en }`, o que a mecânica é nas palavras do raid (`Fantasmas se encostando`); aparece no lugar do nome, com o nome do jogo ao lado, e o usuário pode trocar (design [mechanic-customization](../../../../docs/designs/mechanic-customization.md)) |
| `type` | sim | um dos tipos abaixo |
| `source_unit` | não | `key` de `units` (só anotação: o app não lê) |
| `severity` | não (padrão `minor`) | `wipe` (Causa do wipe) \| `major` (Grave) \| `minor` (Leve) \| `none` (Só dados: medida, sem contar como erro). É o padrão: o usuário muda o nível na tela Mecânicas do boss |
| `roles` | não | `[tank, healer, dps]` — quem pode ser culpado; default todos |
| `tank_full_weight` | não | `true` = dano evitável pesa inteiro para tank na nota (o padrão é metade, porque tank costuma tomar de propósito) |
| `difficulty` | não | lista; vazia = todas as dificuldades (o `difficulties` do cabeçalho é só informativo) |
| `overrides` | não | mapa dificuldade → campos que mudam (`mythic: { severity: wipe }`) |
| `tip` | não (padrão vazio; escreva sempre) | o que fazer, 1 frase, palavras próprias, nas duas línguas: `{ pt: "...", en: "..." }` |
| `message` | não (padrão vazio; escreva sempre) | texto do relatório quando dispara (placeholders `{player}` `{count}` `{stacks}` `{lethal_stacks}`), nas duas línguas: `{ pt: "...", en: "..." }` |
| `history` | não | lista de `{ until: "AAAA-MM-DDTHH:MM:SSZ", <campos> }` (UTC): pull que começou antes de `until` usa os campos da entrada no lugar dos da mecânica, depois dos `overrides`. Várias entradas: vale a de menor `until` ainda depois do início do pull. Entrada com `key`, `type` ou `history`, ou `until` inválido, é erro ao carregar. Ex.: `history: [{ until: "2026-11-07T15:00:00Z", area: { aura: 1290814, radius: 15 } }]` (a mecânica fica com o raio novo, 12). |
| `needs_id` | não | `true` enquanto algum ID estiver `null`; só anotação, o app não lê |
| `notes` | não | observações de calibração |

IDs: `cast_id` (SPELL_CAST_SUCCESS), `damage_ids` (lista; SPELL_DAMAGE/PERIODIC), `aura_id` (SPELL_AURA_*), `fail_ids` (spell que só acontece quando a mecânica falha, ex.: explosão), `soak_aura_id`, `enrage_aura_id`, `requires_aura` (o dano só conta se o player estiver com essa aura — ex.: soak duplo com vulnerabilidade).

Opções extras:

| campo | descrição |
|---|---|
| `ground` | replay: cada acerto de `damage_ids` marca o chão onde a vítima estava (o log não registra poças/gotas). Padrão: ligado (2s) em `avoidable_damage`, `soak`, `positioning` e `spread`, desligado no resto e em mecânica só de tank. `ground: { lingers_s: 6 }` para poça que fica; `ground: false` para desligar (dano que pega o raid inteiro, DoT que segue o player). |
| `waves` | replay: ondas do dano da mecânica, com **exatamente um** gatilho (os dois, ou nenhum, é erro ao carregar a regra). `aura`: quando a aura sai do player, `directions` ondas saem de onde ele estava a partir de `angle` (graus; 0 = +x), com `start`, `speed` (jd/s), `width` (jd) e `duration_s`. Ex.: `plague_wave` do Vashnik (`{ aura: 1281913, directions: 4, angle: 0, start: 4, speed: 12.3, width: 6, duration_s: 5 }`). `cast_id`: a onda sai de quem lançou, no fim do cast, na direção dos acertos (inferida; `directions` e `angle` não têm efeito); só aparecem as ondas que acertaram alguém. Ex.: `caustic_waves` da Ula'tek (`{ cast_id: 1298570, speed: 13.5, width: 6, duration_s: 7 }`). Método em `docs/replay-methods.md`. |
| `priority` | importância da mecânica dentro do boss (número, padrão 0): com falha, a maior aparece antes das outras na aba Mecânicas (o foco marcado pelo usuário ainda vem antes); no veredito, só desempata mecânicas da mesma gravidade. Ex.: `helical_toxins` em `entombed-sentinels.yaml`. |
| `ignore_first_hit_in_burst` | `avoidable_damage`: o 1º hit de cada rajada (hits a <1,5s um do outro) é o alvo da mecânica e não conta como erro. Ex.: linha mirada em um player. |
| `detect.requires_aura` | o dano só conta se o player **já** tinha a aura há 0,5s+ (a vulnerabilidade aplicada pelo próprio hit não conta). A aura que cai junto com o golpe, até 50 ms antes, ainda conta: o log tira a aura antes do dano que a consome. Ex.: soak duplo; a Caustic Waves no portador do ovo do Ula'tek (`egg_carrier_waves`). |
| `detect.excludes_aura` | o dano não conta em quem tem a aura ou a perdeu há <0,5s: é o portador. Ex.: bomba/orb que machuca quem está perto. |
| `detect.min_amount` | hits abaixo do valor não contam (nem para culpa no recap). Ex.: separar a explosão do tick normal do mesmo spell. |
| `detect.fail_aura_ids` | falha quando uma destas auras cai num player (`SPELL_AURA_APPLIED`), como o dano de `fail_ids`. Use quando a falha põe uma aura no raid antes do dano e o `culprit_auras` precisa do instante certo: a Putrid Membrane do Ula'tek (aura 1301268 quando a Viper nasce; o dano 1308275 só 1 s depois). |
| `detect.culprit_auras` | falha coletiva: culpa quem perdeu uma destas auras entre 0,5s antes e 50ms depois do 1º hit da falha (quem carregava o orb que explodiu). |
| `detect.orbs` | `failure_event` de orbs que os players carregam e largam (ex.: `the-coiled-altar.yaml`): culpa quem levou um orb até outro **parado no chão** (ou largou um em cima) nos instantes antes da falha. Campos: `kinds` (`npc_id` da unidade no chão, `carry_aura` de quem carrega, `volatile: true` no que explode, `name` pt/en), `contact_yd` (9), `window_ms` (500), `breaker` (`cast_id`, `half_angle`, `range`: frontal que quebra orbs parados; `cast_ids`: outros frontais que também quebram; `count_aura`: debuff que o raid ganha por orb quebrado, e o salto de stacks no frontal diz quantos quebraram, escolhendo os mais alinhados com o cone pela direção do log ou do alvo do boss), `cleared_by` (casts do boss que explodem os orbs voláteis que sobraram no chão, ex.: orbs novos; os outros continuam; `cleared_on_zero`: npc ids de bosses que explodem todos os orbs que sobraram ao chegar a 0 de vida, ex.: o fim de uma fase; a explosão ali vira "sobrou orb no chão" em vez de "sem culpado"). Substitui `culprit_auras`. Precisa de advanced logging. |
| `detect.pairing` | `failure_event` de debuff que os players somam encostando um no outro (ex.: Helical Toxins em `entombed-sentinels.yaml`): cada um recebe 1 a `max_initial` stacks e a soma `target` limpa os dois; outra soma fica nos dois. Campos: `aura_id` (a aura com os stacks), `tick_id` (tick de dano do debuff: o dano base, sem mitigação, dá os stacks de cada um, já que a aplicação não mostra o número), `target` (4), `max_initial` (3). Falha = soma acima de `target` ou abaixo dele deixando a rodada sem solução; culpado = quem fez 65%+ da aproximação nos 5s antes. Guarda replay das posições (15s antes do encontro, mas nunca antes de 2s antes do começo da rodada). Precisa de advanced logging. |
| `detect.assign` | `failure_event` de atribuição por posição: alvos que nascem em lugares fixos da sala e grupos de players que vão cada um num alvo por uma prioridade combinada (ex.: Gloombomb no Spirit Shield em `the-coiled-altar.yaml`). Campos: `carrier_aura` (aura dos portadores; a explosão é quando ela sai), `target_npc` (os alvos, que nascem por `SPELL_SUMMON`), `target_aura` (aura no alvo: ainda nele 300 ms depois da explosão = falha), `reach` (jardas do portador ao alvo na explosão), `spots` (`key`, `at: [x, y]` nas coordenadas do log, `name` pt/en: o lugar de cada alvo é o da regra a até 5 jd de onde ele apareceu), `groups` (em ordem; `range: melee`/`ranged` da spec, `name` pt/en, `priority`: keys dos lugares; cada grupo pega o primeiro lugar da prioridade com alvo livre), `target_name` (pt/en, como o texto chama o alvo; padrão alvo/target). A leva são as aplicações da `carrier_aura` a menos de 1 s; os alvos, os do último summon antes dela. Leva não julgada (sem culpa, contada no `replay:check`): alvo longe de todos os lugares, portador sem spec ou de um `range` sem grupo, grupos com números diferentes de portadores. Culpado = portador do grupo cujo alvo ficou com a aura, vivo e a mais de `reach` dele; quem morreu antes da explosão aparece na linha do tempo sem culpa. O `range` de cada spec está em `data/defensives.json` (tanks, Holy Paladin e Mistweaver são melee). Precisa de advanced logging. |
| `detect.hit_aura_id` | `avoidable_damage`/`tank_range`/`positioning`: o acerto é a aplicação desta aura no player (para mecânica que quase não loga dano, só a aura de "dentro da onda"). |
| `detect.confirm_aura` | com `hit_aura_id`: o acerto só conta se esta aura mudou de stack no player em até 250ms (subiu, ou desceu na aplicação letal; a limpeza total não conta). Ex.: `the-twin-fangs.yaml` → `stir_the_depths_wave` (onda = aura 1292807 + stack de Eternal Venom; o pulso de mesmo nome, 1292806, não dá stack). Com `fail_ids`: o hit só vira falha se a aura mudou de stack naquele player em até 250ms (a explosão aplica o DoT; os ticks seguintes, do mesmo tamanho, não). |
| `blame_message` | texto por jogador numa regra coletiva (`{player}`); `message` fica para o resumo. |

> **IDs do Journal ≠ IDs do log.** O cast, o dano, o debuff e a explosão da mesma habilidade costumam ter IDs diferentes, e o Encounter Journal (wiki/wowhead) mostra só um deles. Calibre sempre com `wipe-cli spells <log>` ou a aba "Habilidades do boss" do app.

### O que o motor avalia hoje

`avoidable_damage`, `tank_range`, `positioning`, `stack_limit`, `soak`, `tank_soak`, `interrupt`, `enrage`, `failure_event`, `dispel`, `phase_duration`, `exclusive_auras` são avaliados automaticamente. `hp_balance` só avalia a aura de enrage (`enrage_aura_id`); a diferença de vida não é medida. `cc_required`, `spread`, `add_kill` e `info` aparecem só como dica ("não avaliadas"). `unavoidable` não aparece no relatório, mas liga o golpe final de uma morte à mecânica.

## Tipos

### `avoidable_damage`
Qualquer dano do spell em player é erro.
```yaml
detect: { damage_ids: [..] }
tolerance: 0          # hits permitidos por player no pull inteiro
```
Log: `SPELL_DAMAGE`/`SPELL_PERIODIC_DAMAGE` com destino player e spellId em `damage_ids`.

### `stack_limit`
Debuff acumulativo com limite letal.
```yaml
detect: { aura_id: .. }
lethal_stacks: 11
warn_stacks: 8
sources: [stir_the_depths_wave, corrosive_spit, venomous_emergence]   # keys das mecânicas que dão stack; evitáveis primeiro
removed_by: [ravenous_feast]                  # keys que removem stack
```
Log: `SPELL_AURA_APPLIED_DOSE`/`REMOVED_DOSE`. Com `sources`, cada mudança de stack vai para a mecânica da lista que atingiu o player mais perto no tempo (até 250ms; no empate vale a ordem da lista). Conta dano, hit absorvido inteiro ou imune (`SPELL_MISSED`, que ainda aplica o debuff) e acerto por `hit_aura_id`, respeitando `excludes_aura`/`requires_aura`. Stack que cai junto com uma fonte (a aplicação letal) conta como ganho dela. A frase de cada player ganha o resumo: `· evitáveis: … · inevitáveis: … · −N <removed_by> · N sem origem` (evitável = fonte do tipo `avoidable_damage`/`tank_range`/`positioning`). Com `sources`, a regra **só culpa quem teve pelo menos 1 stack evitável** (chegar no `warn_stacks` só com inevitáveis não é erro), e o resumo do boss mostra o total da noite por fonte e cada player (`stackOrigins` no relatório, de todos os players). Para separar duas origens do mesmo spell, crie regras `unavoidable` só para isso (ex.: `caustic_globule_soak`/`caustic_globule_explosion` e `corrosive_spit_target` em `the-twin-fangs.yaml`).

### `soak`
Algo precisa ser absorvido por players; se não, acontece um evento de falha.
```yaml
detect:
  soak_aura_id: ..      # aura/dano recebido por quem soakou (opcional)
  fail_ids: [..]        # explosão/dano no raid quando ninguém soakou
soak: { radius: 9, players: 5 }   # opcional: o círculo no replay e quantos players precisa
```
Log: evento em `fail_ids` = falha (culpa coletiva; lista quem levou o evento de falha; rajadas a <1,5s contam uma vez). `soak_aura_id` mostra quem ajudou.

### `interrupt`
Cast inimigo que tem que ser interrompido (ou CCado).
```yaml
detect: { cast_id: .. }
```
Log: `SPELL_CAST_SUCCESS` do inimigo = falha; só `SPELL_INTERRUPT` credita quem cortou (CC ou matar o add não contam como sucesso). Relatório: cada cast em ordem (add, quem cortou ou se passou) — a UI compara com a escala de interrupts colada pelo líder (nota do MRT/NSRT).

### `failure_event`
Evento que só acontece quando o raid erra, sem "soak" envolvido (explosão por contato, timer estourado).
```yaml
detect:
  fail_ids: [..]
  min_amount: 800000          # opcional: quando o mesmo spell também tem tick normal
  fail_aura_ids: [..]         # opcional: auras que marcam a falha ao cair num player
  culprit_auras: [..]         # opcional: auras de portador consumidas na falha
  orbs: { .. }                # opcional: orbs carregados/largados (culpa quem levou um até outro no chão)
  pairing: { .. }             # opcional: debuff de somar encostando (sem fail_ids: a falha é o encontro com soma errada)
  assign: { .. }              # opcional: alvos em lugares fixos e grupos de portadores (culpa o grupo cujo alvo ficou com a aura)
  gaze: { fixate_aura, fixate_cast, hit_aura, half_angle: 45, window_ms: 5000, sim: { name, speed, half_angle, delay_ms, stun_ms, catch_aura } }   # opcional: fantasma que só para com o alvo olhando; culpa quem ficou de costas para o próprio; `sim` desenha o caminho dele no replay
blame_message: { pt: "{player} carregava o orb", en: "{player} carried the orb" }
```
Log: evento em `fail_ids` = falha coletiva (rajadas a <1,5s contam uma vez). A lista de jogadores tem **só culpados** (via `orbs`, `culprit_auras`, `pairing`, `gaze` ou `assign`); sem nenhum deles, fica vazia. Ex.: `the-coiled-altar.yaml` → `purple_detonation`.

Frontal em cone (qualquer tipo): `cone: { cast_id, half_angle, range, target_spells }` no nível da mecânica desenha um triângulo no replay, apontado para o alvo do boss durante o cast. O alvo é quem o boss acerta corpo a corpo; boss que não bate corpo a corpo precisa de `target_spells` (spells que só vão no alvo dele, ex.: Dread Bolt).

Área de habilidade no replay completo: `area: { aura: <id>, radius: <jd> }` desenha um círculo em volta de cada player com a aura (ex.: quem carrega o orb roxo, quem leva a bomba); `area: { npc: <id>, radius: <jd> }` em volta de cada unidade do boss (ex.: os machados do Axegrinder), que deixa de aparecer como losango de boss. Com `keep_unit: true`, a unidade continua desenhada como sempre (ex.: o alcance das marcas em volta de cada sentinela, `area: { npc: <boss>, radius: 8, keep_unit: true }`). Com `vanish: { idle_s: 10, from: p2 }`, a unidade some depois de `idle_s` sem acertar ninguém perto dela, a partir da fase `from` (sem `from`: o pull todo); `idle_s: 0` = some de vez quando a fase começa. Meça o raio pela distância dos atingidos até o centro no instante do golpe.

Linha no replay: `line: { cast_id, width, target_aura }` desenha uma faixa do lançador até o alvo durante o cast (ex.: o Corrosive Spit do Spawn of Vexhul até quem ele marcou com a aura). Sem `target_aura`, o alvo é o do inimigo.

Soak no replay: `soak: { radius, players }` (quem entrou vem do dano em `damage_ids` ou, se a regra marca os soakers com aura, de `soak_aura_id`) desenha o círculo onde o soak cai (no meio de quem foi atingido no mesmo impacto; vários círculos ao mesmo tempo viram vários soaks), desde o começo do `detect.cast_id` (ou 3 s antes), com quantos estão dentro e, depois, quantos entraram; vermelho com menos que `players`. Vários impactos do mesmo cast aparecem um depois do outro. Meça com `wipe-cli radius <log> --damage <id> --soak` (players por soak e distância ao meio).

Unidade com `replay: true` em `units` (ex.: `{ key: spawn_of_vexhul, npc_id: 264023, replay: true }`) entra no replay mesmo sem HP de boss: adds que importam (matar, desviar das linhas). Add de `interrupt` entra sozinho e some 1 s depois do último cast (cortado ou não), mesmo sem morrer no log. Unidade que o log nunca mata (sem `UNIT_DIED`) sai do mapa no que vier antes: `cleared_by: <mecânica>` (o soak dela acerta alguém a até o raio + 3 jd), `lifetime_s` (teto desde que aparece), `until_last_line: true` (a última linha do log que a cita, sem contar `SPELL_AURA_REMOVED`) e `cleared_by_aura: { aura: <id>, radius: <jd>, within_s: <s> }` (um player a até `radius` ganha a aura, e a última linha da unidade vem até `within_s` depois; cada aura tira só a mais perto). Ex.: os ovos do Ula'tek.

Chão por fase e DoT: `ground: { phases: [p1] }` marca só nas fases listadas (keys de `phases`; o motor acompanha a fase pelo `start` de cada uma: o cast que a abre ou a unit que zera). `ground: { dot: true }` diz que o dano é um DoT que segue o player: os ticks não marcam, só a aplicação do debuff de mesmo ID. Poça em que o player fica parado (aura só enquanto está nela) continua com os ticks.

Hotfix que muda o raio dos orbs: `contact_yd` fica com o valor novo e o antigo vai em `before: [{ until: "AAAA-MM-DDTHH:MM", contact_yd: .. }]` (UTC). Pulls que começaram antes de `until` usam o raio antigo, então os logs velhos continuam certos.

### `dispel`
Debuff que um healer/dispeller precisa tirar.
```yaml
detect: { aura_id: .. }
max_delay: 4          # segundos até o dispel; depois disso conta como atrasado
```
Log: `SPELL_AURA_APPLIED` no player abre; `SPELL_DISPEL` (extraSpellId = aura) credita quem dispelou e mede o tempo; debuff que sai sem dispel (ou depois de `max_delay`) = falha. Relatório: tempo de cada dispel, quem dispelou e quem ficou sem.

### `phase_duration`
Fase cronometrada: o boss fica numa aura (imune, intermissão) até o raid resolver a mecânica — quanto mais rápido, melhor.
```yaml
detect: { aura_id: .. }   # aura no boss: entra no começo, sai quando o raid resolve
target_s: 9               # tempo bom
max_s: 12                 # acima disto, lenta (conta como falha)
overrides:
  mythic: { target_s: 11, max_s: 16 }
```
Log: `SPELL_AURA_APPLIED` num inimigo abre a janela (dois bosses com a aura juntos = uma janela só) e `SPELL_AURA_REMOVED` fecha. Compara em segundos arredondados (a aura sai no tick do servidor). Falha = fase lenta, fase com 3+ mortes de players (a mecânica deu errado) ou wipe com a fase aberta. Relatório: cada janela com a duração e as mortes (aba Mecânicas) e a tabela pull a pull com o melhor da noite (resumo do boss). Ex.: `entombed-sentinels.yaml` → `vitriolic_stasis`.

### `exclusive_auras`
O player só pode carregar uma das auras por vez (ex.: marca de cada boss num encontro de dois bosses).
```yaml
detect: { aura_ids: [1284500, 1284506] }
swap_after: vitriolic_stasis   # opcional: key da regra phase_duration em que o raid troca de lado
grace_s: 16                    # folga no começo do pull e depois de cada troca
```
Log: cada stack nova (`SPELL_AURA_APPLIED`/`APPLIED_DOSE`) é um pulso. Erro = pulso de uma aura com outra do grupo pulsando há menos de 10s (o player estava perto dos dois); só ter a aura antiga não conta, porque ela fica no player um tempo depois da troca. Não conta nos primeiros `grace_s` do pull, durante a fase `swap_after` e até `grace_s` depois dela; idas e voltas seguidas são um erro só; 7+ players em 5s (um ciclo de pulso) viram uma nota sem culpa (um boss morreu e o outro está vivo, raid desmoronando, buraco no log). Ex.: `entombed-sentinels.yaml` → `double_mark`.

### `cc_required`
Precisa de CC/stop para quebrar algo (escudo, cast).
```yaml
detect: { aura_id: .. }         # o escudo/buff que deve ser removido
```
Não avaliado: aparece só como dica. Campos de tempo (`window`) não existem no motor.

### `spread`
Player marcado deve se afastar; erro é atingir outros ou deixar poça no lugar errado.
```yaml
detect:
  aura_id: ..           # debuff de marcação
  damage_ids: [..]      # dano que não deveria atingir outros
```
Não avaliado: aparece só como dica, e o dano não é atribuído a ninguém.

### `tank_soak`
Tank precisa receber o hit; falha gera dano no raid.
```yaml
roles: [tank]
detect: { damage_ids: [..], fail_ids: [..] }
```
Log: `damage_ids` credita o tank; cada `fail_ids` conta como falha (rajadas a <1,5s contam uma vez).

### `add_kill`
Adds precisam morrer dentro de um tempo.
Não avaliado: aparece só como dica. Campos como `unit` ou `kill_within` não existem no motor.

### `enrage`
Buff de enrage aplicado em inimigo = falha coletiva.
```yaml
detect: { enrage_aura_id: .. }
```

### `hp_balance`
Bosses precisam morrer juntos.
```yaml
detect:
  enrage_aura_id: ..
```
Log: aura de enrage = falha coletiva. A diferença de vida entre os bosses não é medida.

### `tank_range` / `positioning`
Spell que só dispara quando alguém está no lugar errado (ex.: bolt quando o tank sai do alcance).
```yaml
detect: { damage_ids: [..] }
```
Qualquer ocorrência = erro de quem estava fora de posição.

### `unavoidable`
Dano de raid inevitável. Nunca gera culpa; usado para contexto no death recap e análise de healer/defensivos.
```yaml
detect: { damage_ids: [..] }
severity: none
```

### `info`
Mecânica sem detecção confiável pelo log. Aparece só como dica no relatório.
