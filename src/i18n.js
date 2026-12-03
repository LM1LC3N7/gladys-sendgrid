// -----------------------------------------------------------------------------
// Every text shown to the user, in English and French. `{name}` placeholders
// are filled by `t`. No text carries a key, an address, a subject or a body.
// -----------------------------------------------------------------------------

export const ALL_TEXTS = {
  // Status (Configuration screen).
  not_configured: {
    en: 'Enter the API key of your SendGrid account, a verified sender address and the recipients.',
    fr: 'Saisissez la clé d’API de votre compte SendGrid, une adresse d’expéditeur vérifiée et les destinataires.',
  },
  api_key_missing: {
    en: 'The API key is missing.',
    fr: 'La clé d’API manque.',
  },
  api_key_invalid: {
    en: 'The API key is not valid (a SendGrid key starts with “SG.” and holds letters, digits, “-”, “_” and two dots).',
    fr: 'La clé d’API n’est pas valide (une clé SendGrid commence par « SG. » et contient lettres, chiffres, « - », « _ » et deux points).',
  },
  region_invalid: {
    en: 'The region is not one of the list (Global or EU).',
    fr: 'La région n’est pas une de la liste (Mondiale ou UE).',
  },
  sender_missing: {
    en: 'The sender address is missing.',
    fr: 'L’adresse de l’expéditeur manque.',
  },
  sender_invalid: {
    en: 'The sender address is not a valid e-mail address.',
    fr: 'L’adresse de l’expéditeur n’est pas une adresse e-mail valide.',
  },
  recipients_missing: {
    en: 'Enter at least one recipient address: the scenes only write to the recipients of the configuration.',
    fr: 'Saisissez au moins une adresse de destinataire : les scènes n’écrivent qu’aux destinataires de la configuration.',
  },
  recipients_invalid: {
    en: 'One of the recipients is not a valid e-mail address (separate them with commas).',
    fr: 'Un des destinataires n’est pas une adresse e-mail valide (séparez-les par des virgules).',
  },
  recipients_too_many: {
    en: 'At most 10 recipients.',
    fr: 'Au plus 10 destinataires.',
  },
  limit_invalid: {
    en: 'The daily limit must be a whole number between 1 and 500 e-mails.',
    fr: 'Le plafond journalier doit être un nombre entier de 1 à 500 e-mails.',
  },
  config_unread: {
    en: 'The configuration could not be read from Gladys yet; trying again.',
    fr: 'La configuration n’a pas encore pu être lue depuis Gladys ; nouvel essai en cours.',
  },
  config_changed: {
    en: 'The API key, the region or the sender changed while this e-mail was waiting: nothing was sent.',
    fr: 'La clé d’API, la région ou l’expéditeur a changé pendant que cet e-mail attendait : rien n’a été envoyé.',
  },
  ready: {
    en: 'Ready ({count} recipients). The key is checked by SendGrid at the first e-mail or with the Test button.',
    fr: 'Prêt ({count} destinataires). La clé est vérifiée par SendGrid au premier e-mail ou avec le bouton Tester.',
  },
  not_persisted: {
    en: 'Ready, but the daily counter is not saved (/data unread, read-only or slow): until it is, 2 e-mails per 24 hours at most leave.',
    fr: 'Prêt, mais le compteur journalier n’est pas enregistré (/data non lu, en lecture seule ou lent) : tant qu’il ne l’est pas, 2 e-mails par 24 heures au plus partent.',
  },
  data_unsafe: {
    en: '/data is unread, unreadable or cannot be written, so the daily counter would not survive a restart: only 2 e-mails per 24 hours leave until it works, and nothing was sent.',
    fr: '/data n’est pas lu, est illisible ou ne peut pas être écrit, le compteur journalier ne survivrait donc pas à un redémarrage : seuls 2 e-mails par 24 heures partent tant qu’il ne fonctionne pas, et rien n’a été envoyé.',
  },
  working: {
    en: 'SendGrid accepted the last e-mail ({count} sent in the last 24 hours, limit {limit}).',
    fr: 'SendGrid a accepté le dernier e-mail ({count} envoyés dans les dernières 24 heures, plafond {limit}).',
  },
  tested: {
    en: 'SendGrid accepted the key and the test message (sandbox test, nothing delivered; the sender may only be checked at the first real e-mail).',
    fr: 'SendGrid a accepté la clé et le message de test (test en bac à sable, rien n’a été distribué ; l’expéditeur n’est peut-être vérifié qu’au premier vrai e-mail).',
  },
  unauthorized: {
    en: 'SendGrid (or a proxy) answered HTTP 401 without a SendGrid error: check the key. Not kept as a refusal of the key, but nothing is sent before {time} (UTC).',
    fr: 'SendGrid (ou un proxy) a répondu HTTP 401 sans erreur SendGrid : vérifiez la clé. Pas retenu comme refus de la clé, mais rien n’est envoyé avant {time} (UTC).',
  },
  refused: {
    en: 'SendGrid refused this API key (wrong, deleted or revoked key, or another region). Nothing is sent with it until the key or the region changes or the Test button succeeds.',
    fr: 'SendGrid a refusé cette clé d’API (clé erronée, supprimée ou révoquée, ou autre région). Plus rien n’est envoyé avec elle tant que la clé ou la région ne change pas ou que le bouton Tester ne réussit pas.',
  },
  sender: {
    en: 'SendGrid accepted the key but not the sender address: verify it (Single Sender Verification or Domain Authentication) in SendGrid. Nothing is sent before {time} (UTC).',
    fr: 'SendGrid a accepté la clé mais pas l’adresse de l’expéditeur : vérifiez-la (Single Sender Verification ou Domain Authentication) dans SendGrid. Rien n’est envoyé avant {time} (UTC).',
  },
  denied: {
    en: 'SendGrid denied the sending (HTTP 403): the key may lack the “Mail Send” access, or the account is limited. Nothing is sent before {time} (UTC).',
    fr: 'SendGrid a refusé l’envoi (HTTP 403) : la clé n’a peut-être pas l’accès « Mail Send », ou le compte est limité. Rien n’est envoyé avant {time} (UTC).',
  },
  invalid: {
    en: 'SendGrid refused the e-mail ({detail}): nothing was sent.',
    fr: 'SendGrid a refusé l’e-mail ({detail}) : rien n’a été envoyé.',
  },
  paused: {
    en: 'SendGrid asked to slow down or failed: nothing is sent before {time} (UTC).',
    fr: 'SendGrid a demandé de ralentir ou a échoué : rien n’est envoyé avant {time} (UTC).',
  },
  timeout: {
    en: 'SendGrid did not answer in time: the e-mail may have been sent, so it is not sent again.',
    fr: 'SendGrid n’a pas répondu à temps : l’e-mail a pu être envoyé, il n’est donc pas renvoyé.',
  },
  network: {
    en: 'SendGrid could not be reached, or the connection was cut (network): the e-mail may have been sent, so it is not sent again.',
    fr: 'SendGrid est injoignable, ou la connexion a été coupée (réseau) : l’e-mail a pu être envoyé, il n’est donc pas renvoyé.',
  },
  network_not_sent: {
    en: 'SendGrid could not be reached (network): nothing was sent.',
    fr: 'SendGrid est injoignable (réseau) : rien n’a été envoyé.',
  },
  unexpected: {
    en: 'SendGrid sent an unexpected answer (HTTP {status}): the e-mail is not sent again.',
    fr: 'SendGrid a envoyé une réponse inattendue (HTTP {status}) : l’e-mail n’est pas renvoyé.',
  },
  limit_reached: {
    en: 'The daily limit of {limit} e-mails is reached (one per recipient, last 24 hours): nothing more is sent before {time} (UTC) or a higher limit.',
    fr: 'Le plafond journalier de {limit} e-mails est atteint (un par destinataire, dernières 24 heures) : plus rien n’est envoyé avant {time} (UTC) ou un plafond plus haut.',
  },
  limit_too_low: {
    en: 'This e-mail goes to {count} recipients, more than the daily limit of {limit}: nothing was sent.',
    fr: 'Cet e-mail va à {count} destinataires, plus que le plafond journalier de {limit} : rien n’a été envoyé.',
  },
  busy: {
    en: 'Too many e-mails at once: this one was not sent.',
    fr: 'Trop d’e-mails à la fois : celui-ci n’a pas été envoyé.',
  },
  recipient_not_listed: {
    en: 'The recipient is not one of the recipients of the SendGrid configuration: nothing was sent.',
    fr: 'Le destinataire n’est pas un des destinataires de la configuration SendGrid : rien n’a été envoyé.',
  },
  empty_text: {
    en: 'Nothing to send: the text is empty.',
    fr: 'Rien à envoyer : le texte est vide.',
  },
  stopped: {
    en: 'The integration is stopping: nothing was sent.',
    fr: 'L’intégration s’arrête : rien n’a été envoyé.',
  },
  // The Test button.
  test_ok: {
    en: 'SendGrid accepted the key and a test e-mail from {sender} in sandbox mode, in {ms} ms. Nothing was delivered. Whether SendGrid checks the sender in sandbox mode is not confirmed: the first real e-mail tells (try a scene with the “Send an e-mail with SendGrid” action).',
    fr: 'SendGrid a accepté la clé et un e-mail de test de {sender} en mode bac à sable, en {ms} ms. Rien n’a été distribué. Il n’est pas confirmé que SendGrid vérifie l’expéditeur en bac à sable : le premier vrai e-mail le dira (essayez une scène avec l’action « Envoyer un e-mail avec SendGrid »).',
  },
  test_subject: {
    en: 'Gladys: SendGrid test',
    fr: 'Gladys : test de SendGrid',
  },
  test_text: {
    en: 'Sandbox test of the SendGrid integration of Gladys (never delivered).',
    fr: 'Test en bac à sable de l’intégration SendGrid de Gladys (jamais distribué).',
  },
};

/** The text of `key` in `lang` ('fr' or English), placeholders filled. */
export function t(key, lang = 'en', vars = {}) {
  const entry = ALL_TEXTS[key] ?? ALL_TEXTS.unexpected;
  const text = lang === 'fr' ? entry.fr : entry.en;
  return text.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
}

/** Both languages, for setConnectionStatus and the action results. */
export function both(key, vars = {}) {
  return { en: t(key, 'en', vars), fr: t(key, 'fr', vars) };
}

/** One error message for a scene: English, then French. */
export function bilingual(key, vars = {}) {
  return `${t(key, 'en', vars)} / ${t(key, 'fr', vars)}`;
}
