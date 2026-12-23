# Connecteurs privés : exposition et garde de sortie

- **Statut** : validé avec JB le 27/11/2026 (tiré de [connecteurs privés](connecteurs-prives.md) le 30/11/2026)
- **Dernière révision** : 2026-12-22 (la liaison d'un consentement, rôle par rôle, et de l'application OAuth)

## Résumé

Comment une organisation voit ses connecteurs privés servis aux assistants (`find`, `read`, `call`, comptes, écran
Connecteurs), comment toute requête qu'ils font part par le transport gardé, et comment le secret d'un compte reste lié
aux origines vers lesquelles il part. Le stockage, la validation, la purge et le transfert restent dans
[connecteurs privés](connecteurs-prives.md).

## Exposition

Côté `server/private-connectors/served.ts`. Une organisation voit ses connecteurs privés servis dans une
**vue** (`ConnectorScope` : `declared`, `catalog`, `secretOrigin`), construite par requête : ceux de l'instance, puis les
siens sous leur clé. Aucune organisation ne modifie le registre du processus ; seule la déclaration d'une version servie
se garde en mémoire, par organisation et sous (id, version), relue quand la version monte, dans la même transaction que
la liste, et oubliée quand le connecteur est retiré. La version servie se déclare comme un connecteur de l'hôte
(`declared`, sans champ de l'hôte ni branchement hébergé ; l'application OAuth d'un `oauth2_user` est celle de
l'organisation, lue à chaque usage et jamais gardée avec la version), son transport gardé. Une version servie qui
ne se déclare plus (un paquet monté depuis son enregistrement la refuse) est écartée, avec une ligne au log une fois par
version, comme une fonction dont le nom est déjà servi : le reste du catalogue de l'organisation reste servi. Ses
fonctions sont servies sous l'espace de l'organisation (`custom_erp.search_produits`, `custom_erp_act.create_commande`)
et nomment la clé interne pour connecteur : `find`, `read` et `call` les rendent comme celles d'un connecteur décrit
(lecture, action, sensible avec son récapitulatif), ouvertes dès qu'elles sont servies, sauf blocage par un
administrateur. `call` et `read` d'un nom hors du préfixe `custom_` ne lisent pas les connecteurs privés. Les comptes
sont ceux de tout connecteur (`byo_user`, `byo_org` ; `byo_user` seul pour un `oauth2_user`), ouverts sous la clé : création, saisie de la clé, sonde, lien de
connexion et écran Connecteurs passent par la vue de l'organisation (`connectorScopeFor`, qui ne lit rien hors d'une clé
`custom_<8 hex>`). Là où une session nomme le connecteur (`connector.connect`, section `functions`, opérations sur les
comptes d'`admin_connector`), son espace déclaré vaut sa clé, résolu parmi les connecteurs privés de son organisation
(`namedConnector`, [connecteurs privés](connecteurs-prives.md) § Espace servi et clé) ; le refus du compte, au contrat
d'une fonction comme à son appel, et le lien de connexion nomment la clé. La ligne de `platform.connectors`, lisible de toute organisation, porte la clé pour libellé, jamais
celui de la définition. Le logo d'un connecteur privé n'est jamais lu. Une autre organisation ne voit ni ses fonctions,
ni son formulaire, ni son connecteur, et peut servir le même espace. Chaque lecture filtre par l'organisation de la session
dans le service, pas par la RLS seule : le personnel de la plateforme, qui atteint plusieurs organisations, ne voit dans
chacune que ses connecteurs.

## Garde de sortie

Toute requête d'un connecteur privé part par le transport gardé (`guardedFetch`), quel que soit le
transport qu'un appelant passe : la fonction et ses pages suivantes, le jeton d'un échange ou d'un consentement
(`token_url` : code et renouvellement), l'identité, la sonde. L'adresse se juge à la connexion, sur la résolution qui sert à se connecter, et une redirection n'est jamais
suivie : un nom qui résolvait public à l'écriture et résout interne à l'appel est refusé à l'appel, rien n'est envoyé.
Chaque requête ouvre sa propre connexion (`agent: false`), vers l'adresse que la résolution gardée a rendue : jamais une
connexion du pool global, qu'une requête non gardée vers le même hôte aurait pu laisser ouverte, sa clé ignorant la
résolution.

## Origine d'un secret

Le secret d'un compte d'un connecteur privé est lié aux origines de la version servie, tirées des adresses que la
validation contrôle (`addressesOf`), hors du logo, lu sans secret. Cette **liaison** (`secretOrigin`, `binding.ts`) est
gardée à la saisie sur le compte (`platform.accounts.secret_origin`, migration `20261129180000`) :

- **une clé** : les origines où elle part, `base_url` et `token_url`, triées ;
- **un consentement** (`oauth2_user`) : le mode, puis l'origine de chaque rôle, dans un ordre fixe, un hôte répété s'il en
  tient deux : `oauth2_user token=<origine> authorize=<origine> api=<origine>`, puis `identity=<origine>` s'il y a une
  adresse d'identité. Chaque rôle reçoit autre chose : l'hôte du jeton, le secret de l'application ; ceux de l'API et de
  l'identité, le jeton d'accès. Deux hôtes échangés changent donc la liaison. La page d'autorisation en est, bien
  qu'aucun secret n'y parte : remplacée, elle ferait consentir ailleurs sous la confiance donnée à l'ancienne.

L'application OAuth et la demande de consentement en cours portent la même liaison. Ce qui la contrôle, avant tout envoi :

| envoi | ce qui part | exigé |
| --- | --- | --- |
| appel sous une clé | la clé | liaison du compte = celle de la version servie |
| départ d'un consentement | l'identifiant de l'application, par le navigateur | application posée pour la version servie |
| échange du code | le code, le secret de l'application | demande, puis application, posées pour la version servie ; même identifiant qu'au départ |
| renouvellement | le jeton de rafraîchissement, le secret de l'application | compte et application posés pour la version servie, relus sous le verrou du compte |
| appel sous un consentement | le jeton d'accès | compte et application posés pour la version servie, le compte relu à chaque lecture du jeton |

La version qui envoie est celle de la fonction préparée : elle porte sa propre liaison, qui doit être celle servie à
l'ouverture du compte (`liveCredential`) ; une version enregistrée entre les deux fait refuser l'appel (`conflict`,
`definition_changed`), sous une clé aussi.

Une version qui part ailleurs périme le compte jusqu'à une nouvelle saisie ou une reconnexion (raison `reconnect`), qui ne
reprend rien de ce qui était gardé pour l'ancienne origine, et périme l'application jusqu'à sa nouvelle saisie
(`application_stale`) ; le changement de mode est dit dans [connecteurs privés](connecteurs-prives.md) § Passage d'une clé
à un consentement. Le premier temps de `save_private_connector` et de `private_api.save` dit combien de comptes le
changement touche.

## Historique

- 2026-12-22 : la liaison d'un consentement porte le mode et l'origine de chaque rôle, page d'autorisation comprise ;
  l'application OAuth et la demande en cours la portent aussi ; la version qui envoie doit être celle servie — décidé par
  Alexis (source : sa décision du 22/12/2026).
- 2026-12-17 : l'espace déclaré vaut la clé là où une session nomme le connecteur, dans son organisation seule ; le refus
  du compte d'un contrat nomme la clé — demandé par Alexis (source : sa demande du 17/12/2026).
- 2026-12-01 : une connexion propre à chaque requête gardée, hors du pool global (source : relecture de sécurité des
  connecteurs privés, 30/11/2026).
- 2026-11-30 : tiré de `connecteurs-prives.md` sans changer le fond — décidé par JB (source : relecture de l'exposition
  des connecteurs privés, 30/11/2026).
