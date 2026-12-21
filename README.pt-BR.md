<p align="center">
  <a href="https://github.com/keter45/wipe-cause/releases/latest/download/WipeCause_x64-setup.exe"><img src="https://img.shields.io/github/v/release/keter45/wipe-cause?style=for-the-badge&label=Baixar%20para%20Windows&logo=windows&logoColor=white&color=d4a54a" alt="Baixar para Windows" height="40"></a>
  <a href="https://wipe-cause.pages.dev/"><img src="https://img.shields.io/badge/Usar%20online-sem%20instalar-4cc38a?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Usar online, sem instalar" height="40"></a>
</p>

<p align="center">
  <img src="app-icon.svg" width="96" alt="Wipe Cause">
</p>

<h1 align="center">Wipe Cause — Analisador de Raid e Combat Log para World of Warcraft</h1>

<p align="center">
  <b>Transforme a próxima try em progresso.</b><br>
  Analisador gratuito e open-source de combat log do WoW com replay 2D da luta, diagnóstico do wipe, detalhes de mortes e resumos ao vivo no Discord.<br>
  Análise da raid para sua guilda e evolução Solo para seu personagem — a partir do <code>WoWCombatLog.txt</code> local ou do Warcraft Logs.
</p>

<p align="center">
  <a href="https://github.com/keter45/wipe-cause/releases/latest"><img src="https://img.shields.io/github/v/release/keter45/wipe-cause?label=vers%C3%A3o&color=d4a54a" alt="Última versão"></a>
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?logo=windows" alt="Windows 10 e 11">
  <img src="https://img.shields.io/badge/idiomas-portugu%C3%AAs%20%C2%B7%20English-4cc38a" alt="Português e inglês">
</p>

<p align="center">
  <a href="https://wipe-cause.pages.dev/pt-br/">Visão geral</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/keter45/wipe-cause/releases/latest">Novidades da versão</a>
  &nbsp;·&nbsp;
  <a href="README.md">English</a>
</p>

<p align="center">
  <a href="#veja-em-ação">Veja em ação</a> ·
  <a href="#comece-aqui">Comece aqui</a> ·
  <a href="docs/USAGE.pt-BR.md">Guia de uso</a> ·
  <a href="docs/CONTRIBUTING.pt-BR.md">Contribuir</a> ·
  <a href="#apoie-o-projeto">Apoie ♥</a>
</p>

![Replay atual do The Coiled Altar com arena, fantasmas, medidor de dano, quadro da raide e linha do tempo](docs/screenshots/pt/replay-overview.webp)

<p align="center"><i>Reveja a luta, encontre o erro e leve o ajuste para a próxima try.</i></p>

## Veja em ação

### A luta inteira, no mapa e na linha do tempo

Acompanhe os players na arena junto de frontais, áreas, orbs e fantasmas das mecânicas. O quadro da raide mostra vida e debuffs; os medidores acompanham dano e cura. Selecione um player no mapa ou nos frames para investigar o que aconteceu com ele.

Navegue pelas fases, mortes e falhas ou abra as faixas de cada mecânica. Clique em uma marca para ir direto ao evento, ajuste o zoom da linha do tempo e reveja o trecho na velocidade que precisar.

![Linha do tempo do replay com fases, mortes e faixas de mecânicas](docs/screenshots/pt/replay-timeline.webp)

### Do erro ao clipe para a raid

Escolha o início e o fim do trecho, ajuste a câmera e exporte um **WebP animado** com a arena inteira ou foco no player. No modo ao vivo, o app também pode enviar o clipe do wipe ao Discord.

<p align="center">
  <img src="docs/screenshots/pt/replay.webp" alt="Clipe de dez segundos do replay, focado em Kaelis durante a mecânica dos fantasmas" width="640">
</p>

### Entenda as mortes. Acerte as mecânicas.

Veja o golpe final, os debuffs ativos, a cura recebida e os defensivos que sobraram. Cada mecânica mostra quem errou, quantas vezes e o que fazer diferente.

<details>
<summary>Veja o diagnóstico do pull</summary>

![Análise de um pull com o gatilho do wipe, os erros de mecânica e os players envolvidos](docs/screenshots/pt/pull.webp)

</details>

![Detalhes de uma morte com dano, cura, debuffs e posição do player](docs/screenshots/pt/death.webp)

![Falhas de mecânica com os players envolvidos e dicas para evitar o erro](docs/screenshots/pt/mechanics.webp)

### Faça cada noite de raid render

Encontre a melhor try, as causas recorrentes dos wipes e o tempo parado. Acompanhe as mecânicas que o grupo quer melhorar, pull a pull, e compare a evolução entre noites salvas.

![Resumo do boss com a melhor try, a principal causa dos wipes e o progresso entre tentativas](docs/screenshots/pt/boss.webp)

![Métricas do grupo com falhas de mecânica por pull e a contribuição de cada player](docs/screenshots/pt/metrics.webp)

