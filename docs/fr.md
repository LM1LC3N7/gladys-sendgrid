# SendGrid pour Gladys

Intégration non officielle, sans lien avec Twilio SendGrid. Elle **envoie** des e-mails depuis vos scènes via
votre compte SendGrid avec l’API Mail Send v3 ; elle n’en lit jamais. Cette intégration n’a jamais été testée
avec un vrai compte SendGrid : elle a été écrite d’après la documentation officielle de SendGrid et testée
contre de faux serveurs locaux. Les retours sont les bienvenus.

## Ce qui part, et quand

Un e-mail ne part que par l’un de ces deux chemins :

1. **L’action de scène « Envoyer un e-mail avec SendGrid »** : un e-mail en texte brut, avec un objet
   facultatif (l’objet par défaut sinon), aux **destinataires de la configuration** : à tous quand le champ
   « Destinataire » est vide, ou à celui qu’il nomme. Une adresse absente de la liste est refusée et rien ne
   part : une scène ne peut écrire à personne d’autre. Chaque destinataire reçoit l’e-mail seul (personne ne
   voit les autres). Sa sortie `message_id` est l’identifiant SendGrid de l’e-mail (`X-Message-Id`).
2. **Le bouton Tester**, en **mode bac à sable** de SendGrid, au premier destinataire : SendGrid vérifie la
   clé et le message de test et ne distribue rien. Il n’est pas confirmé que SendGrid vérifie aussi
   l’expéditeur en bac à sable : le premier vrai e-mail le dira. Le bouton appelle SendGrid à chaque clic,
   hors plafond journalier (borné par les 2 requêtes à la fois et la pause). Si SendGrid ignorait le mode bac
   à sable, l’e-mail de test serait vraiment distribué (pas encore vérifié sur un vrai compte).

Rien n’est envoyé au démarrage, selon un horaire, à une reconnexion ni à l’enregistrement de la
configuration. Les messages de Gladys (action « Envoyer un message », messages système) ne sont pas relayés :
cette intégration ne sert que les scènes.

## Mise en place

1. Dans SendGrid, **Settings → API Keys → Create API Key**, choisissez **Restricted Access** et donnez le
   seul accès **Mail Send** (l’accès complet fonctionne aussi, mais n’est pas utile). Copiez la clé (elle
   commence par `SG.` ; SendGrid ne l’affiche qu’une fois).
2. **Settings → Sender Authentication** : vérifiez l’adresse de l’expéditeur (Single Sender Verification) ou
   authentifiez son domaine. Sans cela, SendGrid refuse chaque e-mail (« pas l’adresse de l’expéditeur »).
3. Dans Gladys, saisissez la clé, la région des données (UE seulement pour un compte ou sous-utilisateur créé
   dans la région UE de SendGrid), l’adresse de l’expéditeur, éventuellement son nom, les destinataires (1 à
   10 adresses séparées par des virgules), l’objet par défaut et le plafond journalier ; enregistrez, puis
   cliquez sur **Tester**.

La clé d’API est gardée par Gladys dans sa base, jamais réaffichée, et envoyée seulement à SendGrid.

## Ce qui protège votre compte et votre forfait

- **Destinataires et expéditeur fixés** : seul l’administrateur les choisit, dans la configuration.
- **Plafond journalier** (20 par défaut, 1 à 500) : au plus ce nombre d’e-mails sur 24 heures glissantes,
  **un par destinataire** (un e-mail à 3 destinataires compte 3). Au-delà, rien n’est envoyé (un e-mail qui
  ne tient pas pour tous ses destinataires est refusé en entier) et l’action échoue avec l’heure du prochain
  e-mail possible. Le compte est conservé dans `/data` aux redémarrages. Un e-mail est compté avant de
  partir. Il n’est rendu que si rien n’est parti : SendGrid a répondu 400, 401, 403, 413 ou 429, ou la
  connexion ne s’est jamais ouverte (connexion refusée, nom inconnu, réseau injoignable). Pas de réponse, une
  connexion coupée, un 5xx ou tout autre 4xx (408, 418, un 499 de relais d’entreprise…) le laissent compté : il
  a pu partir.
- **`/data` non sûr** : tant que `/data` n’est pas encore lu, est illisible, trop lent (plus d’une seconde) ou
  qu’une écriture échoue, le compte ne passerait pas un redémarrage. Seuls **2 e-mails par 24 heures
  glissantes** partent alors (comptés en mémoire, un par destinataire) ; le suivant est refusé
  (« /data n’est pas lu, est illisible ou ne peut pas être écrit… ») et le statut le dit. Un `/data` qui
  n’existe pas encore (premier démarrage) est normal : le plafond journalier s’applique. Dès que `/data`
  fonctionne, le plafond normal s’applique de nouveau.
