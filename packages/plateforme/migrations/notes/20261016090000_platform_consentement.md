`20261016090000_platform_consentement.sql` (consentement d'une personne, `oauth2_user`) : `accounts.granted_scopes`
(les droits accordés au dernier consentement ou renouvellement, en clair) ; la table `connector_consents`, les
demandes de consentement en cours (empreinte SHA-256 du `state`, jamais le `state` ; personne, organisation,
connecteur, écran de retour ; dix minutes, consommées une fois), sous RLS : chacun pose, lit et consomme les siennes,
tout membre purge les échues. Les jetons se rangent dans les colonnes de `20261008090000`.
