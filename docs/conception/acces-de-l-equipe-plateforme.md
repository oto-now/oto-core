# Accès de l'équipe plateforme

- **Statut** : proposé
- **Dernière révision** : 2026-12-29

## Résumé

L'équipe plateforme entre chez un client par un accès motivé, de 7 jours au plus, qui prend fin seul et se renouvelle. Elle
n'en fait jamais une place permanente, et n'emploie aucun compte Google du client, quelle que soit la façon dont elle est
entrée. Elle n'y nomme que le premier administrateur. Un accès échu se rouvre par une commande de l'hôte.

## Contexte

Un accès (`platform_grants`) s'ouvrait à la création d'une organisation, sans motif ni fin, et valait administration. Son
titulaire pouvait se faire membre `admin`, donc rester après la révocation. Un compte Google est toujours personnel, mais
son propriétaire peut le partager à une équipe ou à toute l'organisation : l'équipe plateforme l'employait alors.

## Objectifs et non-objectifs

- Tenir une promesse simple au client : motif, durée courte, aucun accès à ses comptes Google.
- Garder l'usage réel : installer un espace avant que le client ait un administrateur, et dépanner sur demande.
- Hors de ce document : prévenir le client et lui montrer ce qui a été lu, l'écran du client, d'autres connecteurs que Google.

## Conception

### Un accès : motif et fin

- `platform_grants.expires_at`, 7 jours par défaut. L'accès en cours est non révoqué et non échu, **jugé à chaque appel**, dans
  la base (`is_org_admin`, `member_orgs`, `node_level_of`, `account_level_of`, `open_entry_gate`) et dans l'identité
  (`server/identity.ts`). Une tâche différée relit l'identité à son exécution : elle s'arrête avec l'accès.
- `open_platform_access(org, user, reason)` accorde ou renouvelle : motif exigé, ligne d'avant close, ligne neuve de 7 jours.
  L'appelant administre l'organisation comme membre de l'équipe plateforme. Aucune session n'écrit `expires_at`.
- `admin_org create` exige un motif et ouvre au créateur un accès de 7 jours. Le premier administrateur est facultatif.
- Un accès d'avant la migration garde une échéance nulle et reste ouvert jusqu'à `access date`, un geste à part : il prend alors
  fin 7 jours après, sauf renouvellement, et l'équipe plateforme en est prévenue le jour même.

### Un accès échu se rouvre par l'hôte

Quand plus aucun collègue n'a d'accès en cours, l'application ne peut plus en ouvrir. `oto-platform access open` le fait sur la
connexion d'administration, avec un motif et le nom de qui agit, inscrits au journal d'administration.

### Pas de place permanente chez un client

- Un membre de l'équipe plateforme ne se nomme pas, ni un collègue, membre ou administrateur d'un client : ni par
  `admin_org create` ou `add_admin`, ni par une invitation, ni par une promotion, ni par l'entrée sans invitation
  (`server/staff-seat.ts` ; en base, `claim_org_admin`, `invitations_staff`, `open_entry_gate`, et pour une écriture directe `members_insert_admin` et `members_staff_seat`).
- Un administrateur du client peut inviter quelqu'un de l'équipe plateforme : une place, sans les connecteurs fermés.
- Des gens du client, l'équipe plateforme n'invite et ne promeut que le **premier administrateur**, un à la fois. Dès qu'un
  administrateur du client est en place ou invité, elle n'invite et ne promeut plus personne, et le refus dit de le demander
  à lui (`staff_invite_refused`, dans le service et en base). Un administrateur issu de l'équipe, présent ou passé, ne compte
  pas. Une invitation faite par erreur se révoque, puis se refait.
- L'équipe plateforme ne retire ni ne rétrograde le dernier administrateur du client, ses collègues non comptés
  (`staff_last_admin_refused`, dans le service et en base) : elle en nommerait sinon un autre à sa place.
- Exception : les organisations de l'équipe elle-même, dans `platform_orgs`, table que l'outillage de l'hôte écrit seul
  (`access own-org`). Une colonne d'`orgs` ne convient pas : un administrateur écrit la ligne de son organisation.

