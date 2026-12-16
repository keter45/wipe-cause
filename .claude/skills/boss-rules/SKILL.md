---
name: boss-rules
description: Gera ou atualiza o arquivo de regras de um boss (encounters/<raid>/<boss>.yaml) a partir de um guia (link como mythictrap.com, wowhead, icy-veins) ou de um texto livre descrevendo as habilidades e o que fazer. Use quando o usuário pedir para "cadastrar boss", "criar regras do boss", "ler guia da luta", colar um link de guia de raid, ou colar uma lista de mecânicas. Também use para preencher spell IDs faltantes a partir de um dump de spells de um log.
---

# boss-rules

Transforma um guia de luta em regras que o motor de análise do wipe-cause consegue checar contra o combat log.
Boss novo começa pela skill `boss-new` (`npm run boss:new`), que já rascunha a regra pelo Encounter Journal e pelo BigWigs; esta skill completa cada mecânica.
Saída: um YAML por boss em `encounters/<raid-slug>/<boss-slug>.yaml`, seguindo `references/schema.md`.

Leia `references/schema.md` antes de escrever qualquer arquivo. `encounters/venomous-abyss/the-twin-fangs.yaml` é um exemplo completo.

## Entradas aceitas

1. **URL de guia** — busque o texto da página (WebFetch; se vier vazio ou só navegação, use o browser e `get_page_text`). Se houver seletor de dificuldade, leia a versão **Mythic** e anote o que é exclusivo de Heroic/Mythic.
2. **Texto livre colado** — trate como fonte primária; pergunte só se o nome do boss/raid não estiver claro.
3. **Log real** — `wipe-cli probe ids <log | pasta do WCL> --encounter <id>` dá o papel de cada spell (cast por npc, aura em player e em inimigo, dano em player); o `wipe-cli spells <log>` dá o CSV por pull. É a fonte que confirma os IDs; o Journal quase nunca traz os IDs de dano/explosão.

## Fluxo

1. **Identificar** raid, boss, slug (kebab-case em inglês) e, se possível, o `encounter_id` (ID do `ENCOUNTER_START` no log; wowhead/wago.tools listam). Se o arquivo já existir, leia-o e **atualize** em vez de sobrescrever — preserve `id`s, `tolerance`s e `notes` ajustados à mão.
2. **Extrair cada mecânica** do guia: nome da habilidade, quem causa (qual boss/add), o que acontece, o que o raid deve fazer, qual papel é afetado, dificuldade em que aparece, e *qual é a consequência da falha* (morte, stack, wipe, dano no raid).
3. **Classificar** cada mecânica em um `type` do schema. A pergunta-chave é: **"que evento no combat log prova que alguém errou?"** — essa resposta define `detect`. Exemplos:
   - "desvie das linhas/ondas/poças" → `avoidable_damage` (dano do spell em player = erro).
   - "soak os orbs senão explodem" → `soak` (o evento de explosão acontecer = falha).
   - "interrompa todos" → `interrupt` (cast do inimigo com sucesso = falha).
   - "saia para a borda com o debuff" → `spread` só mostra a dica (não culpa ninguém); para culpar quem tinha o debuff pelo dano em quem não tinha, use `avoidable_damage` com `detect.excludes_aura`.
   - "morre com N stacks" → `stack_limit`.
   - "se o orb encostar em outro, explode e wipa" → `failure_event` (a explosão é a falha; `culprit_auras` culpa quem carregava; `min_amount` se o mesmo spell tem tick normal).
   - "mate os dois juntos" → `hp_balance`.
   - Dano de raid que só se cura → `unavoidable` (serve de contexto, nunca culpa ninguém).
   Se nenhum evento de log prova a falha, use `type: info` e explique em `notes` — não invente detecção.
4. **Severidade**: `wipe` (falha sozinha acaba a try), `major` (mata alguém ou gasta CDs), `minor` (dano/stack evitável), `none` (Só dados: medida e mostrada, mas não conta como erro). O usuário ainda pode trocar o nível no app.
5. **Resolver spell IDs** (ver abaixo). Nunca chute um ID.
6. **Mostrar no replay** (regra do projeto: as habilidades do boss aparecem sempre): siga a skill `replay-build` para dar a cada mecânica a forma dela no mapa (cone, chão, área, linha, soak, explosão), medir os tamanhos no log e encaixar a arena. Depois de escrever a regra, rode `npm run replay:check -- <log> --boss "<nome>"`: ele lista o dano do boss que ainda não está em nenhuma regra ou não desenha nada.
7. **Escrever o YAML**, validar mentalmente contra o schema (todo `type` com os campos obrigatórios; `difficulty` coerente) e mostrar ao usuário um resumo em tabela: mecânica → tipo → severidade → ID resolvido?

## Resolver spell IDs

Um guia quase nunca traz spell IDs, e o log pode estar com nomes em pt-BR, então o ID é o que realmente liga a regra ao log. Ordem de tentativa:

1. **warcraft.wiki.gg** (`https://warcraft.wiki.gg/wiki/<Boss_Name>`) — lista todas as habilidades do Encounter Journal com spell ID e os NPC IDs. Rápido e completo.
2. **Módulo do BigWigs** do boss (GitHub `BigWigsMods/BigWigs`, pasta da raid atual) — traz os IDs que o addon realmente escuta no combate, muitas vezes os IDs de dano/debuff que o Journal não mostra.
3. **Wowhead / wago.tools** — busca pelo nome da habilidade + nome do boss; confirme que o NPC de origem bate.
4. **Dump de um log real** — se o usuário fornecer, case por nome (inglês ou localizado) e origem. É a única fonte que confirma de verdade.

