# Um responsável por noite: várias pessoas com o app na mesma raide

* **Author:** @keter45
* **Status:** Implemented
* **Date:** 2026-12-21. Veio da pergunta do desenvolvedor: "duas pessoas diferentes estão usando o
  app para a mesma noite, como lidamos com concorrência?".

Convenção: títulos do template em inglês; o resto, em português. Complementa
[guild-live-publish.md](guild-live-publish.md) e [guild-share.md](guild-share.md).

## Overview

Em cada raide, o servidor da guilda escolhe **um app responsável** por mandar os pulls ao Discord e
outro (em geral o mesmo) por publicar no site. Os demais ficam de reserva, sem ninguém configurar
nada. Se o responsável não entregar um pull que um reserva viu, o reserva assume e continua dali. No
site, a noite passa a aceitar **partes**: o que um publicou não é apagado quando outro continua, nem
quando o WoW reabre e começa um log novo.

O design tem duas entregas independentes: **A**, noite em partes e correções do servidor; **B**, o
responsável por noite e a tela dele.

## The Problem

Não é um caso raro: o ao vivo liga sozinho quando a guilda está com report ao vivo no Warcraft Logs
([autoLive.ts](../../src/lib/autoLive.ts)). Todo membro com o app aberto e o login feito vira
candidato a publicar.

Simulado em 2026-12-21 com a API em memória (`functions/lib`), ou lido no código:

| Caso | Hoje | Como foi visto |
| :--- | :--- | :--- |
| Dois apps com envio automático no mesmo canal | Cada pull, kill e resumo da noite sai duas vezes; `postToDiscord` ([App.tsx](../../src/App.tsx)) não consulta ninguém | Código |
| Mesma conta com dois logs (dois PCs, ou o WoW reaberto) | O `commit` apaga a noite anterior da pessoa no mesmo dia; os replays da primeira parte somem do site | Simulado |
| Quem publica fecha o app | O site para. O outro está em conflito e precisa clicar em **Substituir pela minha**, que apaga a versão anterior | Código |
| A segunda pessoa chega no segundo boss e publica antes | Duas noites no site, e os dois envios travam em conflito | Simulado |
| Mesmo id (o mesmo report do WCL), os dois antes do primeiro `commit` | A noite de um fica com o arquivo do outro | Simulado |
| Oficial gera link novo no instante de um `commit` | `putGuild` regrava a linha inteira com o sal lido antes, e o link antigo volta a valer | Simulado |
| Envio que termina em conflito | Os arquivos ficam no KV, fora da conta do limite da guilda | Simulado |
| Ajustes de tela (métricas, note de cura) | Valem os do último a publicar, para a guilda toda | Simulado |
| Duas raides da guilda ao mesmo tempo (split) no mesmo boss e dificuldade | Tratadas como a mesma noite: a segunda recebe conflito | Código (`sameRaid`) |

## Goals

1. Um pull sai **uma vez** no canal do Discord, com qualquer número de apps no ao vivo.
2. O responsável cai: outro app assume em até 2 minutos depois de analisar o pull que faltou (5, se
   ele travou no meio do envio), sem clique.
3. Nada publicado some do site porque outra pessoa, outro PC ou outro log continuou a noite.
4. Quem está com o app aberto vê quem envia, e pode assumir com um clique.
5. Uma raide, uma noite no site, mesmo com várias partes.
6. O link que um oficial trocou nunca volta a valer.

## Non-Goals

- Juntar o conteúdo de um **mesmo pull** visto por dois logs. A noite junta pulls diferentes; cada
  pull vem de um log só.
- Coordenar quem não tem o login do Warcraft Logs, quem escolheu outra guilda no app ou quem usa
  versão antiga: esses enviam como hoje.
- Sincronizar regras, apelidos e níveis de mecânica entre os PCs. A análise segue a de quem publica.
- Impedir envios à mão. **Compartilhar → Discord** e **Publicar para a guilda** continuam livres.
- Unir as partes no histórico do app: no PC, cada log continua uma noite.

## Open Questions

As três propostas foram aceitas pelo desenvolvedor em 2026-12-21.

1. **Oficial tem prioridade?** Proposta: não. O primeiro com o log do PC fica com a vez, e qualquer
   membro no ao vivo pode **Assumir**. Trocar sozinho quando um oficial entra criaria trocas no meio
   da raide sem ganho para quem lê.
