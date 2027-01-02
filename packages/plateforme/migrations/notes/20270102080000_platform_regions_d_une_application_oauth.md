`20270102080000_platform_regions_d_une_application_oauth.sql` (application OAuth d'une organisation, § Un tiers à régions) : la
contrainte de `org_oauth_applications.address` admet aussi les régions `com` et `eu`, liste exacte ; `accounts.provider_org_id` garde l'organisation
du tiers sous laquelle un compte a été rangé (au rôle du serveur seul, jamais exportée) ; la fonction
`forget_provider_organization` efface l'organisation du tiers retenue et passe les comptes de l'application à reconnecter. Ni
policy, ni index ; seuls les comptes déjà connectés par une application qui tient une organisation du tiers sont réécrits. **Elle s'applique avant que le nouveau code serve** ; le paquet précédent marche avec tant
qu'aucune application à région n'est saisie, sauf `org export`, qui refuse une colonne inconnue, et `grants check`, qui y voit des
droits en trop. Un compte connecté par le paquet précédent après la migration, par une application à adresse de connexion, sera à
reconnecter. Le retour en arrière n'est possible qu'une fois ces applications retirées, leurs
comptes déconnectés d'abord. La contrainte relit la table entière, sous un verrou court : une ligne par organisation et par tiers.
5 s d'attente d'un verrou au plus. Rollback dans le fichier.
