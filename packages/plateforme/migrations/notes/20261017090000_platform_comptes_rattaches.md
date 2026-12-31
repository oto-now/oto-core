`20261017090000_platform_comptes_rattaches.sql` (compte rattaché, `accountIdentity`) : `accounts.linked_id`,
l'identifiant du compte chez le tiers, et `linked_at`, sans aucun droit de colonne à `authenticated` (l'insertion d'un
compte passe donc aux droits de colonnes) ; la table `hosted_link_requests`, les demandes de branchement en cours
(personne, organisation, connecteur, `create` ou `reconnect`, écran de retour ; une heure, consommées par la liaison),
sous la même RLS que `connector_consents` ; les fonctions `security definer` `account_linked_id` (lecture à l'appel),
`my_hosted_accounts`, `hosted_linked_elsewhere` et `link_hosted_account`, seul écrivain de `linked_id`, qui refait
sous verrou les gardes du branchement.