2. **De quem são os ajustes de tela do site** (métricas do grupo, note de cura, camadas do replay)?
   Proposta: os do último **oficial** que publicou; um membro só define enquanto nenhum oficial
   definiu. Configurações → Guilda mostra de quem são, e um oficial pode clicar em **Usar os meus**.
   Alternativa: manter o último a publicar.
3. **Quanto esperar antes de um reserva assumir?** Proposta: 90 s sem sinal do responsável, ou 4 min
   se ele avisou que começou aquele pull e não terminou. Menos que isso troca de mão num PC lento;
   mais, o canal fica mudo entre dois pulls.

## Critical User Journeys

### CUJ 1: dois oficiais com o app aberto

1. Os dois ligam o ao vivo. O primeiro pull termina; os dois apps pedem a vez e um ganha.
2. O canal recebe uma mensagem. No topo, um vê **Na guilda · 21:43** e o outro, **Fulano publica**.

### CUJ 2: o responsável cai no meio da raide

1. O PC do Fulano desliga no pull 8. O app do Beltrano analisa o pull 9 e pede a vez.
2. Em 90 s sem sinal do Fulano, o app do Beltrano assume: manda o pull 9 ao Discord e publica no site
   só o que falta, como parte 2 da mesma noite. Um aviso no canto diz **Você assumiu o envio**.
3. Quem abre o link da guilda vê uma noite só, com os pulls 1 a 9.
4. O Fulano volta. O app dele vira reserva e mostra **Beltrano publica**.

### CUJ 3: o WoW reabre e começa outro log

1. Mesmo PC, arquivo novo. O app continua o responsável.
2. O site ganha a parte 2 no lugar de perder a parte 1.

### CUJ 4: trocar de propósito

1. O Beltrano clica em **Fulano publica**, vê site e Discord com o nome e a hora de cada um, e clica
   em **Assumir**.
2. O próximo pull já sai do app dele. O do Fulano mostra **Beltrano assumiu às 21:50**.

### CUJ 5: o responsável vai embora antes

1. O Fulano desliga o ao vivo com reservas ativos: o app passa a vez e **não** manda o resumo da
   noite.
2. Quem ficou por último manda o resumo, uma vez.

## Technical Plan

### Referências consultadas

