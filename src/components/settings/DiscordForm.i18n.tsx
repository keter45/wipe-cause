import { defineMessages } from '../../i18n';

export const discordFormMsg = defineMessages(
  {
    testContent: 'Wipe Cause conectado: os resumos dos pulls vão chegar neste canal.',
    testSent: 'Mensagem de teste enviada. Confira o canal.',
    saved: 'Salvo.',
    off: 'Discord desligado.',
    step1: 'No Discord, abra as configurações do canal → Integrações → Webhooks.',
    step2: () => (
      <>
        <em>Novo webhook</em> → <em>Copiar URL do webhook</em> e cole abaixo.
      </>
    ),
    url: 'URL do webhook',
    autoSend: 'Com o ao vivo ligado, enviar sozinho',
    autoSendHint: 'Vale na hora, sem Salvar.',
    saveWebhook: 'Salvar webhook',
    onWipe: 'Cada wipe, com o motivo',
    onKill: 'Cada kill, com o resumo do boss',
    onNight: 'O resumo da noite, no fim da raid',
    clip: 'Clipe animado dos erros, junto com o wipe',
    everyMessage: 'Em toda mensagem',
    guildLink: 'Link da guilda antes do cartão',
    guildLinkHint: 'Abre o pull, o boss ou a noite no site, para quem não tem o app. Precisa de uma noite publicada; só membros da guilda conseguem ver.',
    paused: 'O envio automático está pausado pelo botão Discord no topo do app.',
    sendTest: 'Enviar teste',
    footer: () => (
      <>
        Tudo vai como imagem, o mesmo cartão do <em>Compartilhar</em>. O fim da raid é quando você desliga o ao vivo ou depois de 30 min sem pull novo.
      </>
    ),
  },
  {
    testContent: 'Wipe Cause connected: pull summaries will arrive in this channel.',
    testSent: 'Test message sent. Check the channel.',
    saved: 'Saved.',
    off: 'Discord turned off.',
    step1: 'On Discord, open the channel settings → Integrations → Webhooks.',
    step2: () => (
      <>
        <em>New Webhook</em> → <em>Copy Webhook URL</em> and paste it below.
      </>
    ),
    url: 'Webhook URL',
    autoSend: 'With live mode on, send automatically',
    autoSendHint: 'Applies right away, no Save needed.',
    saveWebhook: 'Save webhook',
    onWipe: 'Every wipe, with the reason',
    onKill: 'Every kill, with the boss summary',
    onNight: 'The night summary, at the end of the raid',
    clip: 'Animated clip of the mistakes, with the wipe',
    everyMessage: 'In every message',
    guildLink: 'Guild link before the card',
    guildLinkHint: "Opens the pull, boss or night on the site, for anyone without the app. Needs a published night; only guild members can see it.",
    paused: 'Automatic posting is paused by the Discord button at the top of the app.',
    sendTest: 'Send test',
    footer: () => (
      <>
        Everything goes as an image, the same card as <em>Share</em>. The raid ends when you turn live off or after 30 min with no new pull.
      </>
    ),
  },
);