### La mention dans la liste des membres

Un membre de l'équipe plateforme placé chez un client porte « Équipe Oto » à côté de son nom, dans la liste des membres, pour
tout membre du client. `staff_among_members(org)` le lit : `platform_staff` ne se lit que de l'équipe, et la fonction n'en rend
que les membres de cette organisation, à qui en est. Aucun droit n'en dépend. Rien dans une organisation de l'équipe elle-même,
ni pour qui a quitté l'équipe. Un accès sans place ne met personne dans cette liste.

### L'écran de l'administrateur

Dans « Équipes & accès », sous la liste des membres, une section montre à qui administre l'organisation tous les accès de l'équipe
Oto, en cours et terminés : la personne, qui l'a accordé, le motif, le début et la fin. Il met fin à un accès en cours. Le droit existait
(`listPlatformAccess`, `revokePlatformAccess`) ; l'écran le sert. Le motif se lit donc par le client. Au-dessous, les membres de
l'équipe et ceux qu'elle a invités : pour qu'une personne n'entre plus, la retirer des membres, ce qui ferme aussi son accès. Un membre qui
n'administre pas ne voit pas la section. Pas d'onglet à part (décidé par JB le 29/12/2026).

### Une révocation du client tient

- **Ce qui bloque**, fait par quelqu'un qui n'est ni n'a été de l'équipe plateforme : fermer un accès en cours ; retirer une
  personne de l'équipe, présente ou passée, ou lui ôter le rôle `admin`, accès en cours ou non. Le blocage
  (`platform_access_blocks`) vaut pour toute l'équipe et toute l'organisation : viser la personne révoquée laisserait un
  collègue rouvrir pour elle. Une échéance, un renouvellement, une fermeture par l'équipe ou sans auteur ne bloquent rien.
- **Retirer une personne, ou lui retirer le rôle `admin`, ferme ses accès en cours**, dans la même transaction
  (`members_close_accesses`) : un accès rend les droits d'administrateur. La
  confirmation du retrait dit qu'il bloque ; ôter le rôle `admin` à une personne de l'équipe se confirme aussi, et le dit.
  Tout autre changement de rôle part sans question.
- **Pendant le blocage**, aucun accès ne s'ouvre ni ne se renouvelle, par aucune voie : la règle est jugée à l'ajout de la
  ligne (`platform_grants_block`), sous le verrou que prend aussi la révocation. L'équipe n'invite pas non plus de premier
  administrateur. Les autres accès en cours vont jusqu'à leur fin, et l'écran dit combien il en reste.
- **Qui lève** : un administrateur du client, dans l'écran (`allow_platform_access`) ; jamais quelqu'un de l'équipe, présent
  ou passé. Un client sans administrateur le demande par écrit : `oto-platform access allow --request`, avec l'accord du
  responsable de l'hôte, inscrit au journal d'administration et refusé dès qu'un administrateur du client est en place.
  `access own-org` ne lève un blocage qu'avec `--lift-block`, et le journal le garde. Aucun passage en force pour une urgence.
- Une place gardée fait toujours entrer son titulaire, et la connexion d'administration contourne tout : ne jamais écrire que
  l'équipe « ne peut plus entrer ». Une sauvegarde restaurée oublie un blocage posé depuis : `erasures replay` le repose, et ne
  rejoue jamais une levée ([base et portabilité](base-et-portabilite.md) § Effacements gardés hors de la base). Un transfert d'organisation entre deux hôtes n'emporte pas le blocage ; l'archive de
  l'organisation le dit.

### Les connecteurs fermés

- `staff_closed_connectors` liste les connecteurs dont un membre de l'équipe plateforme n'emploie, ne voit ni ne gère aucun
  compte chez un client, sauf le sien : `gemini`, `gmail`, `google_calendar`, `google_docs`, `google_drive`, `google_drive_files`,
  `google_search_console`, `google_sheets`, `google_slides`. Un essai les compare à la bibliothèque : un connecteur Google de plus le fait échouer.
