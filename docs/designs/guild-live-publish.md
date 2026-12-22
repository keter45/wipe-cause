# Publicar para a guilda sozinho no ao vivo

* **Author:** @keter45
* **Status:** Implemented
* **Date:** 2026-12-10. Veio do pedido do desenvolvedor: "o processo do push to guild quando
  estiver no live [deve ser] automático. O push to guild deve existir apenas para análises passadas,
  ou quando houver conflito, 2 pessoas subindo o mesmo dia para a guilda".

Convenção: títulos do template em inglês; o resto, em português. Complementa
[guild-share.md](guild-share.md).

> **Mudou depois:** a mesma raide pode ter várias partes no site, e conflito passou a ser só o de
> pulls repetidos, e com várias pessoas no ao vivo só uma publica por vez. Ver [raid-turn.md](raid-turn.md).

## Overview

Com o ao vivo ligado e a pessoa na guilda (login do Warcraft Logs), cada pull analisado vai para o
site da guilda sozinho: a análise da noite e o replay do pull novo. O botão **Guilda** do topo deixa
de aparecer na noite ao vivo e fica para as noites passadas. Se outra pessoa já publicou a mesma
noite, o envio sozinho para e o botão volta, com a escolha entre deixar a versão dela ou substituir.

## The Problem

- Hoje publicar é sempre à mão ([GuildPublish.tsx](../../src/components/GuildPublish.tsx)). Durante a
  raid ninguém lembra, e a guilda só vê a noite no dia seguinte.
- Duas pessoas com o log podem publicar a mesma noite. O id da noite vem do nome do arquivo de log
  (`entryId(publicPath(...))` em [guild.ts](../../src/lib/guild.ts)), diferente em cada PC, então o
  site mostra a mesma noite duas vezes. Com o mesmo report do WCL, o segundo sobrescreve o primeiro
  sem aviso.

## Goals

1. Ao vivo + guilda: cada pull novo da raide fica no site em segundos, sem clique.
2. O envio por pull manda só o que mudou: a análise, a versão da Evolução e o replay do pull novo.
3. Uma noite de raide da guilda tem uma versão no site. Quando duas pessoas publicam a mesma, a
   segunda decide, vendo as duas.
4. O botão **Guilda** só nas noites passadas e nas noites em conflito.

## Non-Goals

