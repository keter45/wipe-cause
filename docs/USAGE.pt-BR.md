# Guia de uso

[← Voltar ao README](../README.pt-BR.md)

## Instalar

1. **[Baixe o instalador](https://github.com/keter45/wipe-cause/releases/latest/download/WipeCause_x64-setup.exe)** (`WipeCause_x64-setup.exe`). Windows 10 ou 11 (o app usa o WebView2, que vem com o Windows).
2. Abra o arquivo. Na primeira vez, o Windows pode mostrar *"O Windows protegeu o computador"*: clique em **Mais informações → Executar assim mesmo** (o app ainda não tem certificado de assinatura pago).
3. Pronto. O app **se atualiza sozinho** quando sai versão nova: uma faixa avisa e um clique instala; não precisa baixar de novo.

### Ou use online

**[Abra o Wipe Cause no navegador](https://wipe-cause.pages.dev/)**, sem instalar: a Nova análise mostra o essencial em 3 passos (o combat log no jogo, a pasta `Logs` e a conta do Warcraft Logs). Escolha a pasta `Logs` do WoW (no Firefox, arraste a pasta para a página), arraste um `WoWCombatLog-….txt` ou abra um report do Warcraft Logs. É a mesma análise do app, rodando dentro do seu navegador — o log não sai do seu PC. Com a pasta, a Nova análise lista as noites como no app, e **Acompanhar a raid** reanalisa cada pull enquanto a aba fica aberta. No Chrome e no Edge a pasta fica guardada para as próximas visitas; no Firefox, ela vale até recarregar a página. Os envios automáticos a cada pull no ao vivo (Discord e guilda) precisam do app. Os vídeos do Warcraft Recorder (pasta local e nuvem da guilda) também funcionam no navegador. Para linkar direto um pull, passe o report e o fight do Warcraft Logs: `?report=<código>&fight=<id>` (com o Warcraft Logs conectado; sem `fight`, abre no resumo da noite).

> [!TIP]
> A análise roda localmente no seu PC — nada sai dele a menos que você publique para a guilda no site. A conta do Warcraft Logs é opcional e serve para ver os logs da guilda, completar o que o seu log não pegou, publicar na guilda e consultar parses/Desempenho/Tier.

### Primeiros passos

Na primeira vez, o app abre em **Configurações** com o passo a passo (depois ele fica em *Configurações → Como funciona*):

1. **Pasta de logs do WoW** — encontrada sozinha na maioria dos PCs (`World of Warcraft\_retail_\Logs`).
2. **No jogo** — em *Opções → Rede*, ligue o *Advanced Combat Logging*; antes do primeiro pull, `/combatlog` (ou o uploader do Warcraft Logs, que liga sozinho).
3. **Entrar com o Warcraft Logs** (recomendado) — com a sua conta o app vê os logs da sua guilda, completa o que faltou no seu log, liga o ao vivo sozinho e mostra o parse de cada um. Não precisa criar chave nem client.
4. **Opcional** — ligar o ao vivo quando o WoW abrir (com o app fechado, o jogo abre o Wipe Cause minimizado na bandeja e já ao vivo; um vigia leve, sem janela, inicia com o Windows), vídeos do Warcraft Recorder, Discord e IA.

## Como funciona

### 1. Escolha a noite

![Tela Escolha a noite: barra de filtro por boss com o The Twin Fangs escolhido e duas noites com o boss](screenshots/pt/logs.png)
<p align="center"><i>Uma linha por noite, com os bosses de cada uma. O filtro mostra só as noites de um boss.</i></p>

**Nova análise** junta os logs do seu PC e os reports da guilda no Warcraft Logs, uma linha por noite. **Analisar** usa o log do seu PC (rápido, sem baixar nada); **Analisar todos** lê um por um os logs da lista que ainda não foram analisados e guarda no histórico, para a Evolução. A pasta de logs inclui a `warcraftlogsarchive` do uploader do Warcraft Logs. Logs só de masmorra (M+) não aparecem. **Guilda / Pug / Todos** separa a raid da guilda das raids com outros personagens e gente aleatória: pelo núcleo de players que se repete nas suas noites (um mesmo log pode ter os dois, separados boss a boss). Para achar as noites de um boss, filtre por ele (e pela dificuldade) na barra acima da lista; a escolha fica lembrada. **Abrir arquivo…** analisa um log de outro lugar; **Detectar** volta para a pasta detectada sozinha e **Trocar pasta** escolhe outra.

Bosses e pulls que **não estão no seu log** mas estão no Warcraft Logs (você saiu antes, entrou depois, estava longe) aparecem com o ícone de download, e as noites que só existem no Warcraft Logs (os últimos 30 dias) aparecem com **Baixar**. **Completar** baixa só o que falta — demora alguns minutos, então é você quem decide; depois do primeiro download, reabrir é rápido. Masmorras (M+) ficam de fora, e wipes com menos de 30s são ignorados.

Cada análise fica salva na barra lateral, em **Noites**, com a data: **Fixar** guarda, **Apagar do histórico** tira uma e **Apagar todas as análises não fixadas** limpa o resto. No topo de uma noite aberta, **Reanalisar o log** lê de novo (depois de uma atualização do app ou de mudar uma regra), **Noites salvas** abre o histórico e **Escolher outra noite…** volta para a lista. No navegador sem o núcleo do app, a barra lateral mostra **Abrir relatório JSON**, que abre um relatório gerado com `wipe-cli analyze <log> --json`.

### 2. Veja por que deu wipe

No canto do cabeçalho, o número grande com barra é o progresso do pull (a fase e a vida dela, ou o boss principal); os outros bosses ficam numa linha menor e os adds agrupados por nome (ex.: Manifestation of Dread ×3). O topo do pull é o **veredito**: o boss em quanto ficou, o **gatilho** do wipe (a falha de mecânica que puxou as mortes do colapso: as dos 30 s até a call de wipe ou a N-ésima morte; mortes isoladas minutos antes não contam) e os erros de mecânica que causaram o wipe, com quem errou (os outros erros e avisos abrem em **Mostrar N outros erros e avisos**) (veja o [print do pull](screenshots/pt/pull.webp)). Abaixo, as abas. Cada erro com habilidade tem **▶ Replay m:ss**, que abre a aba Replay alguns segundos antes de quando ele aconteceu, e, quando o pull tem vídeo do Warcraft Recorder, **Vídeo**, que toca a gravação a partir de 5 s antes do mesmo momento.

Quando a raid desiste (depois de um desastre, vários players param de castar ao mesmo tempo e morrem), o pull mostra **Call de wipe** (ou **Possível call**, quando o sinal é mais fraco). Com a call certa, o que vem depois conta como o corte de mortes: ninguém leva culpa por morrer de propósito.

| Mortes | Mecânicas |
|---|---|
| ![Detalhe de uma morte: tipo spike, debuffs na hora da morte, mapa com a posição de todos e os últimos 15s](screenshots/pt/death.webp) | ![Aba Mecânicas: Stir the Depths com quem foi pego e quantas vezes, e Eternal Venom com os stacks de cada um](screenshots/pt/mechanics.webp) |
| Na frente, o essencial: **Como caiu** (a vida dos últimos 10 s e os golpes que pesaram), **Dano × cura** e **Na hora** (defensivo, healthstone e poção). Embaixo, os debuffs, o replay da morte e, recolhida, a lista de todos os eventos dos últimos 15 s. | Cada mecânica do boss com quem errou, quantas vezes, a primeira vez e como evitar. |

- **Interrupts**: casts que passaram, quem cortou, quem tentou e errou, quem podia e não cortou — e, com a escala colada, de quem era a vez.
- **Jogadores**: dano causado e tomado, defensivos, poções e a **nota** de cada um.

![Aba Jogadores: tabela com a nota de 0 a 100 de cada player, DPS, HPS, dano tomado, mortes e defensivos](screenshots/pt/players.webp)
<p align="center"><i>A nota de 0 a 100 desconta erros de mecânica, a vez perdida na escala de interrupts e a morte decisiva.</i></p>

## Resumo da noite e do boss

![Resumo da noite: tempo de raid, downtime, um cartão por boss com o resultado e a linha do tempo da noite](screenshots/pt/night.webp)
<p align="center"><i>O resumo da noite: tempo de raid, downtime entre os pulls, um cartão por boss e a linha do tempo com as pausas.</i></p>

Os cartões dos dois resumos recolhem e expandem, e o app lembra a escolha. No resumo da noite, **Gravidade das mortes: DPS** mostra, para cada DPS com pelo menos 30% dos pulls da noite e uma morte que conta, o que ainda estava livre na hora: defensivo grande, healthstone e poção (sem contar mortes depois da call de wipe nem as de uma mecânica que mata a raide: 5 ou mais mortes em 1,5 s, ou um golpe que é sempre wipe naquele boss).

No **resumo do boss**: o melhor pull, a maior causa dos wipes, o progresso pull a pull, a tabela **Causas dos wipes** (mecânica, gatilho, mortes e falhas), a linha do tempo do boss com os intervalos, o placar de vilões e mocinhos e o downtime.

![Resumo do boss: melhor pull 5.8%, maior causa Stone Breaker, gráfico de progresso por pull e o começo das métricas do grupo](screenshots/pt/boss.webp)

### Métricas do grupo

Escolha as mecânicas que importam para o grupo em **Adicionar métrica** (as que mais falharam vêm primeiro). Cada uma vira um cartão com as falhas pull a pull — clique numa barra para abrir o pull —, quem errou e quem ajudou. Nas métricas de hit (dano evitável, alcance do tank e posicionamento), o cartão mostra também o **dano tomado**: no total, por player e em cada pull. A métrica **Mortes sem pot/defensivo** lista as mortes em que defensivo, poção de vida ou healthstone estavam livres e não foram usados (sem call de wipe nem wipe geral): cada player mostra um ícone de pot (poção e healthstone) e um de defensivo, com o detalhe de cada item ao passar o mouse, e a lista **Morreram usando tudo** mostra quem morreu sem nada livre. Em **Quem errou**, cada linha mostra os hits e, ao lado, em quantos pulls a pessoa tomou dos pulls que ela jogou daquele boss (**81× · 14/14**; passe o mouse para ler por extenso); assim, quem entrou no meio da noite não parece melhor do que foi. Dá para reordenar e tirar; a escolha fica salva para aquele boss. Cada métrica é um cartão do *Compartilhar* do resumo do boss: dá para mandar só uma.

**Dano em alvo:** no fim do **Adicionar métrica**, escolha um alvo (os mais batidos primeiro), de onde contar (o início do pull ou o começo de uma fase) e a janela (ex.: 0:30 a 1:00). Vira um cartão com o dano da raide naquele alvo dentro da janela, pull a pull (média e melhor), e quem mais bateu. Dá para adicionar quantos quiser: cada alvo e janela é um cartão. Tries que não chegaram na janela ficam de fora; noites salvas antes da v0.55 precisam ser reanalisadas para ter o dano por alvo.

![Métricas do grupo: cartões de Stir the Depths, Visceral Burst e Eternal Venom com as falhas por pull, quem errou e quem ajudou](screenshots/pt/metrics.webp)

### De onde vieram os stacks

Em debuffs que acumulam, como o Eternal Venom do The Twin Fangs, o app diz de onde veio cada stack: os **evitáveis** (onda, orb caindo em cima, Vile Flood, linha do Corrosive Spit), os inevitáveis e os que foram tirados. A regra só culpa quem pegou stack evitável.

![De onde vieram os stacks do Eternal Venom: 601 evitáveis, 3.774 inevitáveis e a tabela por player](screenshots/pt/stacks.png)

### Tempo das intermissões

Fases em que o boss fica imune até o raid resolver a mecânica são cronometradas pull a pull, com o melhor da noite em cada vez.

![Tempo do Vitriolic Stasis pull a pull no Entombed Sentinels, com o melhor tempo de cada vez e as mortes na fase](screenshots/pt/phase.png)

### CDs de cura da note

A seção abre na **linha do tempo**, que funciona sem note: o dano da raide, a raide baixa e os golpes em cima; embaixo, um grupo por player com uma linha por CD e uma barra para cada uso (cura útil × overheal; redução de dano; CD de cura sem medição), com os alertas **sem dano**, **overheal alto** e **empilhado**. Uma linha fina depois de cada barra vai até o CD voltar. Os **buracos** são as colunas vermelhas: dano alto ou raide baixa sem CD ativo, com os CDs que estavam livres (na noite, "em X de Y pulls"). Com note, cada linha aparece na hora chamada, na cor do estado, e o "não usou" traz a causa: em recarga, usou em outro momento ou não usou no pull. As tabelas ficam em **Detalhes**.

Cole a note de CDs do addon (NSRT, a que o MRT mostra) na seção **CDs de cura**, no fim do resumo do boss (recolhe e expande), ou na aba do pull. Cada linha é casada com o cast do player: **na hora** (até 10 s), adiantado, atrasado ou não usou, e sem culpa quando a fase não chegou, acabou antes, o player morreu ou não tem a spell. O app mede e desconta o desvio do relógio do addon em cada fase (no The Coiled Altar, o P2 do addon começa uns 8 s depois). Quando a note mudar entre os pulls, clique em **Nova versão** antes de editar: cada pull é julgado pela versão que valia nele. A mesma caixa serve à escala de interrupts, que sai do bloco `intstart`…`intend`. A seção também mostra os **golpes do boss** (dano que não dá para evitar acima de 80% da vida máxima somada da raide, sem os tanks, em 5 s): se cada linha cobriu o golpe, a cura usada sem dano por perto e os golpes sem CD na note. Cada cura de CD mostra o **overheal** contra os healers de fora da mesma spec (e, na aba do pull, o número da noite ao lado); duas curas no mesmo golpe com overheal alto ficam **empilhadas**. No resumo do boss, a **Note sugerida** lista mudanças de um passo por versão (adicionar um CD livre num golpe sem CD, mover uma linha usada na hora mas fora do golpe): marque as que quiser e **Copiar** devolve a note colada só com essas mudanças. Regras: [heal-cd-note.md](heal-cd-note.md) (seção 9 para a linha do tempo).

## Mais recursos

### 🔴 Modo ao vivo e Discord

Com **Ao vivo** ligado (no topo), o app acompanha o `WoWCombatLog` mais recente da pasta de logs. Sem o WoW aberto neste PC e com a conta do Warcraft Logs, ele segue o log ao vivo da guilda (alguém precisa estar com o *Live Logging* do uploader ligado); com a opção *Ligar o ao vivo sozinho* (Configurações → Warcraft Logs), ele liga assim que a guilda começa a raid. Quando um pull termina, ele reanalisa o log em alguns segundos, abre o pull novo e mostra uma notificação — dá para ver o motivo do wipe antes do próximo pull.

Fechar a janela deixa o app na bandeja (perto do relógio), com o ao vivo rodando; clique no ícone para voltar e use **Sair** no menu do ícone para fechar de vez.

O aviso do pull tem um campo para anotar o motivo do wipe na hora, do jeito que a raid percebeu (ele não some enquanto você escreve). A anotação fica salva no PC, aparece no topo do pull (onde dá para editar depois), marca o pull na lista, vai no cartão de compartilhar e entra no contexto do "Perguntar à IA".

Em **Configurações → Discord**, cole o webhook do canal da raid. No modo ao vivo, tudo chega como imagem (o mesmo cartão do *Compartilhar*): em cada wipe, o motivo do wipe; em cada kill, o resumo do boss; e no fim da raid (ao vivo desligado ou 30 min sem pull novo), os cartões marcados do resumo da noite e, de cada boss sem kill na noite, os do resumo do boss. O pull, o resumo do boss e o resumo da noite também enviam na hora pelo *Compartilhar*, e chegam iguais aos automáticos (o mesmo título e o clipe no wipe). Cada envio automático (wipe, kill, resumo da noite e o clipe do wipe) liga e desliga separado, e **Enviar teste** confere o webhook. O botão **Discord** no topo pausa e religa o envio automático sem mexer nas opções (o *Compartilhar* continua funcionando).

### 📤 Compartilhar

O pull, o boss, a noite, a Evolução de um boss, o desempenho de um jogador e o modo solo têm **Compartilhar**: gera um cartão para **copiar como imagem** e colar no Discord/WhatsApp, **salvar como PNG ou HTML** (e **PDF** com links clicáveis, na versão Completo) ou **enviar a imagem ao Discord** pelo webhook configurado. Quando o pull tem erros que levaram ao wipe, ele também tem **Salvar clipe com o resumo do pull (WebP)** e **Mensagem no Discord**, um texto sobre o pull ou o boss.

No **resumo da noite** e no **resumo do boss**, a imagem é a própria tela, do jeito que você deixou (as métricas que escolheu, as listas que abriu com "+N") ([design](designs/page-share.md)). O menu tem **Marcados (N)**, só os cartões marcados, ou **Página inteira**, todos. **Escolher cartões** põe uma caixinha em cada cartão da tela e uma barra embaixo com **Todos**, a contagem, **Copiar imagem**, **Salvar imagem (PNG)** e **Imagem no Discord**; `Esc` ou **Concluir** sai. Dá para marcar só o cartão de uma métrica e mandar só ele. A escolha fica salva para cada tela (noite e boss) e vale também para o envio automático do ao vivo; métrica nova entra marcada. No Discord, uma página alta é cortada em imagens de até ~1600 px, uma por mensagem.

Nas outras telas, cada cartão tem duas versões:

- **Resumo** (padrão, e o que vai sozinho no ao vivo): o principal para uma olhada. No pull, o veredito, os 3 achados principais, as mortes decisivas, quem ficou abaixo de 80 e o mapa da falha; no solo, os seus números contra a referência e os 3 erros que mais custaram.
- **Completo**: tudo aberto, mais largo. Cada morte em ordem, as mecânicas com quem errou, os interrupts que passaram e a tabela dos jogadores (pull); os trechos em que a referência abriu vantagem, os cooldowns e o dano tomado a mais (solo); rotação, poções e setup (desempenho).

### 🏰 Noites da guilda no site

O botão **Publicar para a guilda**, no topo da tela com uma noite aberta, publica a noite com os replays no site ([design](designs/guild-share.md)). Quem publica entra com o Warcraft Logs e precisa ter personagem na guilda. As noites vão em formato binário compacto com Zstd ([design](designs/guild-compact-storage.md)), ~70% menor e descompactado no próprio navegador de quem abre (compatível com noites antigas; republicar libera espaço), com os replays da noite empacotados em um único arquivo. Depois, **Copiar link da guilda** dá o link: só quem entrar com o Warcraft Logs e tiver personagem na guilda vê as noites e os vídeos publicados na tela **Início** (descrita abaixo), sem precisar do log. Oficiais e o GM podem conectar uma conta da nuvem do Warcraft Recorder (de preferência somente leitura) em **Configurações → Guilda** para que todos os membros vejam os POVs da guilda direto no link, sem configurar nada. No app desktop com o ao vivo ligado, cada pull novo vai sozinho e o botão vira **Na guilda** com a hora do último envio ([design](designs/guild-live-publish.md)); dá para desligar em **Configurações → Guilda**. Se outra pessoa já publicou a mesma noite, o app mostra as duas versões e você escolhe qual fica.

Em **Configurações → Guilda** ficam o link, as noites publicadas (dá para apagar) com o espaço usado pela guilda, **Noites do seu histórico** para publicar as que faltam de uma vez (com retry automático e espaçamento entre requisições para evitar bloqueios da Cloudflare) e, para oficiais e o GM, **Gerar link novo**, que desliga o link antigo para todo mundo.

### 👁️ Link de visualização (experimental)

É um recurso experimental e fica escondido: em **Configurações → Sobre**, toque 7 vezes na versão para aparecer o grupo **Experimentais** (o botão "Desligar recursos experimentais" esconde de novo). Em **Experimentais → Link de visualização**, ligue a chave para gerar um link que abre este app no navegador de outra pessoa, **só para ver**: noites, pulls, replay e Evolução, sem poder analisar, apagar, ajustar regras ou enviar nada. As análises novas aparecem sozinhas: com o ao vivo ligado, em até 5 s, e quem está no último pull vai para o pull novo, com o aviso no canto; o topo mostra o ao vivo de quem compartilhou. O link funciona enquanto o app estiver aberto, e liga sozinho quando o app abre se você o deixou ligado. Os dados passam por um túnel gratuito do Cloudflare (na primeira vez o app baixa o `cloudflared`, ~60 MB).

**Link fixo:** conecte o GitHub no mesmo cartão (um token com a permissão `gist`; o botão "Criar token no GitHub" abre a página já com ela marcada). O app guarda o endereço atual do túnel num Gist secreto da sua conta, e o link passa a ser `keter45.github.io/wipe-cause/?v=…`, no site do Wipe Cause, o mesmo todo dia. Com o app desligado, quem abrir vê "o app de quem compartilhou está desligado", e a página tenta de novo sozinha. Sem o GitHub, o link é o do túnel (`….trycloudflare.com`) e muda a cada vez que ele abre.

Com o link ligado, toda mensagem que o app manda ao Discord (wipe, kill, resumo da noite, Compartilhar) leva no fim "👁️ Ver ao vivo" com o link (o fixo, se o GitHub estiver conectado).

Quem abre o link (da guilda ou de visualização) cai no **Início**: o pull da vez com o resultado (% do boss, selo de **Melhor pull**, nota de corte e barra até onde foi), o gatilho, a primeira morte, as mortes no tempo (uma bolinha por morte na cor da classe, com legenda visual e atalho **Ver detalhes →**) e os erros com barras (com atalho **Ver mecânicas →**); ao lado, o boss na noite (melhor pull, quantos pulls, tempo em combate, o que mais derrubou e quem mais morreu). Uma barra acima do pull começa por **Escolher personagem**: escolha o seu (dá para buscar pelo nome) e o card **Você neste pull** aparece no topo, em qualquer perfil, com atalho para o modo Solo; **Ver todos** desfaz. Ao lado, alterne os perfis prontos (**Essencial**, **Healer**, **Completo**) e abra **Personalizar** para ligar ou desligar cada bloco da tela (preferências salvas no navegador do visitante, com **Restaurar padrão**). As **Métricas do grupo** que você escolheu no resumo do boss também aparecem no pull: quantas vezes naquele pull (a barra vai até o pior pull da noite) e quem errou. Embaixo fica o **Replay** do pull, na própria página: cada ▶ (gatilho, primeira morte, card pessoal, cada erro) e cada bolinha de morte levam o replay até alguns segundos antes daquele momento e tocam, com o jogador selecionado. Uma faixa com uma barra por pull (com filtro **Todos / Melhores / Kills** e estrela no melhor pull) passa de pull em pull (as setas ← → também). Ao abrir a análise completa, abas técnicas secundárias (`Interrupts`, `CDs de cura` — mantida visível no perfil `Healer` do modo visitante — e `Habilidades do boss`) ficam recolhidas em **Mais ▾**; no modo visitante, aparece também **← Voltar ao resumo (pull N)** no topo. A página acompanha o pull novo sozinha; quem volta para um pull antigo vê o botão do pull novo. Cada pull, boss e noite tem o seu endereço: copie o da barra do navegador para mandar aquele pull, e use o voltar do navegador para ir à tela anterior. No celular, o link abre só nessa página, em uma coluna; o logo volta para ela.

O link mostra a tela como você a deixou: a note de CDs de cura, as métricas do grupo escolhidas em cada boss, os cards abertos ou recolhidos, os parses do WCL e as camadas do replay. Quando você muda algo, quem está com o link aberto vê em até meio minuto, sem poder editar. Notas dos pulls, marcas e configurações não vão.

Quem tiver o link vê todo o histórico, inclusive nomes dos players. **Gerar link novo** troca a chave e apaga o link fixo: quem tinha o antigo perde o acesso.

### 🧮 Nota por player

Cada player recebe uma nota de 0 a 100 por pull: parte de 100 e perde pontos por:

- **erros de mecânica**, pela gravidade da regra, até 3 por mecânica. Dano evitável de tank pesa metade, porque muitas vezes ele toma de propósito para segurar ou posicionar o boss;
- **deixar passar a própria vez** na escala de interrupts;
- **morte decisiva**, e mais se tinha defensivo sobrando.

No fim pesam o tempo vivo até a primeira morte e, no kill, o **parse do Warcraft Logs**: de 50 (a mediana) para cima não perde nada; abaixo perde proporcional, até 30% (parse 25 perde 15%). Wipe não tem parse, então fica sem essa parte. O parse é buscado uma vez (com o report da noite cadastrado e a conta do Warcraft Logs conectada) e fica salvo no app. Morte em **wipe geral** (mais de 5 mortes em até 1,5s — explosão, Execution, enrage) não conta: é consequência do wipe, e a culpa fica com a mecânica e quem a causou. Aparece na aba Jogadores (passe o mouse para ver os descontos), como média no placar do boss e por noite na Evolução.

### 🤖 Perguntar à IA

Cada pull tem a aba **Perguntar à IA**: a IA recebe um dossiê do pull (mecânicas do boss com as dicas das regras, veredito, mortes, defensivos, posições, escala de interrupts, dispels, notas e um resumo dos outros pulls da noite) e responde só com base nele. Dá para ver o dossiê, com o tamanho dele, em **Ver dossiê**.

Funciona com qualquer provedor no formato de chat da OpenAI, com presets para opções gratuitas: **Google Gemini** e **Groq** (planos gratuitos sem cartão), **OpenRouter** (modelos `:free`) e **Ollama** (roda no seu PC, grátis e offline), escolhidos em **Configurações → Perguntar à IA**. A chave de API fica no Gerenciador de Credenciais do Windows. Nos planos gratuitos, o provedor pode usar as perguntas para treinar modelos — o dossiê inclui os nomes dos players.

### ⚡ Desempenho

A aba **Desempenho** de cada pull compara um player com os **top players da mesma spec no Warcraft Logs**, com item level parecido (e tempo de kill parecido, se o pull foi kill). Na progressão não há tempo de kill: o fight do top é recortado no mesmo tempo que o player ficou vivo, então um wipe de 2:30 é comparado com os 2:30 iniciais do kill.

- **No topo**: no modo guilda, o jogador (o app lembra a escolha). Numa linha, **Comparar com** (Tops, Na raide ou Robô; para healer, no lugar dele, o selo **Composição parecida**), a referência (clique para trocar), o menu do Warcraft Logs e **Compartilhar**. Embaixo, quatro números com barra contra a referência: dano (ou HPS efetivo) por segundo vivo, tempo parado, cooldowns em dia e nota da rotação. Clicar num número abre a aba que o explica.
- **Para o próximo pull**: uma lista só, do que mais custou para o que menos, juntando os seus erros e o que a referência fez diferente (cooldown com menos usos ou atrasado, habilidade castada bem menos, poção, procs). Cada linha tem o momento (▶ no vídeo), o custo em barra e você × referência. Três à vista, o resto em **Mais N**; o que você fez certo aparece com ✓.
- **Abas** (a página abre na do erro que mais custou):
  - **Onde perdeu dano**: o seu dano a cada 5s contra o da referência, com o tempo em que você ficou parado, os golpes do boss depois dos quais você parou (◆) e os trechos de maior diferença: clique num número para ver os casts do trecho lado a lado, numa régua de segundos, com o tempo em que cada um ficou parado (hachurado) e quantos casts cada um fez. Clique numa habilidade para ver só os casts dela nas duas linhas. Para healer, **Cura**.
  - **Cooldowns**: uma linha por cooldown, com os usos da referência por trás, os seus em ponto e o tempo em que ficou pronto e parado em vermelho. Os que estão em dia ficam agrupados embaixo. Clique num uso para ver os casts dos 20s seguintes ao lado do mesmo uso da referência.
  - **Abertura**: a abertura dos tops, com **falta** embaixo do que não entrou na sua.
  - **Casts**: casts por minuto de cada habilidade em barras, começando só nas diferenças (**Todas** mostra o resto). Recolhidos embaixo: poções, dano tomado a mais e setup (status, talentos, itens, encantamentos e gemas).
  - **Guia da spec**: pontos principais e prioridade, com **você errou aqui** nas linhas em que você errou.
- **Compartilhar**: o relatório do jogador vira um cartão (veja [Compartilhar](#-compartilhar)) — para quem não tem o app.

Para usar os tops, entre com o Warcraft Logs em **Configurações → Warcraft Logs** (a aba mostra um botão **Conectar** que abre lá). O client próprio da API ([warcraftlogs.com/api/clients](https://www.warcraftlogs.com/api/clients/)) é uma opção avançada da mesma tela e fica no Gerenciador de Credenciais do Windows. As consultas enviam só boss, spec e códigos de report; as respostas ficam em cache. Para comparar com alguém da própria raid, escolha **Na raide** em **Comparar com**, na mesma aba. Se o link do report da noite estiver cadastrado, o pull também ganha links para o seu fight no Warcraft Logs e no WoWAnalyzer; com um top como referência, a aba também leva aos perfis dele no Raider.IO e no Warcraft Logs e aos dois logs lado a lado.

### 👤 Modo solo

No topo, **Guilda / Solo** troca o foco do app. No modo guilda, a pergunta é por que a raid wipou. No solo, é como **você** pode melhorar. "Você" é quem gravou o log; na análise do Warcraft Logs, ou para ver outro personagem, escolha na própria tela.

- **Pull → aba Você**: no topo, quatro cartões coloridos (verde bom, amarelo atenção, vermelho ruim, cinza só contexto): output, rotação, sobrevivência e erros de mecânica. Depois, **Para o próximo pull**, a mesma lista do [Desempenho](#-desempenho), e **Sobrevivência e mecânicas**: as suas mortes e erros de mecânica, cada um com um **replay** dos segundos antes (o seu caminho, os golpes que você tomou, o que estava no chão), e os defensivos que os tops da spec usam nas mecânicas deste boss. O cartão da rotação abre a Comparação detalhada.
- **Pull → aba Comparação detalhada**: a tela do [Desempenho](#-desempenho) com você: a [rotação base da spec](#-rotação), os cooldowns, a abertura, os casts e o guia, contra uma referência (um top da spec no Warcraft Logs, alguém da raid ou você em outro pull). Para healer, a primeira aba é a [cura comparada](#-healers), e a busca no Warcraft Logs traz kills de outras guildas com pelo menos 70% da nossa composição de healers; em Cooldowns, em qual mecânica do boss a referência usa cada cooldown grande.
- **Resumo da noite e do boss**: os seus pulls boss a boss, o melhor de cada um e os erros que se repetem.
- **Evolução**: um boss ao longo das noites salvas: o seu melhor output, a rotação, as mortes e os erros de mecânica por pull.

### 📜 Rotação

Cada spec pode ter a **rotação base escrita** em `rotations/<classe>-<spec>.yaml` (pontos principais, prioridade por árvore de herói em alvo único e AoE, abertura e checagens), feita a partir do guia de rotação do Wowhead e da APL do SimulationCraft do patch e calibrada nos logs dos melhores players do mundo de cada spec (o que nem eles cumprem sai). Na aba **Desempenho** (e na aba **Você** do modo solo), o log do player é lido contra ela: aproveitamento (0–100), os erros claros e os ajustes, com o momento de cada um (▶ no vídeo), a abertura e o uso dos cooldowns.

**Comparado com os tops neste boss:** o app traz embutida a mediana dos melhores players do mundo da spec em cada boss do raide. Cada item da rotação mostra o seu número ao lado do deles; a **abertura** é a dos tops naquele boss e na sua árvore de herói (ela muda de boss para boss e com os talentos), comparada com a sua; e aparecem também: a habilidade que eles usam bem mais ou menos naquele boss (AoE x alvo único), o cooldown que eles seguram para depois (ou soltam no pull), o momento da poção e onde você parou depois de uma mecânica do boss enquanto eles continuaram castando.

**Procs e cooldowns, como os tops decidem:** o app descobre nos logs dos tops quem gasta cada proc (Art of War → Blade of Justice, Divine Resonance → Hammer of Wrath...) e quais cooldowns eles soltam juntos, e aponta onde você decide diferente: o proc que você deixa acabar bem mais que eles ("Divine Resonance: você deixou acabar 51% (tops 0%)"), as outras habilidades que você casta com o proc esperando, o cooldown que eles usam assim que fica pronto e você segura, e o que eles alinham (Avenging Wrath junto do Wake of Ashes) e você não, com o ▶ de cada momento. Segurar para uma fase muda de boss para boss: com tops suficientes no boss, a comparação dos cooldowns é a daquele boss. Só aparece o que passa bem do que os próprios tops fazem, e proc que você nunca gastou (outro build) não é cobrado.

**O contexto da luta:** a rotação é comparada separada nos trechos em que você acertava 1 inimigo e nos de AoE (3 ou mais), com os tops daquele boss: "AoE: os tops usam Divine Storm em 80% dos casts; você em 20%". Pull bem mais curto que a luta dos tops (wipe numa fase do começo) não compara a mistura. Buffs e debuffs que os tops mantêm o tempo todo pela rotação (não os de equipamento) viram checagem de uptime sozinhos. E quando um talento muda a rotação dos tops em todos os bosses (não só nos de AoE, onde quem muda é a luta), quem joga esse build é comparado com os tops do mesmo build.

Na comparação da aba **Desempenho**, as mesmas decisões também são comparadas com a referência escolhida, alguém da raid ou um top do Warcraft Logs (o app baixa também os buffs dele): "Explosive Shot: depois de pronto, você leva 8.8s para usar, em média (Bettaozor 1.3s)". Com um log só não há como saber o que é normal, então aparece só diferença grande entre os dois e que também passa do que os tops fazem: o que dois bons players fazem diferente entre si é estilo, não erro.

Specs com rotação: todas as de dano — **Death Knight** (Frost, Unholy), **Demon Hunter** (Havoc, Devourer), **Druid** (Balance, Feral), **Evoker** (Devastation, Augmentation), **Hunter** (Beast Mastery, Marksmanship, Survival), **Mage** (Arcane, Fire, Frost), **Monk** (Windwalker), **Paladin** (Retribution), **Priest** (Shadow), **Rogue** (Assassination, Outlaw, Subtlety), **Shaman** (Elemental, Enhancement), **Warlock** (Affliction, Demonology, Destruction) e **Warrior** (Arms, Fury).

### 🤖 Robô (SimulationCraft)

Na aba **Desempenho**, **Comparar com → Robô (SimulationCraft)** põe o SimulationCraft para jogar o mesmo personagem: seu equipamento, talentos, consumíveis e buffs (Bloodlust e Power Infusion nos mesmos momentos), na kill da noite (sem kill, o pull mais longo em que você não morreu; se morreu em todos, o em que ficou vivo por mais tempo), andando o que a luta pediu e sem mecânicas. A diferença que sobra é rotação: o % do potencial do robô (com a faixa do robô em 1000 lutas), **O que mudar primeiro** com uma estimativa do dano, e as decisões em que você saiu da faixa de 20 lutas do robô. Não aparece para healer.

No resumo do boss, **Robô para a raide** simula a raide toda; a tabela de Jogadores e a Evolução mostram o % do potencial do robô de cada um. Na primeira vez o app baixa o SimulationCraft (~15 MB); a simulação roda só no app instalado (Windows).

### 💚 Healers

Cura não se compara com os tops: o HPS engana (raid tomando dano a mais, raid montada com poucos healers) e os logs do topo distorcem cada vez mais com o tempo. A referência de healer são **kills no mítico de outras guildas** (8 por boss em cada spec, tirados de várias páginas do ranking, sem o topo e sem usar o parse na escolha), com a **composição de healers mais parecida com a nossa** e sem os logs distorcidos (raid tomando dano demais ou cura concentrada num healer). Os healers da própria raid nunca são a referência: são quem a análise quer ajudar. Regras completas em [docs/healer-analysis.md](healer-analysis.md).

- **Contexto, não nota:** HPS, fatia da cura dos healers e dano tomado pela raid, cada um com a faixa da referência desenhada.
- **O que ajustar:** só onde a referência cumpre o que se cobra e você está fora da faixa dela: cooldown parado, proc perdido (Infusion of Light, Surge of Light, Strength of the Black Ox…), combinações da spec (Divine Toll dentro do Beacon of Virtue, Wild Growth antes do Convoke), Atonement/Renewing Mist/Rejuvenation na raid, tempo parado com gente ferida, mana sobrando no kill e overheal acima da referência.
- **De onde vem a cura:** a fatia de cada habilidade na cura, o overheal e os casts, seus e da referência.
- **Momentos dos cooldowns:** em qual mecânica do boss a maioria da referência usa cada cooldown grande ("2ª Stir the Depths · referência +3 s · você +8 s"), numa linha do tempo da luta.

A cura conta as absorções (Power Word: Shield e outros escudos), como no Warcraft Logs.

Specs com análise de healer: **Discipline Priest**, **Holy Priest**, **Holy Paladin**, **Restoration Druid**, **Restoration Shaman**, **Mistweaver Monk** e **Preservation Evoker**.

### 🛠️ Ajustar as regras do boss

Cada raid tem sua estratégia, então as regras dos bosses podem ser ajustadas sem mexer em arquivo:

- **Mecânicas do boss** (aba Mecânicas, botão **Mecânicas** no resumo do boss, ou o ⋯ de cada mecânica e de cada erro do veredito): escolha o nível de cada mecânica, **Causa do wipe**, **Grave**, **Leve**, **Só dados** (os números continuam nas Mecânicas, Métricas e Evolução, sem contar como erro) ou **Escondida**, e dê um apelido ("Fantasmas se encostando" no lugar de Malevolent Resonance; o nome do jogo continua ao lado). Nível e apelido valem na hora, em todas as noites salvas, sem reanalisar; o ⋯ mostra **Desfazer** logo depois da troca. A tela Mecânicas do boss tem busca, filtros (todas, com falha nesta noite, ajustadas, escondidas), uma tabela de onde cada nível aparece, **Acompanhar outra habilidade do boss** (regra nova que começa em Só dados) e **Suas regras**, onde você apaga as regras que criou. O **Avançado** de cada mecânica muda a análise: medir ou não (desligada, sai até dos números; para manter os números sem contar erro, use **Só dados**), quantos hits por player são tolerados, com quantos stacks avisar, o tempo máximo até o dispel, os stacks que matam, os tempos bom e lento de uma fase, quem pode ser culpado e os textos de dica e mensagem (**Aplicar e reanalisar**). O ↺ volta ao padrão do boss. Só o que muda em relação ao padrão é salvo, então os ajustes continuam valendo quando o app atualiza as regras.
- **Boss sem regras**: num boss de raide que o app ainda não conhece e em que você não criou regras, o veredito e a aba Mecânicas mostram um guia em três passos com as habilidades por onde começar; **Criar a primeira regra** leva à aba Habilidades do boss com as sugeridas marcadas. **Agora não** tira o guia do veredito daquele boss.
- **Foco da progressão (★)**: as mecânicas que estão segurando a progressão entram no veredito mesmo quando leves, vêm primeiro e pesam 1,5× na nota.
- A aba **Habilidades do boss** lista cada habilidade inimiga com a origem, os hits e o dano em players, traz o botão **Níveis** para ajustar como cada mecânica do boss aparece no app inteiro e marca as que uma regra já usa (**tem regra**). **+ criar regra** (aba Habilidades do boss): para algo que as regras não pegam, escolha em linguagem simples o que aquela habilidade significa ("tomar isso é erro", "tem que ser cortado", "stack que mata"…); a prévia mostra o que ela marcaria no pull.
- **Marcar erro**: para o que o log não prova (posição, bait, escala), marque no pull quem errou e o quê, como Grave ou Atenção — ou "essa morte foi erro do player" no detalhe da morte. Entra no veredito, na nota e no contexto da IA.
- **Exportar / Importar**: mande os ajustes de um boss para os officers usarem a mesma configuração.

O Avançado, a importação e as regras novas reanalisam o log aberto. Os ajustes ficam em `rule-tuning/<encounter_id>.json` na pasta de dados do app (`wipe-cli analyze <log> --tuning <pasta>` também aplica).

### ✋ Escala de interrupts, dispels e mecânicas especiais

Na aba **Interrupts**, cole a nota do MRT/NSRT (ou escreva `Cast: Fulano, Ciclano, Beltrano`, uma linha por add): o app confere cast a cast de quem era a vez, quem cortou, quem cobriu e em que vez o cast passou — e o veredito do pull e o Discord passam a apontar quem deixou passar.

As regras também cobrem:

- **`dispel`**: o tempo até o dispel de cada debuff e quem ficou sem.
- **`phase_duration`**: fases cronometradas, como o puzzle do Vitriolic Stasis no Entombed Sentinels.
- **Debuff acumulativo com fontes**: de onde veio cada stack (ex.: Eternal Venom no The Twin Fangs).
- **`exclusive_auras`**: quem pegou duas auras que não podem andar juntas. Ex.: Mark of Acid e Mark of Blood no Entombed Sentinels, quando alguém chega perto do outro boss no meio da luta; a troca de lado depois da intermissão não conta.

### 📍 Posições

Com Advanced Combat Logging, cada morte (antes do corte) vem com um **replay** dos 15 segundos antes dela: o caminho do player, a vida, cada golpe grande que ele tomou (com a mecânica que matou em destaque), a distância até o boss mais perto e todo mundo em volta, além de quem estava a menos de 8 jardas no momento. Mecânicas que dependem de movimentação ou de stacks ganham o mesmo replay: um por culpado em dano evitável, posicionamento, debuff que acumula e marca dupla (cada acerto aparece como um anel vermelho), e um por falha nas coletivas (soak, explosão, detonação do orb roxo). O log não registra poças nem gotas, mas registra onde cada player estava quando foi atingido por uma: todo replay desenha esses pontos no chão (gotas, poças, círculo de soak, projétil), com uma cor por mecânica. O mapa desenha o chão da arena pelos lugares em que alguém pisou no pull (o log não tem o mapa), com grade e régua de 10 jardas, e abre em onde a raid esteve durante o replay e alterna para o zoom em quem ele acompanha; dá para arrastar o mapa e usar a roda do mouse para zoom; espaço pausa e as setas avançam e voltam. Os casts dos bosses também aparecem: o ícone do spell e a barra de cast ao lado do boss enquanto ele casta, uma seta para onde ele olhava ao terminar, a área dos frontais como os Sever do Coiled Altar (um triângulo apontado para o alvo do boss durante o cast) e uma faixa embaixo do mapa com os casts de cada boss ao longo do replay.

No Coiled Altar Mythic, o app reconstrói onde estava cada orb (quem carregava, onde cada um caiu, quais o Sever quebrou) e, em cada detonação, aponta quem levou um orb até outro parado no chão: "Rainface levou o roxo a 7 jardas de um verde no chão". Quando ninguém chegou perto (ex.: sobrou roxo no tempo), não culpa ninguém.

A aba **Replay** (em "A luta") toca o pull inteiro visto de cima: o app relê só aquele pull no combat log e mostra todo mundo se movendo do começo ao fim, com os frontais do boss, as marcas no chão, as ondas (as Caustic Waves das caudas da Ula'tek saem de um ponto fora da arena, com a frente tracejada, na direção de quem elas acertaram; onda que não acertou ninguém não aparece) e os fantasmas. Como no replay do Warcraft Logs, tudo fica em cima do mapa: a vida dos bosses com o cast em andamento (clique para ver o dano que cada player deu naquele boss), os medidores de dano feito, dano tomado, dano tomado por habilidade, cura feita e cura recebida até aquele momento (clique numa categoria para abrir, botão direito volta) e o quadro do raid com a vida de cada player, quem está morto e o debuff crucial que ele carrega (os que as regras do boss conhecem), com o número de stacks no canto do ícone (o quadro da raide pode ser recolhido para liberar o mapa). Logo abaixo do mapa, a linha do tempo marca fases, mortes, falhas graves de mecânica e frontais do boss (**Uma faixa por mecânica** separa as falhas em uma faixa cada), e clicar em qualquer um vai para logo antes dele. Como no Warcraft Logs, cada faixa tem o **Nome** e a **Qtd.** na cor da gravidade, cada erro é um traço na cor da gravidade (o que deu certo, um traço verde baixo) e os casts do boss que duram aparecem como uma barra por baixo; a roda do mouse dá zoom nela (Shift + roda anda para os lados), e a velocidade vai de 0,25× a 8×. Em cima dela, numa linha só com o clipe, a velocidade e o tempo atual em destaque, os **momentos principais** do pull (primeiro erro grave, primeira morte, pico de erros, call de wipe ou, sem ela, o fim da análise) levam direto até cada um, com setas para pular de um ao outro. Mortes coladas viram uma bolha com quantas são, e clicar nela aproxima. Em **Níveis**, escolha o nível de cada habilidade (o mesmo da tela Mecânicas do boss; o padrão vem do boss): Causa do wipe e Grave aparecem na linha do tempo, Leve e Só dados ficam num grupo recolhido que abre com um clique, e as escondidas somem. O trecho depois da call de wipe fica hachurado. Com um player selecionado, só as mortes e os erros dele ficam acesos, e um bloco mostra quando ele esteve com cada debuff da regra e cada defensivo, com a % do pull. Qualquer replay vira um clipe animado (WebP) com o botão Clipe (um trecho de até 30 s, enquadramento **Raid toda** ou **Focado**, e zoom), para salvar ou mandar no Discord; no Compartilhar do pull e no modo ao vivo, cada wipe vai para o Discord com o cartão e um clipe dos erros que levaram ao wipe, em sequência (dá para desligar nas configurações do Discord). Clique num player no mapa ou no quadro do raid para seguir ele: o caminho fica em destaque, e um painel mostra a vida, os debuffs e defensivos ativos, as mortes e erros dele no pull e tudo o que aconteceu com ele nos últimos 15 segundos (dano tomado com a mecânica por trás, cura, casts, interrupts, dispels). O mapa também desenha o que o boss deixa em volta: no Coiled Altar, os orbs roxos e verdes no chão com o raio de perigo do roxo, um anel em quem carrega um, a área em volta de quem carrega e os machados girando (na P2 os machados somem e só voltam quando acertam alguém; o log só mostra onde o machado está de vez em quando; se alguém passa onde ele estaria sem levar dano, ele fica apagado, marcando onde estava). Também aparecem os defensivos de raid em área (Anti-Magic Zone, Darkness, Spirit Link Totem, Power Word: Barrier), em verde pontilhado pelo tempo que duram (o que ajuda é verde; o que é perigo, como áreas, chão e poças, fica em cores quentes), e os adds que precisam ser interrompidos, com a barra de cast desde que nascem (ela anda no ritmo real do cast, então um cast cortado para no ponto em que foi cortado, e curses que deixam o cast mais lento, como Curse of Tongues, esticam a barra) e o nome de quem cortou cada cast (somem quando são cortados ou morrem), os adds que precisam morrer e as linhas que eles soltam até o alvo. Os soaks aparecem como o círculo onde vão cair, com quantos players estão dentro e quantos precisam. Os orbs somem quando o frontal os quebra (o raid ganha uma stack de Venom Rupture por orb quebrado, então o app sabe quantos quebraram) e quando o boss explode os que sobraram, ao soltar orbs novos ou trocar de fase. As marcas de chão que o grupo coloca (world markers) também aparecem, como no jogo. O mapa tem o norte para cima, com a imagem da arena por baixo nos bosses que têm uma (todos do Venomous Abyss e o Kith'ix; a Nymrissa Wavecaller ainda não tem) (do raidplan.io, alinhada pelo lugar onde os players pisaram nos logs) e o chão andável marcado; fora dele fica escurecido. No canto do mapa, **Camadas** escolhe o que aparece, em seções (no chão, na cabeça, áreas e detalhes: as contagens, o próximo frontal e cast, as animações, o CC dos players, os portais de warlock, quem interrompeu o cast e os lugares da sala), com um selo de quantas estão ocultas; ao lado ficam **Nomes**, **Marcas** (as marcas de chão do grupo) e o enquadramento. Os nomes têm o mesmo tamanho na tela em qualquer zoom, cada player mantém o próprio nome fixo embaixo do ponto, e uma contagem em vários players vira uma etiqueta só, com o nome da mecânica e os segundos. Bosses e adds são o ícone redondo com um anel na cor deles; adds iguais colados viram um ícone só com o número, unidades coladas se afastam um pouco (com um fio até onde estão) e o zoom separa tudo. Funciona tanto para logs locais quanto para pulls vindos do Warcraft Logs (usando os eventos baixados/em cache do fight). Em boss de várias fases, a lista de pulls mostra a fase a que cada pull chegou (P2, Int., P3) em vez do HP do boss da primeira. No lugar do número de mortes, cada wipe mostra o ícone do que o puxou (a mecânica ligada às mortes); mortes separadas, sem uma causa comum, ficam com a caveira.

Na fase 2, quando dois Manifestation of Dread se encostam (Malevolent Resonance nos dois alvos), o app vê para onde cada alvo olhava nos 5 segundos antes. O log não mostra o fantasma andando, só onde ele começou a perseguir, mas o fantasma só anda com o alvo de costas, então olhar para aquele ponto é olhar para o fantasma. Quem passou a maior parte desse tempo de costas leva a culpa: "Anaxxi ficou de costas para o próprio fantasma 5s dos 5s antes de ele encostar no de Hazuki". Quando os dois olhavam, a culpa vai para o dono do fantasma que a simulação mostra andando (pelo menos 3 jd e um quarto do caminho; se os dois andaram, o que andou por último); só quando nenhum andou ninguém é culpado. O replay desenha cada fantasma: o caminho é simulado (ele anda até o dono enquanto o dono não olha) e ajustado ao que o log mostra, onde os dois fantasmas se encontraram na colisão e onde um fantasma alcançou o dono. Uma lista mostra quanto cada um tinha andado até aquele momento; andar nem sempre é erro, porque às vezes o player leva o fantasma de propósito.

Na intermissão do Entombed Sentinels, o app reconstrói os stacks de Helical Toxins de todo mundo (o log esconde o número inicial; ele sai do tick do debuff) e lista cada encontro com soma errada: 3 + 3 = 6 (ninguém limpa mais), ou um 1 + 1 que deixou dois 3 sem par. Em cada um diz quem andou até quem nos segundos antes, qual era o parceiro certo por perto, e mostra um replay das posições de quem tinha o debuff nos 15 segundos antes do encontro.

### 🗂️ Tiers

No topo da barra lateral, o seletor de tier (por exemplo **Midnight · Temporada 2**) escolhe o que a Evolução, o Tier e os bosses da Nova análise mostram (os de outros tiers ficam atrás do botão **N bosses de outros tiers**). Um tier junta todas as raides da temporada (a Temporada 2 tem The Venomous Abyss, The Tidebound Grotto e The Unbinding of Kith'ix). **Automático** segue o tier da última noite salva. Cada tier tem um selo: **Atual**, **Anterior** ou **PTR** (ainda não lançado). Noites do PTR ficam com o selo PTR na lateral, entram só na Evolução do tier delas enquanto ele é PTR e saem quando a raide lança; o Tier de um tier em PTR mostra a data de lançamento e os bosses. Na lista de noites, uma linha separa os tiers ([design](designs/raid-tiers.md)).

### 📈 Evolução

Na barra lateral, **Evolução** compara todas as noites salvas de um boss: melhor pull por noite, a % dos wipes em que cada mecânica foi o gatilho (dá para ver se o erro está diminuindo) e o painel **Métricas do grupo**, com a mesma escolha salva por boss do resumo (cada métrica com o total das noites e, nas de hit, o dano tomado; os players somados nas noites). Usa só a raid da guilda (dá para incluir os pugs). Na **progressão** (os wipes antes da primeira kill), o painel **Destaques da prog** separa melhores e piores entre quem jogou pelo menos 30% dos pulls, tudo por pull e com barras: **Quem menos morre** e **Quem mais morre** (mortes por pull, com algo livre, primeira morte e nos 20% melhores pulls de cada noite), **Quem mais causou wipes** (por morte decisiva, falha na mecânica que puxou o wipe ou tank que caiu antes da call), nota, dano evitável tomado (sem tanks), erros de mecânica, mais tempo vivo, quem mais evoluiu e mais piorou e o parse na kill. Nada nos Destaques conta mortes depois da call de wipe nem em wipe geral. Fora da prog, com todas as noites salvas do boss e só players com 50 ou mais pulls, vêm a **Gravidade das mortes** dos DPS (defensivo grande, healthstone e poção que ainda estavam livres ao morrer) e **Mortes que viraram wipe** (uma das 3 primeiras mortes, com o pull acabando em até 25 s; os 8 que mais têm, sem as kills); os dois não contam mortes depois da call de wipe nem as de uma mecânica que mata a raide (5 ou mais mortes em 1,5 s, ou um golpe que é sempre wipe naquele boss). A tabela de **Jogadores** traz nota média e mortes por pull, ordena por qualquer coluna e recolhe quem jogou menos de 30% dos pulls. **Reanalisar as noites deste boss** refaz as análises salvas do boss quando o núcleo muda (no app desktop e, na web, para noites do Warcraft Logs ou logs da pasta aberta). A Evolução e o Tier leem as noites uma vez e guardam o resultado: voltar para a tela é na hora, e ela relê sozinha depois de uma análise nova; o botão **Atualizar** (↻) lê de novo na hora que você quiser.

### 🏆 Tier

Na barra lateral, no modo Guilda, **Tier** mostra a raide inteira numa tela, quase toda em gráficos ([design](designs/tier-review.md)): a colocação da guilda no realm, na região e no mundo (Raider.IO); o tempo corrido do primeiro pull à última kill, as noites, o tempo em noites, o tempo em combate e o que foi chão entre pulls, com o calendário e os dias da semana; a **linha do tempo da prog** de cada boss contra a mediana das kills do grupo escolhido; **Contra as outras guildas**, com os pulls de cada guilda do grupo que matou o boss, a faixa típica no mundo (progstats.io) e **o nosso melhor boss** (**Comparar com**: o realm inteiro, ou as guildas que fecharam a raide na região ou no mundo; a escolha fica lembrada); um cartão curto por boss, na ordem das kills (pulls, noites, horas em combate, melhor % por noite, estrela, nêmesis e um meme escolhido por regra, com a regra escrita embaixo); os **Prêmios do tier**, com o top 3 de 16 prêmios (9 bons e 7 ruins) sobre a prog de todos os bosses somada (cada pessoa lidera no máximo um de cada lado), os **Títulos do tier**, um título para cada jogador que jogou a prog, sem repetir, pelo número em que mais se destacou (com um subtítulo de piada; passe o mouse para ver o motivo com os números; quem jogou menos de 10% ganha título de participação) ([design](designs/tier-titles.md)), e os números do tier. Com a conta do Warcraft Logs conectada, o tempo e os pulls vêm de todos os reports da guilda na raide, e as noites da prog que estão só no Warcraft Logs (o log saiu do PC ou nunca foi analisado) aparecem num aviso e com contorno no calendário: **Analisar N noites** analisa todas de uma vez pelo Warcraft Logs (leva alguns minutos e gasta pontos da API), e elas entram no Tier e na Evolução; sem ela, só das noites salvas, e a colocação e a comparação somem. Estrela, nêmesis e prêmios vêm das noites analisadas e só contam quem jogou ao menos 50% dos pulls da prog de cada boss.

**Compartilhar**, no topo da tela, manda o tier em cartões, um por seção ([design](designs/tier-share.md)): no resumo, a abertura (colocação, tempos e a linha do tempo), as outras guildas, boss a boss, os prêmios só com o 1º lugar e os títulos (com o motivo escrito); no completo, também o calendário, os prêmios bons e os ruins em cartões separados com o top 3 e os números do tier. **Copiar imagem** e **Salvar imagem** levam a página inteira, com todos os cartões um embaixo do outro. **Salvar vídeo do tier (WebP)** junta os cartões do resumo, menos os títulos, num vídeo de uns 17 s (o cartão alto desce devagar). No Discord, cada cartão vai numa mensagem, e o vídeo vai junto da primeira (com o clipe do Discord ligado); com o link de visualização ligado, a mensagem leva o link direto no Tier, e quem abre vê a tela inteira com os números de quem compartilhou (o link leva a guilda e os reports do Warcraft Logs já buscados).

### 🌐 Warcraft Logs

Com a conta do Warcraft Logs, os reports da sua guilda (inclusive os não listados) aparecem em **Nova análise**, junto dos logs do PC; um link de fora da lista pode ser colado no fim da tela. O que estiver num log do seu PC sai dele; do Warcraft Logs só se baixa o que falta (os eventos baixados ficam no disco, para reanalisar sem gastar a API). Várias pessoas subiram a mesma noite? Os reports viram uma análise só, com uma cópia de cada pull.

Com a conta do Warcraft Logs conectada, o app acha sozinho o report da noite: procura nas guildas do login e nos reports que você subiu, perto do horário do log, e fica com o que tem os mesmos pulls (boss, dificuldade e horário). Sem login, ou para trocar, cole o link na barra do Warcraft Logs (fica salvo para aquele arquivo de log; "Remover" faz o app não procurar de novo). Cada pull ganha um botão que abre o report já filtrado no boss e na dificuldade, com o número do pull como o WCL mostra ("Wipe 13") — ele conta também os pulls curtos que o app ignora. O botão do report não usa a API.

### 🎥 Warcraft Recorder

Se você grava as lutas com o [Warcraft Recorder](https://warcraftrecorder.com), cadastre a pasta dos vídeos (**Configurações → Vídeos do Warcraft Recorder**, ou o botão **Vídeos** no topo). Sem cadastro, o app tenta detectar a pasta pela configuração do Recorder e casa cada vídeo com o pull pelo boss e horário de início. No pull aparece o botão **▶ Vídeo**, e cada morte, gatilho e evento de mecânica ganha um **▶** que abre o vídeo 5s antes do momento.

**Vídeos da guilda (nuvem do Recorder):** em *Configurações → Vídeos do Warcraft Recorder*, entre com a conta da nuvem do Warcraft Recorder. Os vídeos que a guilda sobe viram outros pontos de vista de cada pull: no player, troque de POV e o vídeo continua no mesmo segundo.

### ⚙️ Configurações

Tudo o que o app precisa fica em **Configurações** (rodapé da barra lateral):

- **Geral:** idioma, ao vivo quando o WoW abre (o app abre na bandeja, já acompanhando a raid) e o corte de mortes padrão para logs novos. Cada linha tem o controle à direita e vale na hora.
- **Logs do WoW:** a pasta de logs do WoW e o combat log no jogo (`/combatlog` + Advanced Combat Logging — o app avisa se o log aberto veio sem ele).
- **Integrações** (opcionais): Warcraft Logs, Guilda (as noites no site da guilda; precisa do Warcraft Logs), Discord, vídeos do Warcraft Recorder e o provedor do "Perguntar à IA", dois por linha.
- **Sobre:** versão, atualizações e a pasta das regras de boss (arquivos `.yaml` nela substituem as regras embutidas).

Cada cartão mostra o status ao lado do nome (✓ pronto, ! falta, ○ desligado) e um botão que diz o que faz (**Configurar**, **Editar**, **Como ligar**); o cartão aberto ocupa a linha inteira. Os interruptores, como os envios automáticos do Discord, valem na hora; campos de texto, como o webhook, têm o botão de salvar.

Quando um recurso depende de uma integração que ainda não foi ligada, ele mostra um atalho que abre a seção certa.

**Analisar até N mortes** (topo da tela; o padrão, 4, fica em Configurações): depois de algumas mortes o wipe já está decidido. Erros de mecânica, falhas, interrupts e o gatilho só contam até a N-ésima morte de cada wipe (kill não tem corte); o resto aparece esmaecido. Mudar o N é instantâneo (0 = conta tudo).

### 💜 Apoie o Wipe Cause

O coração no rodapé da barra lateral abre a tela de doação, com o Buy me a coffee e o Pix (QR code e copia e cola). Doar é opcional: nada no app fica preso a doação.

### 🗣️ Idiomas

O app é em inglês e português (Brasil): inglês por padrão, português quando o computador está em português, e troca em **Configurações**, na hora e sem perder o que está aberto. A análise, as dicas das regras, a rotação, os cartões de compartilhar, as mensagens do Discord, o dossiê da IA e o menu da bandeja seguem o idioma escolhido. Nomes de habilidades, bosses e mecânicas ficam em inglês nos dois, como vêm do jogo.