- Un connecteur privé du client qui vise Google est fermé de même, sans y être inscrit : `closed_connectors_for` lit les
  adresses de toutes ses versions et l'origine gardée avec le secret de ses comptes. Les autres connecteurs privés restent
  ouverts à l'équipe plateforme, qui les installe et les dépanne.
- Aucune exception, invitation d'un administrateur du client comprise.
- Le niveau sur le compte vaut 0, dans le service (`accountLevelOf`) comme en base (`account_level_of`, que lisent
  `account_secret` et `account_token`) : assistant, écran, administration et tâche différée passent tous par lui.
- Le compte personnel d'un membre parti suit la même règle : l'équipe plateforme ne le voit pas, ne le supprime pas, ne lit
  ni ne retire ses partages (`departedAccountCleanup`, en base `may_clean_departed_account`). La liste lui dit qu'il existe
  des comptes non montrés (`withheld`), sans connecteur, personne ni nombre ; l'administrateur du client les voit et les gère.
- **Quitter l'équipe ne rouvre rien** : `former_platform_staff` garde qui en est parti, par un déclencheur, et la fermeture le
  suit. `oto-platform access leave` retire la personne, clôt ses accès et liste les places qu'elle garde chez
  des clients et dans les organisations de l'équipe. La migration retrouve les anciens qui ont tenu ou accordé un accès ;
  un ancien sans trace d'accès n'est pas retrouvé, et s'ajoute à la main.

### Le journal d'administration

`admin_journal` garde les arguments et les motifs : il ne se lit que de l'équipe plateforme, en base aussi.

## Décisions et alternatives écartées

- **Fermer les accès d'avant dans la migration** : écarté ; un dépannage en cours s'arrêterait sans que personne l'ait décidé.
- **Refuser dans chaque outil Google** : écarté ; un outil de plus l'oublierait. Le niveau du compte est le seul passage commun.
- **Fermer tous les connecteurs privés du client** : écarté ; l'équipe plateforme ne pourrait plus en dépanner aucun.
- **Refuser Google à l'enregistrement d'un connecteur privé** : écarté ; le client perdrait un usage légitime, et les
  définitions déjà en place y échapperaient.
- **Prolonger la même ligne** : écarté ; chaque période garde son motif, son auteur et ses dates.
- **Reconnaître nos organisations par leur nom** : écarté ; un nom change et se copie.

## Sécurité et confidentialité

- La base est la seconde barrière de chaque règle, l'insertion directe sous une session comprise, sauf le motif : la policy
  d'insertion de `platform_grants` admet encore une ligne sans motif, que le paquet précédent écrit.
- Un membre de l'équipe plateforme peut encore, sous un accès, donner pour premier administrateur une adresse à lui qui n'est
  pas celle de `platform_staff`, rétrograder ou retirer un administrateur du client qui n'est pas le dernier, ouvrir l'entrée sans invitation, et modifier une page ou une procédure que l'assistant du client suivra. La trace existe ; la règle ne l'empêche pas.
- La fermeture porte sur le compte, pas sur les copies : un résultat Google déjà écrit dans une page, un tableau, un fichier
  ou le journal se lit avec les droits de cet endroit.
- Un connecteur privé qui joindrait Google par un relais, sous une autre adresse que celles de `reaches_google` (`google.com`,
  `googleapis.com`, `googleusercontent.com`, `gmail.com`, `youtube.com`), n'est pas reconnu.

## Écart avec le code

Aucun.

## Questions ouvertes

- L'insertion directe sans motif se ferme à la version suivante, quand plus aucun hôte ne sert le paquet précédent.
- Les autres connecteurs à fermer, et l'écran où le client voit ce qui a été lu.

## Historique

- 2026-12-24 : première version.
- 2026-12-25 : motif et 7 jours, accès d'avant arrêtés 7 jours après leur datation sauf renouvellement, aucune place chez un
  client pour l'équipe plateforme de son propre chef, aucun compte Google sans exception, seul le premier administrateur
  nommé par elle — décidé par Alexis.
- 2026-12-29 : la fermeture vaut pour le compte personnel d'un membre parti (migration `20261229170900`).
- 2026-12-30 : `gemini` et `google_drive_files`, arrivés avec la bibliothèque (migration `20261230233100`).
