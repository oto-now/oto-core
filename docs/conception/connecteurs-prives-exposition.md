# Connecteurs privés : exposition et garde de sortie

- **Statut** : validé avec JB le 27/11/2026 (tiré de [connecteurs privés](connecteurs-prives.md) le 30/11/2026)
- **Dernière révision** : 2026-12-17 (l'espace déclaré vaut la clé là où une session nomme le connecteur)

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
(`declared`, sans application OAuth, champ de l'hôte ni branchement hébergé), son transport gardé. Une version servie qui
ne se déclare plus (un paquet monté depuis son enregistrement la refuse) est écartée, avec une ligne au log une fois par
version, comme une fonction dont le nom est déjà servi : le reste du catalogue de l'organisation reste servi. Ses
fonctions sont servies sous l'espace de l'organisation (`custom_erp.search_produits`, `custom_erp_act.create_commande`)
et nomment la clé interne pour connecteur : `find`, `read` et `call` les rendent comme celles d'un connecteur décrit
(lecture, action, sensible avec son récapitulatif), ouvertes dès qu'elles sont servies, sauf blocage par un
administrateur. `call` et `read` d'un nom hors du préfixe `custom_` ne lisent pas les connecteurs privés. Les comptes
sont ceux de tout connecteur (`byo_user`, `byo_org`), ouverts sous la clé : création, saisie de la clé, sonde, lien de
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
transport qu'un appelant passe : la fonction et ses pages suivantes, le jeton d'un échange (`token_url`), l'identité, la
sonde. L'adresse se juge à la connexion, sur la résolution qui sert à se connecter, et une redirection n'est jamais
suivie : un nom qui résolvait public à l'écriture et résout interne à l'appel est refusé à l'appel, rien n'est envoyé.
Chaque requête ouvre sa propre connexion (`agent: false`), vers l'adresse que la résolution gardée a rendue : jamais une
connexion du pool global, qu'une requête non gardée vers le même hôte aurait pu laisser ouverte, sa clé ignorant la
résolution.

## Origine d'un secret

Le secret d'un compte d'un connecteur privé est lié aux origines vers lesquelles il part
(`secretOrigin` : les origines des adresses que la validation contrôle, `addressesOf`, hors du logo, lu sans secret, et
de l'adresse d'autorisation, ouverte par le navigateur ; soit `base_url`, `token_url` et l'adresse d'identité, triées),
gardées à la saisie sur
le compte (`platform.accounts.secret_origin`, migration `20261129180000`). Si la version servie part ailleurs, l'appel
est refusé avant tout envoi (« l'adresse a changé, reposez la clé », raison `reconnect`) jusqu'à une nouvelle saisie,
qui ne reprend pas les champs gardés pour l'ancienne origine. Le premier temps de `save_private_connector` dit combien de
comptes un changement d'origine touche.

## Historique

- 2026-12-17 : l'espace déclaré vaut la clé là où une session nomme le connecteur, dans son organisation seule ; le refus
  du compte d'un contrat nomme la clé — demandé par Alexis (source : sa demande du 17/12/2026).
- 2026-12-01 : une connexion propre à chaque requête gardée, hors du pool global (source : relecture de sécurité des
  connecteurs privés, 30/11/2026).
- 2026-11-30 : tiré de `connecteurs-prives.md` sans changer le fond — décidé par JB (source : relecture de l'exposition
  des connecteurs privés, 30/11/2026).