- Juntar as duas versões da noite numa só (pulls de um log com os do outro).
- Publicar sozinho fora do ao vivo (abrir um log antigo continua manual, ou pelo "Publicar as N
  noites" de Configurações → Guilda).
- Ao vivo no site: hoje é só do app. Quando existir (design `web-logs-folder.md`, PR #149), usa
  o mesmo gancho.

## Open Questions

1. **Quem pode substituir a versão de outra pessoa?** Proposta: qualquer membro, com a confirmação
   mostrando as duas versões (quem publicou, pulls, melhor try). Alternativa: só quem publicou ou um
   oficial, como o apagar de hoje.
2. **O que é "a mesma noite"?** Proposta: o mesmo dia de raide (a data de início, contando a
   madrugada como o dia anterior até 6h) com pelo menos um boss em comum na mesma dificuldade. Duas
   raides da guilda no mesmo dia em bosses ou dificuldades diferentes não são conflito.
3. **Ligado por padrão?** Proposta: sim, para quem tem a guilda no login; Configurações → Guilda tem
   **Publicar sozinho no ao vivo** para desligar.

## Critical User Journeys

### CUJ 1: o raid leader com o ao vivo

1. Liga o ao vivo (ou ele liga sozinho quando o WoW abre). No topo, no lugar do botão Guilda, um
   indicador: **Na guilda** com a hora do último envio.
2. Cada wipe: a análise aparece no app e, alguns segundos depois, o indicador muda de hora.
3. Quem abre o link da guilda no Discord vê o pull que acabou de acontecer.

### CUJ 2: duas pessoas com o ao vivo

1. A primeira a publicar a noite fica com ela; o envio dela segue normal.
2. Na segunda, o primeiro envio volta como conflito. O indicador sai e o botão Guilda reaparece.
3. Ao abrir: **Esta noite já está no site**, com as duas versões lado a lado (quem, pulls, melhor try) e **Deixar a de Fulano** ou
   **Substituir pela minha**. Substituir apaga a versão dela e liga o envio sozinho desta pessoa
   para a noite.

### CUJ 3: noite passada

1. Abre uma noite do histórico: o botão Guilda está lá, como hoje.
2. Se a noite já está no site por outra pessoa, o popover mostra o conflito antes de publicar.

## Technical Plan

### Referências consultadas

| Fonte | O que diz | Decisão que orientou |
| :--- | :--- | :--- |
| NN/g, [10 heurísticas](https://www.nngroup.com/articles/ten-usability-heuristics/), 1 (visibilidade do estado) | O sistema deve dizer o que está acontecendo | Indicador **Na guilda · 21:43** no lugar do botão, com "Publicando…" e o erro com **Tentar de novo** |
| NN/g, [10 heurísticas](https://www.nngroup.com/articles/ten-usability-heuristics/), 5 (prevenção de erros) | Pedir confirmação antes de ações difíceis de desfazer, mostrando o que muda | Substituir a versão de outra pessoa só com as duas versões à vista |
| Warcraft Logs Uploader, "Live Logging" | Durante a raide o report é atualizado sozinho a cada pull; quem segue o link vê o pull novo | Envio sozinho por pull, sem clique, e só do que mudou |
| Google Docs e Dropbox (salvar sozinho e "cópia em conflito") | Salvar sozinho com o estado discreto no topo; o conflito para o salvamento e pede uma decisão | O envio sozinho para no conflito, e a decisão volta para a pessoa |

### Conflito (servidor)

- `nights` ganha `raid_day` (texto `AAAA-MM-DD`) e `bosses` (lista `encounterId:dificuldade`),
  calculados no app e enviados no `begin` e no `commit` (ver a nota "Na implementação" abaixo).
- `begin` responde `409 conflict` com `{ night, by, pulls, kills, bestHp, bestPhase, publishedAt }`
  quando há outra noite da guilda, de **outra pessoa**, com o mesmo id (o mesmo report do WCL) ou no
  mesmo dia de raide com boss em comum. Com `replace: <night>`
  no corpo, o `commit` apaga a noite indicada (mesma regra do apagar, ajustada pela Questão 1).
- Mesma pessoa no mesmo dia (dois logs, ou WCL e log) não é conflito: vira a mesma noite, com o
  `night` da que já está no site.
- **Na implementação:** sem `ALTER TABLE`. `raidDay` e `bosses` ficam dentro do JSON `entry` da
  noite, que o D1 já guarda, e o servidor compara por ele. "Vira a mesma noite" da mesma pessoa:
  o `commit` apaga as noites dela no mesmo dia com outro id, e a nova fica no lugar. Substituir com
  o mesmo id (o mesmo report do WCL) não mantém nenhum replay da versão da outra pessoa.

### Envio sozinho (app)

- `src/lib/guildLive.ts` (novo): `publishLive(report)` chamado no `onLiveReport` de
  [App.tsx](../../src/App.tsx) quando há pull novo da raide.
- Fila de um: se um envio está em curso, o próximo espera e manda o estado mais novo (dois pulls
  seguidos viram um envio).
- Por envio: `report`, `trend` e os replays dos pulls ainda não publicados; o `commit` leva `keep`
  com os já publicados, que o servidor mantém (o mesmo `keep` de hoje). Cerca de 3 gravações por
  pull, contra 2 + N por publicação inteira; uma noite de 25 pulls fica em ~80 gravações, dentro das
  1.000 por dia do KV.
  (Depois, em 2026-12-10, a versão da Evolução deixou de ser enviada, ver
  [guild-share.md](guild-share.md), Dados: o envio por pull fica em ~2 gravações.)
- Falha (rede, sessão): tenta de novo no próximo pull; o indicador mostra o erro com **Tentar de
  novo**.
- Conflito: guarda `conflict` para a noite e para de enviar até a decisão.
- **Na implementação:** `publishNight` faz um `begin` antes de reler os replays (sem gravar nada),
  para o conflito sair sem o trabalho de reler o log; o "Publicar as N noites" usa isso para pular
  as noites em conflito sem demora. O indicador e a chave **Publicar sozinho no ao vivo** só
  aparecem no app, onde existe o ao vivo.

### Interface

- [Header.tsx](../../src/components/Header.tsx) diz ao botão se a noite aberta é a do ao vivo
  (`liveNight`). Em [GuildPublish.tsx](../../src/components/GuildPublish.tsx), nessa noite, com o
  envio sozinho ligado e sem conflito, o indicador (ícone de nuvem + **Na guilda** + hora;
  "Publicando…"; erro em vermelho com **Tentar de novo** e o texto do erro no tooltip). Nas outras,
  o botão Guilda de hoje.
- [GuildPublish.tsx](../../src/components/GuildPublish.tsx): o estado de conflito com as duas
  versões e os dois botões.
- Configurações → Guilda: **Publicar sozinho no ao vivo** (ligado), e o "Publicar as N noites" pula
  as noites em conflito, listadas à parte.
- Textos novos em pt-BR e inglês.

## Alternatives Considered

| Alternativa | Por que não |
| :--- | :--- |
| Publicar a noite inteira a cada pull | 2 + N gravações por pull: uma noite de 25 pulls passaria de 350 gravações, perto do limite diário do KV com duas raides. |
| Publicar só no fim do ao vivo | A guilda não vê o pull durante a raide, que é o motivo do pedido. |
| A última a publicar ganha sempre | Duas pessoas com o ao vivo se sobrescreveriam a cada pull, e o site alternaria entre as versões. |
| Juntar as duas versões | Os logs diferem (quem saiu, quem entrou depois); juntar análises exige o núcleo e fica fora (Non-Goals). |

## Non-Functional Requirements

- **Custo:** ~3 gravações no KV por pull; nada novo no plano grátis.
- **Raide primeiro:** o envio roda depois da análise e do aviso do pull, sem atrasar a tela.
- **Privacidade:** o mesmo de [guild-share.md](guild-share.md): só o nome do arquivo de log sai do PC.
- **Bilíngue:** textos novos em pt-BR e inglês.

## Detailed Implementation Plan

1. Servidor: `raidDay`, `bosses` e `replace` no `begin`/`commit` (dentro do `entry` da noite), o `409 conflict`; testes em
   `functions/lib/api.test.ts`.
2. `publishNight` com `published` (os replays já no site, que não vão de novo) e `replace`; `raidDay()` e `nightBosses()` em
   `guild.ts`, com testes.
3. `guildLive.ts` com a fila de um e o estado por noite; gancho no `onLiveReport`.
4. Indicador no topo, conflito no popover, chave em Configurações → Guilda, bulk pulando conflitos.
5. Docs: APP-MAP (3.25), guild-share.md (link para este), README nas duas línguas.

### Verification Plan

- Testes do servidor: conflito com outra pessoa, sem conflito com a mesma pessoa, boss ou dificuldade
  diferente, `replace`.
- Teste do `guildLive`: dois pulls seguidos viram um envio; o segundo envio leva `keep` com os
  replays do primeiro.
- No app com o `scripts/simulate-live.mjs`: cada pull no link da guilda; com uma segunda conta (ou
  outra noite publicada no mesmo dia por outro usuário de teste no banco local), o conflito e as
  duas escolhas.
