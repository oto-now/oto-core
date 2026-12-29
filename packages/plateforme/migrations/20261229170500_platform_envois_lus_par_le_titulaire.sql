-- La personne qui tient un compte hébergé lit les envois faits depuis lui par une autre (`docs/conception/connecteurs-et-comptes.md`
-- § Liste des envois ; proposé). `holder_user_id` (20261229170000) dit qui le tenait au moment de l'envoi.
-- 1. `connector_sends_select_holder` : ces lignes, dans une organisation dont elle est membre. Qui a envoyé lit toujours les
--    siennes (`connector_sends_select_own`, inchangée), et elles seules ; ni administrateur, ni équipe, ni équipe plateforme.
-- 2. `holder_user_id` devient lisible au rôle du serveur, sous ces politiques. L'identifiant chez le tiers et l'empreinte du
--    destinataire ne se lisent toujours sous aucune session.
--
-- Additif : une politique, un droit de colonne, aucune ligne réécrite. S'applique avec le code qui la lit ; le paquet d'avant
-- marche avec, et ne rend à chacun que ses envois.
DROP POLICY IF EXISTS connector_sends_select_holder ON platform.connector_sends;
CREATE POLICY connector_sends_select_holder ON platform.connector_sends FOR SELECT TO authenticated USING (((holder_user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs))));

GRANT SELECT(holder_user_id) ON TABLE platform.connector_sends TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; revenir d'abord au code d'avant)
--   drop policy connector_sends_select_holder on platform.connector_sends ;
--   revoke select (holder_user_id) on platform.connector_sends from platform_server.