| Fonte | O que diz | Decisão que orientou |
| :--- | :--- | :--- |
| Martin Kleppmann, [How to do distributed locking](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html) | Quem perdeu a vez pode voltar e gravar sem saber; cada vez leva um número que só cresce, e quem guarda o dado recusa o número antigo | `epoch` na vez, conferido no `commit` do site |
| Cloudflare D1, [batch](https://developers.cloudflare.com/d1/worker-api/d1-database/) e [meta](https://developers.cloudflare.com/d1/worker-api/return-object/) | O `batch` é uma transação; um `UPDATE` que não acha linha **não** desfaz o resto; `meta.changes` diz quantas linhas mudaram | Trocar de mão por `UPDATE … WHERE epoch = ?` e conferir `changes`; no `commit`, a condição vai em cada comando do `batch` |
| Discord, [Webhook](https://docs.discord.com/developers/resources/webhook) | `GET` do webhook com o token não pede login e devolve o objeto com `channel_id`; o envio não oferece chave contra repetição | A vez é por **canal**, não por URL; evitar repetição fica por nossa conta |
| PagerDuty, [Edit Schedules](https://support.pagerduty.com/docs/edit-schedules) (overrides) | Uma pessoa de plantão, e outra pode cobrir sem refazer a escala | Um responsável por vez, e **Assumir** sem configurar nada |
| NN/g, [Visibility of System Status](https://www.nngroup.com/articles/visibility-system-status/) | Dizer o estado atual; explicar em poucas palavras a mudança que a pessoa não causou | Nome e hora no topo; aviso quando a vez troca sozinha |
| Baymard, [Cancellation Requested](https://baymard.com/blog/cancellation-requested-order-state) | O estado mostrado precisa bater com o real; dois estados contraditórios ninguém interpreta | Um estado por serviço: ou "você envia" ou "Fulano envia", nunca os dois |

O Warcraft Logs, na busca feita, não documenta o que faz com dois uploaders da mesma raide. A
recomendação encontrada é combinar antes quem sobe o log, que é o que este design faz sozinho.

### Entrega A: noite em partes e correções

**Pulls de cada noite.** O `begin` e o `commit` passam a levar `pullKeys`: um
`encontro:dificuldade:início` por pull. Dois inícios a menos de 20 s, no mesmo boss e dificuldade, são
o mesmo pull (`SAME_PULL_MS` de [samePull.ts](../../src/lib/samePull.ts)). Ficam no JSON `entry`, como
`raidDay` e `bosses`.

**A mesma raide.** `sameRaid` passa a comparar o grupo e o horário, no lugar do dia e do boss: `roster`, os nomes sem o reino, em
minúsculas, como hash curto (8 hex de SHA-256). É a mesma raide com pelo menos metade do menor grupo em
comum e menos de 6 h entre os pulls de uma e de outra. Noites antigas, sem `roster`, seguem a regra de hoje (dia e boss).

**O que o `commit` faz com as outras noites da mesma raide:**

| A outra noite | Resultado |
| :--- | :--- |
| Da mesma pessoa, e todos os pulls dela estão na nova | Sai (é a versão antiga, ou o report do WCL que cobre tudo) |
| Da mesma pessoa, com algum pull que a nova não tem | Fica, e as duas viram partes |
| De outra pessoa, sem pull repetido | Fica, e as duas viram partes, sem perguntar |
| De outra pessoa, com pull repetido, envio à mão | Conflito, como hoje. **Substituir** troca as partes que repetem pulls; as outras ficam |
| De outra pessoa, com pull repetido, envio sozinho com a vez (entrega B) | O app manda só os pulls que o site não tem |

- O `begin` devolve `covered`, os pulls que já estão nas partes que ficam. O app corta esses pulls da
  análise antes de enviar, então duas partes não repetem pull de raide (fora os casos de "Limites
  conhecidos").
- Noite da mesma pessoa, sem `pullKeys` de um dos lados: só sai se começou no mesmo pull da nova.
- A mesma noite (mesmo id e pessoa) com menos pulls do que o site tem não grava: o `begin` devolve
  `behind`, o `commit` recusa, e o app diz que os pulls já estão no site. É o caso de dois PCs da mesma
  conta no mesmo report do WCL.
- As partes de uma raide levam o mesmo `run` (o id da primeira parte) no `entry`.
- O id da noite vem do arquivo de log, e duas pessoas no mesmo report do WCL têm o mesmo. Se já existe
  uma noite com aquele id de outra pessoa, é conflito,
  em vez de gravar por cima. Na entrega B o `begin` passa a devolver um id novo para a parte.

**Quem vê.** O servidor entrega as linhas com `run`, e o [guildView.ts](../../src/lib/guildView.ts)
junta: `history_list` mostra uma noite por `run` (soma de pulls e kills, melhor try, quem publicou);
`history_load` baixa as partes e junta os pulls por horário, com `id`, `pullNumber` e `pullNumberAll`
refeitos por boss; `fight_replay` procura o arquivo na parte certa; a Evolução usa a noite já junta. A
junção é uma função pura, `src/lib/nightParts.ts`. O link com o id de qualquer parte abre a noite
inteira, então o `nightAt` de [discordLink.ts](../../src/lib/discordLink.ts) não muda: ele aponta a parte.
Se uma parte saiu do site depois que a lista foi lida, a lista é lida de novo, uma vez.

**Correções do servidor**

- `putGuild` vira três gravações separadas: nome e reino (o `commit`), `salt` (criar e trocar o link) e
  `wcr_cloud`. O `commit` nunca regrava o sal. Dois primeiros `commit` juntos ficam com um sal só: quem
  chega depois lê o que foi gravado.
- Tabela `uploads`: o `begin` com o tamanho real reserva a noite para quem envia, por 2 h. Outra
  pessoa com o mesmo id recebe conflito em vez de gravar por cima, e o `commit` apaga a reserva. O
  `begin` seguinte da guilda limpa os arquivos de reservas vencidas, no máximo 50 por vez, por causa
  do limite de 1.000 exclusões por dia do KV.

### Entrega B: o responsável por noite

**O que é uma vez.** Uma linha por guilda, serviço e raide. Serviço é `site` ou `discord:<hash do
channel_id>`: dois webhooks do mesmo canal contam como um, e dois canais têm responsáveis diferentes. O
webhook nunca sai do PC.

```sql
CREATE TABLE IF NOT EXISTS turns (
  guild_id INTEGER NOT NULL,
  job TEXT NOT NULL,          -- 'site' ou 'discord:<hash>'
  day TEXT NOT NULL,          -- data UTC do primeiro pull menos 12 h, igual em qualquer fuso
  slot INTEGER NOT NULL,      -- 0, 1... raides diferentes no mesmo dia (split)
  roster TEXT NOT NULL,       -- hashes dos nomes do grupo
  epoch INTEGER NOT NULL,     -- cresce a cada troca de mão
  user_id INTEGER NOT NULL,
  device TEXT NOT NULL,       -- id aleatório do app: a mesma conta em dois PCs são dois
  name TEXT NOT NULL,
  source TEXT NOT NULL,       -- 'log' ou 'wcl'
  taken_at INTEGER NOT NULL,  -- quando a pessoa pegou a vez (hora do servidor)
  last_pull INTEGER NOT NULL, -- o pull mais novo que alguém pediu
  started_pull INTEGER,       -- último pull que o responsável começou (ms)
  done_pull INTEGER,          -- último pull entregue (ms)
  started_at INTEGER,         -- hora do servidor
  done_at INTEGER,
  waiting_pull INTEGER,       -- pull que um reserva está esperando
  waiting_since INTEGER,      -- hora do servidor
  missed TEXT NOT NULL DEFAULT '[]', -- pulls que o responsável não entregou e pulou
  busy TEXT,                  -- envio de quem perdeu a vez no meio: {p, at, u, d}
  recap_pull INTEGER,         -- o resumo da noite já saiu até este pull
  reserves TEXT NOT NULL DEFAULT '[]', -- quem espera, com a última vez visto
  PRIMARY KEY (guild_id, job, day, slot)
);
```

A raide de um pedido é achada pelo grupo parecido e por pulls a menos de 6 h (`last_pull`), não pelo `day`:
uma raide que cruza a virada do dia continua com a mesma linha.

**A rota.** `POST /api/g/<guilda>/turn`, com a sessão de membro:

| `action` | Quando o app chama | Resposta |
| :--- | :--- | :--- |
| `take` | Pull novo analisado, e de novo logo antes de enviar | `holder` com o `epoch`, ou `reserve` com quem envia, se o pull já saiu e quando perguntar de novo |
| `done` | O Discord aceitou a mensagem (no site, o próprio `commit` marca) | `ok` |
| `claim` | Clique em **Assumir** | `holder` com `epoch` novo |
| `leave` | Ao vivo desligado ou app fechando | Se ficou alguém (responsável ou reserva) visto nos últimos 15 min |
| `fail` | O envio ao Discord falhou | `ok`; o pull fica para o primeiro reserva que o pedir |
| `recap` | 30 min sem pull, ou `leave` sem reservas | `holder` se o resumo ainda não saiu |
| `look` | Ao abrir o painel do topo | Quem envia, sem pedir a vez |

O `done` vale mesmo de quem já perdeu a vez, porque a mensagem saiu. Cada `take` do responsável conta
como sinal: num envio longo ao site, o app repete o pedido a cada minuto, e os 4 min recomeçam.

**Pull pulado, no Discord.** "Já saiu" vale para o último pull entregue e os anteriores, menos os que estão
em `missed`: os que falharam e os que o responsável deixou para trás ao pedir um mais novo (o app reabriu,
ou ele não envia aquele tipo). Um reserva que pede um deles assume na hora. No site não há pulados: cada
envio leva a noite inteira.

**Assumir no meio de um envio.** O pull que o anterior já tinha começado fica em `busy`. Quem assumiu espera
a entrega dele, a desistência (a pergunta logo antes de enviar responde que a vez trocou) ou os 4 min, e
confere a cada 5 s. Sem isso o pull sairia dobrado.

**Quem ganha, na ordem.** Antes de tudo: se o pull pedido já foi entregue (`done_pull`), a resposta é
"já saiu", para qualquer um.

1. Ninguém tem a vez: quem pediu. Dois pedidos juntos tentam criar o mesmo `slot`; a chave primária
   deixa passar um, e o outro relê e vira reserva.
2. O responsável segue pelo Warcraft Logs e quem pediu tem o log no PC: troca. O log chega primeiro e
   traz o que o WCL não dá. Se o responsável já começou esse pull, ele termina antes.
3. O pull pedido foi pulado, ou o responsável não começou o pull pedido em 90 s, ou começou e não entregou em 4 min: troca.
4. Nos outros casos, reserva.

Toda troca é `UPDATE … SET epoch = epoch + 1 WHERE epoch = <o que foi lido>`; se `meta.changes` for 0,
outro assumiu antes. A troca também não vale se um sinal ou uma entrega do responsável chegou depois da
leitura. Os prazos contam pela hora do servidor, então o relógio dos PCs só precisa
concordar no início do pull, dentro dos 20 s.

**No app.** `src/lib/raidTurn.ts` guarda, por serviço, a fila de pulls ainda não entregues:

- **Reserva** pergunta de novo quando o servidor diz (em até 45 s). Se o pull saiu, tira da fila. Se assumiu, manda na ordem os que
  faltam.
- **Discord:** `postToDiscord` e `useNightRecap` passam pela vez. O app só pede a vez dos tipos que ele
  envia: com "wipes" desligado, não disputa os wipes. No resumo por 30 min sem pull, o reserva espera
  90 s a mais, para sair o do responsável, que tem a noite mais completa.
- **Site:** `publishLive` só publica com a vez, e manda o `epoch` no `commit`. O servidor recusa um
  `epoch` antigo com `409 turn`, e o app vira reserva sem mostrar erro. O `commit` confere a vez de novo na
  mesma transação que grava a noite. A análise é o último arquivo a subir, com a vez conferida logo
  antes, para quem a perdeu não gravar por cima da que está no site.
- **A parte de quem continua:** com a vez, as noites de outras pessoas não viram conflito (menos as de
  versões antigas do app, que não dizem os pulls): o `begin`
  devolve o que já está no site, e o app manda só o resto. Se o id já é de outra pessoa (o mesmo report do
  WCL), o `begin` devolve o id novo da parte, sempre o mesmo para a mesma pessoa.
- **Pausar** o Discord ou desligar **Publicar sozinho no ao vivo** também passa a vez.
- **Ajustes de tela:** quem definiu fica em `_by`, dentro do `prefs` da guilda, e não vai para quem vê. A
  rota `prefs` (só oficiais) é o **Usar os meus**.
- **Limpeza:** a primeira linha de uma raide nova apaga da guilda as de mais de 2 dias.

**O canal.** Um comando novo no Rust, `discord_channel`, faz o `GET` do webhook salvo e devolve só o
hash do `channel_id`. O valor fica guardado até o webhook mudar.

**Quando falta alguma coisa:**

| Situação | Discord | Site |
| :--- | :--- | :--- |
| Sem login do WCL ou sem guilda | Envia, como hoje | Não publica, como hoje |
| Servidor da guilda fora do ar | Envia depois de 5 s sem resposta | Erro com **Tentar de novo**, como hoje |
| Sem conseguir ler o canal | Envia, como hoje | Não muda |
| Reserva com versão antiga do app | Mensagem dobrada até ele atualizar | Conflito, como hoje |

No Discord a escolha é repetir em vez de perder. Sobra uma janela em que os dois enviam: o responsável
trava depois do segundo `take` e volta depois dos 4 min. O Discord não oferece como fechá-la.

### Interface

Um estado por vez, no lugar do indicador de hoje
([GuildPublish.tsx](../../src/components/GuildPublish.tsx)):

| Estado | Topo | Ícone e cor |
| :--- | :--- | :--- |
| Você publica | **Na guilda · 21:43** | Nuvem, neutro |
| Enviando | **Publicando…** | Girando |
| Outro publica | **Fulano publica · 21:43** | Pessoas, apagado |
| Esperando o responsável | **Esperando Fulano…** | Relógio, amarelo |
| Você acabou de assumir | Aviso no canto: **Você assumiu o envio** e, embaixo, "Fulano não mandou o pull 9" | Verde |
| Falhou | **Não foi para a guilda · Tentar de novo** | Nuvem cortada, vermelho |

O botão **Discord** do topo usa a mesma regra: **automático** quando é você, **Fulano envia** quando é
outro. Clicar continua pausando o seu.

O indicador vira botão e abre um painel pequeno:

```
Quem envia nesta raide
  ☁  Site       Fulano        21:43   [Assumir]
  💬 Discord    Você          21:43
  2 apps de reserva
```

- **Hierarquia:** o nome em negrito é o principal; o serviço, com ícone, e a hora ficam em segundo
  plano; os reservas são uma linha de apoio.
- **Assumir** só aparece na linha que não é sua. Age na hora, sem confirmação, porque não apaga nada
  e o outro pode assumir de volta.
- **Vazio:** antes do primeiro pull, "Começa no próximo pull".
- **Acessibilidade:** o estado nunca depende só da cor; o topo é `role="status"` e só anuncia troca de
  pessoa e falha, não cada hora nova; o painel usa o `Popover` atual (Esc e
  clique fora) e ganha o foco no primeiro botão ao abrir, com volta ao indicador ao fechar.
- **Nomes:** são os da conta do Warcraft Logs, não personagens, e por isso ficam sem cor de classe.

Configurações → Guilda: "Publicar sozinho no ao vivo" ganha a frase "Com mais gente no ao vivo, um app
envia e os outros ficam de reserva". Conforme a questão 2, entra a linha **Ajustes da tela: de Fulano**
com **Usar os meus** para oficiais. Quem
publicou cada parte aparece na lista de noites dessa tela.

## Alternatives Considered

| Alternativa | Por que não |
| :--- | :--- |
| Só marcar cada pull como "já enviado" (o primeiro que chegar manda) | Resolve o Discord sem responsável, mas as mensagens alternariam entre PCs com regras e numeração de pull diferentes, e o site continuaria sem dono |
| Uma pessoa escolhida nas Configurações | Depende de lembrar e de ela estar na raide; se cair, ninguém manda |
| Sinal de vida a cada minuto | Gasta gravações com todo mundo parado e troca de mão numa queda curta de rede. O pull que faltou é um sinal melhor |
| O servidor manda ao Discord | O webhook, que é um segredo, sairia do PC, e a imagem é desenhada no app |
| Durable Objects do Cloudflare para a vez | Outro serviço para manter; a troca condicional no D1 basta para poucos pedidos por pull |
| Conferir no canal se a mensagem já saiu | O webhook não lê o histórico do canal |
| Quem assume substitui a noite inteira | É o que perde os pulls de quem veio antes |
| Juntar as partes no servidor | O servidor teria que abrir e regravar o binário da análise; no navegador o decodificador já existe |

## Non-Functional Requirements

- **Custo:** uma raide de 30 pulls com 10 apps dá em torno de 2.000 a 4.000 linhas gravadas no D1 (o
  limite grátis é de [100.000 por dia](https://developers.cloudflare.com/d1/platform/pricing/)). No KV
  cai, porque reserva não sobe arquivo. É estimativa, a medir no teste com dois apps.
- **Raide primeiro:** a vez é pedida depois da análise e do aviso na tela; nada disso atrasa o pull.
- **Atraso no Discord:** para o responsável, dois pedidos curtos. Só na troca de mão há a espera de
  90 s.
- **Privacidade:** vão ao servidor o nome da conta do WCL (que já aparece em "publicado por"), hashes
  dos nomes do grupo, o hash do canal e um id aleatório do app. O webhook e o caminho do log ficam no PC.
- **Segurança:** `turn` exige membro da guilda. `epoch` e prazos são decididos no servidor.
- **Versões misturadas:** a API nova aceita o app antigo, que não manda `pullKeys` nem `epoch`, com as
  regras de hoje.
- **Bilíngue:** textos novos em pt-BR e inglês.

## Detailed Implementation Plan

**Entrega A** (um PR; já evita a perda de replays)

1. `functions/schema.sql`: tabela `uploads`, com `CREATE TABLE IF NOT EXISTS`. Aplicar no
   banco de produção **antes** do envio à `main`, porque o envio publica a API.
2. `stores.ts`: `putGuild` separado, `uploads` e `changes`; o mesmo na versão em memória.
3. `raid.ts` e `api.ts`: `pullKeys`, `roster`, `run`, `covered`, a regra das outras noites e a limpeza de sobras.
4. `guild.ts`: envio com `pullKeys` e `roster`, e o corte dos pulls cobertos.
5. `nightParts.ts` e `guildView.ts`: juntar as partes.
   Docs: `APP-MAP.pt-BR.md`, `USAGE` nas duas línguas, notas em `guild-live-publish.md` e
   `guild-share.md`.

**Entrega B** (outro PR, depois da A)

6. `functions/schema.sql`: tabela `turns` (no banco de produção antes do envio à `main`). `api.ts`:
   rota `turn`, o `epoch` no `commit`, o id novo para a parte e os ajustes de tela por oficial.
7. `src-tauri/src/discord.rs`: `discord_channel`.
8. `raidTurn.ts`: fila, espera e estados; ligação em `App.tsx`, `discordLive.tsx` e `guildLive.ts`.
9. Topo, painel, aviso de troca e Configurações → Guilda.
10. Docs: `APP-MAP.pt-BR.md` e `USAGE` nas duas línguas.

### Verification Plan

- **Servidor, entrega A:** cada linha da tabela de "The Problem" que é do site vira um teste em
  `functions/lib/raidParts.test.ts` (em memória e em SQLite com o `schema.sql`), menos os ajustes de tela (entrega B), com o resultado novo; mais: a versão antiga do app, o report do WCL que
  cobre as duas partes, split com grupos diferentes, e duas pessoas no mesmo report do WCL.
- **Servidor, entrega B:** dois `take` juntos dão um responsável; reserva não assume antes de 90 s e
  assume depois; o antigo recebe `409 turn`; log ganha do WCL; `recap` sai uma vez; dois reservas no
  mesmo instante, só um assume. Relógio simulado.
- **Banco de verdade:** os testes de disputa rodam também no D1 local do `wrangler`, porque a versão em
  memória não prova a transação.
- **Junção:** noite cortada em duas partes e juntada fica igual à original em pulls, numeração, kills e
  replays (pulls de teste). Um relatório real, sem os replays, no ensaio com o site compilado.
- **App:** `raidTurn` com servidor de mentira: fila na ordem, servidor fora do ar, tipo de envio
  desligado.
- **Ponta a ponta:** dois apps em pastas de dados separadas, dois `scripts/simulate-live.mjs` do mesmo
  log e um webhook de um canal de teste do desenvolvedor. Um envio por pull; fechar um app no meio e ver
  o outro assumir; abrir o link e ver uma noite só.
- **Medir:** o tempo entre o fim do pull e o `done` em dois PCs, para confirmar os 90 s e os 4 min da
  questão 3.

## Limites conhecidos da entrega B

- **Assumir** fica no indicador da guilda, que só aparece na noite do ao vivo, com **Publicar sozinho no ao
  vivo** ligado e o login do Warcraft Logs. Num conflito volta o botão de publicar, e numa falha o
  indicador é o **Tentar de novo**. Sem ele, o botão Discord ainda diz quem envia.
- Fechar o app tenta avisar o servidor na saída, sem garantia. Se o aviso não chega, valem os 90 s.
- Quem sai antes conta com quem ficou para o resumo da noite. Se quem ficou tem o resumo desligado, ele
  não sai.
- Um kill vai em várias mensagens. Se uma falha no meio, conta como não entregue, e um reserva manda todas de
  novo.
- Se o Discord recebeu a mensagem e o aviso ao servidor falhou duas vezes, um reserva pode repetir o pull.
- O ensaio com dois apps e um canal de teste, a medida dos 90 s e dos 4 min e a conta de gravações no D1
  ainda dependem de uma raide com duas pessoas.

## Limites conhecidos da entrega A

- Dois envios que terminam no mesmo instante, com ids diferentes, ainda podem gerar duas noites ou
  repetir pull, quando um deles é enviado à mão. Os do ao vivo passam pela vez.
- Dois PCs da mesma conta enviando a mesma noite ao mesmo tempo: a análise do atrasado pode ficar no
  site até o próximo envio do outro. No ao vivo, a vez separa os PCs.
- Noites publicadas por versões antigas do app não dizem os pulls. Se duas se repetem em parte, a lista
  soma os repetidos; a noite aberta não, porque a junção tira os pulls iguais.