- **Jamais envoyé deux fois** : SendGrid accepte un e-mail par un `202 Accepted` ; l’intégration ne renvoie
  jamais un e-mail, quoi qu’il arrive (pas de réponse, connexion coupée, erreur du serveur). Si SendGrid n’a
  pas confirmé, l’action échoue avec « il a pu être envoyé, il n’est donc pas renvoyé ».
- **Textes bornés** : objet sur une ligne (sauts de ligne retirés), 200 caractères au plus ; texte de
  10 000 caractères au plus ; texte brut seulement, suivi des clics et des ouvertures désactivé.
- **Au plus 2 e-mails à la fois**, 10 en attente ; au-delà, ou quand l’attente laisserait trop peu de temps,
  « trop d’e-mails à la fois » et rien n’est envoyé. Un e-mail en attente pendant que la clé, la région ou
  l’expéditeur change, ou dont le destinataire est retiré de la liste, n’est pas envoyé.
- **Ralentir** : après un 429 (trop de requêtes) ou une erreur du serveur SendGrid (5xx, même avec un corps
  illisible), rien n’est envoyé pendant 60 secondes, doublées à chaque nouvel échec jusqu’à 1 heure (un
  `Retry-After` ou `X-RateLimit-Reset` de SendGrid est suivi jusqu’à 6 heures), Tester compris. La pause est
  conservée dans `/data` ; un e-mail accepté alors qu’elle commençait ne la lève pas.
- **Clé refusée** : seulement un 401 portant le corps d’erreur propre à SendGrid. Plus rien n’est alors
  envoyé avec cette clé tant que la clé ou la région ne change pas ou que le bouton Tester ne réussit pas
  (Tester essaie aussi une clé refusée, hors pause). Seules deux empreintes de 8 bits d’un HMAC salé sont
  gardées dans `/data`, jamais la clé ; une nouvelle clé saisie pendant que l’intégration tourne est essayée même si ses empreintes coïncident (une clé saisie pendant qu’elle était arrêtée est bloquée par une telle coïncidence, 1 chance sur 65 536 : le bouton Tester la lève alors). Pas un refus de la clé : un 401 sans le corps de SendGrid (vide, page d’un proxy, réponse
  coupée), un 403 (expéditeur non vérifié, clé sans l’accès « Mail Send »), un e-mail refusé (400, 413). Un
  401 sans le corps de SendGrid et un 403 ne sont pas non plus réessayés à chaque e-mail : ils posent la même
  pause qu’un 429 (60 secondes doublées jusqu’à 1 heure, conservée dans `/data`, Tester compris) ; rien
  n’est retenu sur la clé. Enregistrer une autre clé, une autre région ou une autre adresse d’expéditeur lève
  aussitôt une telle pause (une pause de 429 ou de 5xx reste).

## Statut

| Statut                                                                    | Sens                                                                                                           |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Prêt                                                                      | Réglages saisis ; la clé est vérifiée au premier e-mail ou avec le bouton Tester.                              |
| SendGrid a accepté le dernier e-mail                                      | Avec le compte des dernières 24 heures et le plafond.                                                          |
| SendGrid a accepté la clé et le message de test                           | Le dernier test a réussi (rien distribué).                                                                     |
| Clé refusée / expéditeur non vérifié / pause / plafond journalier atteint | Rien n’est envoyé ; le texte dit jusqu’à quand ou quoi changer.                                                |
| Compteur journalier non enregistré                                        | `/data` non lu, en lecture seule ou lent : seuls 2 e-mails par 24 heures partent tant qu’il ne fonctionne pas. |

## Vie privée

Les journaux montrent les adresses masquées (`j***@e***.com`) ; la clé, les objets et les textes ne sont
jamais journalisés, mis dans le statut ni écrits dans `/data`, pas plus que les textes des réponses d’erreur
de SendGrid (ils peuvent citer une adresse). `/data/sendgrid.json` contient les heures des e-mails des
dernières 24 heures, la pause et les empreintes d’une clé refusée.

## Limites

- Texte brut seulement ; ni pièce jointe, ni modèle, ni HTML.
- Les e-mails ne sont pas reçus.
- Les quotas d’envoi de votre forfait SendGrid s’ajoutent au plafond journalier ; chaque e-mail compte dans
  votre forfait.

SendGrid et son logo sont des marques de Twilio Inc. Cette intégration est non officielle, sans lien avec Twilio Inc. ni approuvée par Twilio Inc.
