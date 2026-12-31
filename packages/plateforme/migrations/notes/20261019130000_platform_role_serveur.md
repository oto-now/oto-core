`20261019130000_platform_role_serveur.sql` (faits affirmés, lot 1) : exige le rôle `platform_server`, posé par
`oto-platform db prepare` (lève en le nommant s'il manque, s'il n'hérite pas d'`authenticated` ou si
`authenticator` en est membre). Réserve à ce rôle `link_hosted_account`, `mark_account`, `join_org`, `signup_org`,
`purge_transit_files`, `pseudonym_org` et `declare_connector` (révoquées à `public`, `anon`, `authenticated`) ;
crée `platform.mark_files_ready(org, files)`, seul passage d'un fichier à `ready`, et révoque `update(status)` sur
`files`. Sur `accounts` : plus d'`update` des colonnes de propriété et d'identité pour `authenticated` ; état,
raison, réglages, secret, jeton et portées écrits par `platform_server` seul ; l'`insert` réduit aux colonnes que
la personne choisit. Les échéances que pose le serveur (`files.expires_at` d'un fichier en transit,
`upload_tickets`, `connector_consents`) sont gardées à l'horloge de la base par `platform.expires_at_clock`
(42501 sur une autre valeur). Avant de l'appliquer : relancer `oto-platform db prepare`.
