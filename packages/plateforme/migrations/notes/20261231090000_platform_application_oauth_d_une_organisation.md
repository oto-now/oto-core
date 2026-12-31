`20261231090000_platform_application_oauth_d_une_organisation.sql` (application OAuth d'une organisation) : trois
tables, `org_oauth_applications` (l'application qu'une organisation a créée chez un tiers, son secret chiffré, lu sous
`platform_server` seul), `connector_openings` (l'ouverture d'un connecteur à une organisation, écrite par l'équipe
plateforme seule, ce que la policy exige) et `pending_revocations` (une autorisation chez le tiers à révoquer plus tard) ;
deux colonnes nullables, `accounts.application_id` et `connector_consents.application_id`, dont la contrainte
`connector_consents_private_check` est élargie. `account_disconnection` rend une colonne de plus et compte les
autorisations à révoquer ; `forget_provider_grant` et `forget_user` les effacent ; sept fonctions neuves, dont six
réservées à `platform_server`, chacune jugeant l'appelant. S'applique après `20261230233100_v6_0_0.sql`, dont elle emploie
`may_open_provider`. Additive, aucune ligne réécrite : sans ligne neuve, rien ne change. **Elle s'applique avant que le
nouveau code serve** : sans elle, aucun compte de connecteur ne se lit. Un paquet plus ancien marche avec, sauf
`org export`, qui refuse une table qu'il ne connaît pas, et tant qu'aucune organisation n'a d'application : il
renouvellerait ses comptes par celle de l'hôte. 5 s d'attente d'un verrou au plus. Rollback dans le fichier.