### Melhore o seu próprio jogo

Mude para **Solo** e veja sua rotação, cooldowns, sobrevivência e os erros que mais custaram. Compare com os tops da sua spec no mesmo boss. Para healers, veja cura e cobertura de cooldowns com referências de outras guildas.

![Modo solo com desempenho do personagem, sobrevivência e prioridades para o próximo pull](docs/screenshots/pt/solo.webp)

### Leve a análise para o Discord

No **modo ao vivo**, veja a análise entre pulls e envie automaticamente o cartão do wipe e o clipe do replay ao canal da raid. Compartilhe resumos do pull, do boss e da noite como imagem, HTML ou PDF.

![Cartão para compartilhar com o motivo do wipe, as mortes decisivas e os principais erros](docs/screenshots/pt/share.webp)

| Também tem | Para que serve |
| --- | --- |
| **Warcraft Logs** | Reúne logs locais e reports da guilda; baixa os pulls que faltam. |
| **Warcraft Recorder** | Abre o vídeo no instante do erro e alterna entre POVs da guilda. |
| **Interrupts e dispels** | Mostra cortes perdidos, escala de interrupts e o momento dos dispels. |
| **Perguntar à IA** | Responde com as mortes, mecânicas e anotações do pull como contexto. |
| **Português e inglês** | Troca o idioma da interface, da análise e dos cartões juntos. |

## Comece aqui

**[Baixe para Windows](https://github.com/keter45/wipe-cause/releases/latest/download/WipeCause_x64-setup.exe)** ou **[abra no navegador](https://wipe-cause.pages.dev/)**.

1. No WoW, ative **Advanced Combat Logging** em *Opções → Rede* e digite `/combatlog` antes da raid.
2. Abra o log no Wipe Cause. O app costuma encontrar a pasta de logs do WoW sozinho; no navegador, escolha a pasta `Logs` (no Firefox, arraste a pasta para a página) ou arraste o `WoWCombatLog.txt`.
3. Escolha a noite, o boss e o pull. Conecte o Warcraft Logs para trazer os reports da guilda.

O app adiciona vídeos do Warcraft Recorder, posts automáticos no Discord, o ao vivo com a janela fechada e atualizações automáticas. **O navegador faz a mesma análise localmente**, sem instalar, e acompanha a raid com a aba aberta.

**Para a guilda ver sem log:** com uma noite aberta, o botão **Publicar para a guilda** no topo publica a análise e os replays no site (login do Warcraft Logs). Quem é da guilda abre pelo link da guilda, em *Configurações → Guilda*, sem instalar, entrando com o Warcraft Logs (é preciso ter um personagem na guilda). No app desktop, com o ao vivo ligado, cada pull vai para o site sozinho.

Para linkar direto um pull, passe o report e o fight do Warcraft Logs: `https://wipe-cause.pages.dev/?report=<código>&fight=<id>` (com o Warcraft Logs conectado; sem `fight`, abre no resumo da noite).

<details>
<summary>Aviso na instalação do Windows</summary>

Na primeira execução, o Windows pode mostrar “O Windows protegeu o computador” porque o app ainda não tem certificado de assinatura pago. Clique em **Mais informações → Executar assim mesmo** para continuar.

</details>

Seu combat log é analisado no seu PC. As integrações opcionais se conectam aos respectivos serviços; **Perguntar à IA** envia o contexto do pull, incluindo nomes dos players, ao provedor escolhido.

Para configurar integrações ou contribuir, veja o **[guia de uso](docs/USAGE.pt-BR.md)** e o **[guia de desenvolvimento](docs/CONTRIBUTING.pt-BR.md)**.

Os mapas das arenas no replay são do [RaidPlan.io](https://raidplan.io).

## Apoie o projeto

O Wipe Cause é grátis e feito por uma pessoa só. Se ele ajuda a sua raide, você pode ajudar a manter os bosses, as specs e as correções em dia. Doar é opcional: nada no app fica preso a doação.

<table>
  <tr>
    <th>Brasil · Pix</th>
    <th>Internacional</th>
  </tr>
  <tr>
    <td align="center">
      <img src="src/assets/pix-qr.svg" width="180" alt="QR code do Pix para Vinicius de Andrade"><br>
      <sub>Escaneie no app do seu banco</sub>
    </td>
    <td align="center">
      <a href="https://buymeacoffee.com/vine120b"><img src="https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=black" alt="Buy me a coffee" height="40"></a><br>
      <sub>buymeacoffee.com/vine120b</sub>
    </td>
  </tr>
</table>

<details>
<summary>Pix copia e cola</summary>

```
00020126390014BR.GOV.BCB.PIX0117vine120@gmail.com5204000053039865802BR5919Vinicius de Andrade6009SAO PAULO62140510FN8Jaz8wdZ6304FD4B
```

</details>

No app, o coração no rodapé da barra lateral abre a mesma página.