O ID do Journal nem sempre é o ID que aparece no `SPELL_DAMAGE` (ex.: cast ≠ dano ≠ explosão). Use o ID do Journal como ponto de partida e, quando não souber se ele vale para o evento que a regra detecta, deixe um `notes` pedindo confirmação no log.

Uma habilidade pode ter vários IDs (cast, dano, debuff, explosão). Coloque cada um no campo certo (`cast_id`, `damage_ids`, `aura_id`, `fail_ids`). Se não conseguir resolver, deixe o ID `null` no próprio campo (`cast_id: null`, `damage_ids: [null]`…) e `needs_id: true` como anotação para quem for completar com um log. O app não lê o `needs_id` nem marca a regra de jeito diferente: a regra só não dispara enquanto o ID faltar.

## Lições do Coiled Altar (valem para todo boss)

- **O log dá contagens: use antes da geometria.** Quando o jogo marca quantas vezes algo aconteceu (stacks que o raid inteiro ganha, número de alvos), isso é mais confiável que reconstruir pela posição. Ex.: o raid ganha 1 stack de Venom Rupture por orb quebrado; o app quebra os N orbs mais alinhados com o frontal (`breaker.count_aura`). Antes, pelo ângulo do log, errava Severs inteiros.
- **A direção do boss no log pode estar errada** (90° fora num Sever). Para frontal, use também a direção do alvo do boss (`cone`, `target_spells`).
- **Falha sem culpado quase sempre tem uma causa:** procure o que o boss faz no mesmo instante. As explosões "sem culpado" do Coiled Altar caíam todas no cast de orbs novos (Toxic Deluge) ou no fim da P1: o boss explode o que sobrou no chão (`cleared_by` só os voláteis; `cleared_on_zero` todos), e a falha passa a dizer quais orbs sobraram.
- **Troca de fase sem morte:** o boss da fase anterior fica com 1 ponto de vida (imune), não morre no log. Use "vida abaixo de 0,1%" como o fim dele.
- **Unidades que o log quase não mostra** (machados): a posição entre uma aparição e outra é estimada. Quem passa por dentro sem levar dano desmente (o replay apaga), e o que para de acertar some (`vanish`). Antes de dizer que algo "some" numa fase, confira no log: alguns machados ainda aplicavam DoT na P2.
- **Confirme o que o usuário conta no log, e o que o log mostra com o usuário:** os dois pegaram erros um do outro (o raio pós-nerf, os orbs que o boss explode, os machados na P2).
- **Instantâneo no meio de um cast** (o add solta outro spell ao ser cortado) não fecha o cast aberto: o motor só fecha com o mesmo spell.

## Arena

A imagem de fundo e o chão andável de cada boss: seção "Arena" da skill `replay-build`.

## Validar

Depois de escrever, rode `cargo test -p wipe-core` (o teste `embedded_rules_parse` falha se o YAML for inválido) e, com um log do boss, `wipe-cli analyze <log> --json` — confira em `pulls[].mechanics` se as falhas batem com o que aconteceu. Se uma regra marca quase todo mundo em todo pull, provavelmente não é erro (ex.: stacks que todo tank pega): tire o `warn_stacks`/`tolerance` ou mude para `info`.

Ao mudar uma regra que já existe, compare antes e depois em vários logs: guarde o `wipe-cli.exe` antigo, rode `analyze --json` com os dois e liste o que mudou (culpados, falhas, gatilhos). Toda mudança tem que ter uma explicação no log (no Coiled Altar: 2 culpados mudaram, os dois porque os orbs passaram a bater com as stacks); mudança sem explicação é bug.

Regras novas vão em `encounters/<raid>/<boss>.yaml` (embutidas no build). Para testar sem recompilar, o app também lê `*.yaml` da pasta de dados do app (`%APPDATA%/gg.wipecause.app/encounters`), que substitui a embutida com o mesmo `encounter_id`.

## Regras de escrita

- **Sempre nas duas línguas.** O app é pt-BR e inglês: `tip`, `message` e `blame_message` são `{ pt: "...", en: "..." }` (o teste `embedded_texts_are_bilingual` falha se faltar uma). Nomes de habilidades, bosses e mecânicas ficam em inglês nas duas e sem parêntese explicativo (`"Guillotine"`, não `"Guillotine (double soak)"`); o que a mecânica é nas palavras do raid vai no `callout: { pt: "Soak duplo", en: "Double soak" }`, o apelido padrão que o app mostra no lugar do nome (o usuário pode trocar). Use `callout` só quando o nome do jogo não diz o que é, ou quando duas mecânicas têm o mesmo spell. O teste `english_side_and_names_have_no_portuguese` só pega português nos nomes; o parêntese é convenção, sem teste. Para converter um arquivo escrito numa língua só: `node scripts/i18n-yaml.mjs extract <saida.json>`, traduzir e `apply`.
- **Não copie a prosa do guia.** Escreva `tip` e `message` com suas próprias palavras, curtas. Guarde a URL em `source`.
- `message` é o que aparece no relatório quando a regra dispara; use placeholders `{player}`, `{count}`, `{stacks}`, `{lethal_stacks}` (o motor só troca esses).
- Diferenças por dificuldade vão em `difficulty` (lista) e `overrides` — não crie arquivos separados por dificuldade.
- Mecânicas só de tank → `roles: [tank]`; o motor não culpa DPS/healer por elas.
- Seja conservador em `tolerance`: na dúvida, `0` para `wipe`/`major`, e deixe um `notes` dizendo que precisa calibrar com pulls reais.
- Se o boss pedir um tipo de campo que `encounters/` ou `data/*.json` não têm, pare o
  cadastro e proponha um design (escrito à mão): é o critério (b) do Fluxo de feature (CONTRIBUTING).
