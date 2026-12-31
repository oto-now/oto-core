`20261231125000_platform_adresse_d_une_application_oauth.sql` (application OAuth d'une organisation, § L'adresse de
connexion) : trois colonnes nullables, `org_oauth_applications.address` (l'adresse de connexion saisie avec le client et le
secret, ses hôtes admis tenus par une contrainte) et `provider_org_id` (l'organisation du tiers, retenue au premier compte),
`connector_consents.address` (l'adresse retenue au départ d'un consentement) ; fonction neuve
`keep_provider_organization`, réservée à `platform_server`, qui juge l'appelant ; `open_revocation` rend une colonne de plus.
S'applique après `20261231090000`. Additive, aucune ligne réécrite. **Elle s'applique avant que le nouveau code serve** :
sans elle, aucune connexion par consentement n'aboutit. Le paquet précédent marche avec. 5 s d'attente d'un verrou au plus.
Rollback dans le fichier.
