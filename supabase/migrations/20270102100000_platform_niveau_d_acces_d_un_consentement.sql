-- Le niveau d'accès d'un compte connecté par une personne (connecteurs et comptes, § Consentement d'une personne) : un
-- connecteur à niveaux d'accès (`accessLevels`) demandait toujours les droits de `full`, et servait toutes ses fonctions.
-- La personne choisit le niveau au départ ; la demande le retient, le compte le garde, et l'appel s'y tient. Additif.
-- Au-delà de 5 s d'attente d'un verrou (`accounts`, `connector_consents`), la migration échoue au lieu de bloquer les
-- lectures : la relancer.
--
-- 1. `connector_consents.access_level` : le niveau choisi au départ, relu au retour par l'empreinte du `state` ; le retour
--    ne le reçoit pas, rien de ce qui revient du navigateur ne l'élargit. Nul : un connecteur sans niveaux, ou une demande
--    d'avant cette migration, qui a demandé `full`.
-- 2. `accounts.access_level` : le niveau du dernier consentement. Nul pour tout compte existant, qui reste à `full` comme
--    avant : aucune ligne n'est réécrite. Lu par `authenticated` (l'écran le dit), écrit par le rôle du serveur seul.

SET LOCAL lock_timeout = '5s';

ALTER TABLE platform.connector_consents ADD COLUMN access_level text;
ALTER TABLE platform.connector_consents ADD CONSTRAINT connector_consents_access_level_check CHECK ((access_level ~ '^[a-z][a-z0-9_]{0,39}$'::text));
GRANT SELECT(access_level), INSERT(access_level) ON TABLE platform.connector_consents TO platform_server;

ALTER TABLE platform.accounts ADD COLUMN access_level text;
ALTER TABLE platform.accounts ADD CONSTRAINT accounts_access_level_check CHECK ((access_level ~ '^[a-z][a-z0-9_]{0,39}$'::text));
GRANT SELECT(access_level) ON TABLE platform.accounts TO authenticated;
GRANT UPDATE(access_level) ON TABLE platform.accounts TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   Revenir au seul code précédent, et garder les colonnes : sans elles, un compte en lecture repasserait à `full` au retour
--   du code neuf. Le code précédent ne les lit pas ; les droits du jeton chez le tiers, eux, restent ceux du niveau.
--   alter table platform.accounts drop constraint accounts_access_level_check, drop column access_level ;
--   alter table platform.connector_consents drop constraint connector_consents_access_level_check, drop column access_level.
