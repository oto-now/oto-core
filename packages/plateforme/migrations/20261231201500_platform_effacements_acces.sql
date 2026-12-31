-- La liste des effacements, suite (base et portabilité, § Effacements gardés hors de la base) : les retraits d'accès que
-- `20261231190000` n'inscrivait pas. Un connecteur refermé à une organisation ou à l'équipe plateforme, une application OAuth
-- retirée ou remplacée, une adresse retirée, un accès de l'équipe raccourci, une autorisation à révoquer chez un tiers, un nom
-- d'origine oublié. Même règle : le déclencheur inscrit dans la transaction du geste, quel que soit son chemin, une nature,
-- des identifiants techniques et une date ; ni nom, ni adresse, ni domaine, ni secret, ni empreinte d'une autorisation.
-- Ce qui se refait seul et ce qui se revoit à la main : `cli/erasures-kinds-access.mjs`.
-- Additive : ni table, ni colonne, ni ligne réécrite ; le paquet de la version précédente marche avec. Un seul bloc ROLLBACK.

-- Un verrou tenu ailleurs fait échouer la migration au bout de 5 s, sans rien écrire : elle se relance.
SET LOCAL lock_timeout = '5s';

-- 1. Une adresse retirée. Son nom est sa clé : la ligne ne le porte pas, ni son empreinte, qu'on retrouverait en essayant des
--    noms. Elle porte la date à laquelle l'adresse a été rattachée. `alone` : aucune autre adresse de l'organisation n'a la
--    même date ; sinon la date ne suffit pas à la désigner, et une personne la choisit.
CREATE FUNCTION platform.record_org_domain() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  insert into platform.erasures (kind, subject)
  select 'org_domain', pg_catalog.jsonb_build_object('org_id', old.org_id, 'created_at', old.created_at,
           'alone', not exists (select 1 from platform.org_domains d where d.org_id = old.org_id and d.created_at = old.created_at))
   where exists (select 1 from platform.orgs o where o.id = old.org_id);
  return null;
end
$$;

REVOKE ALL ON FUNCTION platform.record_org_domain() FROM PUBLIC, anon, authenticated;

-- 2. Un nom d'origine retiré des contenus repris d'une autre plateforme : une ligne par organisation et par transaction,
--    quel que soit le nombre de contenus. Le nom ne s'inscrit pas.
CREATE FUNCTION platform.record_forgotten_origin() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_org uuid;
begin
  if tg_table_name = 'node_origins' then
    select n.org_id into v_org from platform.nodes n where n.id = new.node_id;
  else
    select b.org_id into v_org from platform.blocks b where b.id = new.block_id and b.state = new.block_state;
  end if;
  insert into platform.erasures (kind, subject)
  select 'origins_forgotten', pg_catalog.jsonb_build_object('org_id', v_org)
   where v_org is not null
     and not exists (select 1 from platform.erasures e
                      where e.sent_at is null and e.at = pg_catalog.now() and e.kind = 'origins_forgotten'
                        and e.subject = pg_catalog.jsonb_build_object('org_id', v_org));
  return null;
end
$$;

REVOKE ALL ON FUNCTION platform.record_forgotten_origin() FROM PUBLIC, anon, authenticated;

-- 3. Ce qui s'inscrit.
-- Un connecteur refermé à une organisation ; son ouverture changée, ou rouverte : le dernier geste compte seul.
CREATE TRIGGER connector_openings_record_closing AFTER DELETE ON platform.connector_openings FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('connector_opening_closed', 'orgs', 'org_id', 'org_id', 'connector');
CREATE TRIGGER connector_openings_record_opening AFTER INSERT ON platform.connector_openings FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('connector_opening_changed', '', '', 'org_id', 'connector');
CREATE TRIGGER connector_openings_record_change AFTER UPDATE OF application, domains ON platform.connector_openings FOR EACH ROW WHEN (((old.application, old.domains) IS DISTINCT FROM (new.application, new.domains))) EXECUTE FUNCTION platform.record_erasure('connector_opening_changed', '', '', 'org_id', 'connector');
-- Un connecteur dont les comptes d'un client se ferment à l'équipe plateforme : la ligne ajoutée est la fermeture.
CREATE TRIGGER staff_closed_connectors_record_closing AFTER INSERT ON platform.staff_closed_connectors FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('staff_connector_closed', '', '', 'connector');
-- Une application OAuth retirée, ou saisie de nouveau. Une saisie écrit toujours `client_id` ; `account reseal`, qui chiffre
-- le même secret avec une autre clé, ne l'écrit pas et ne s'inscrit pas.
CREATE TRIGGER private_connector_applications_record_removal AFTER DELETE ON platform.private_connector_applications FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('private_application_removed', 'orgs', 'org_id', 'private_connector_id');
CREATE TRIGGER private_connector_applications_record_replacement AFTER UPDATE OF client_id ON platform.private_connector_applications FOR EACH ROW WHEN (((old.client_id, old.client_secret_ciphertext) IS DISTINCT FROM (new.client_id, new.client_secret_ciphertext))) EXECUTE FUNCTION platform.record_erasure('private_application_replaced', '', '', 'private_connector_id');
CREATE TRIGGER org_oauth_applications_record_removal AFTER DELETE ON platform.org_oauth_applications FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('org_application_removed', 'orgs', 'org_id', 'id');
CREATE TRIGGER org_oauth_applications_record_replacement AFTER UPDATE OF client_id ON platform.org_oauth_applications FOR EACH ROW WHEN (((old.client_id, old.client_secret_ciphertext) IS DISTINCT FROM (new.client_id, new.client_secret_ciphertext))) EXECUTE FUNCTION platform.record_erasure('org_application_replaced', '', '', 'id');
CREATE TRIGGER org_domains_record_removal AFTER DELETE ON platform.org_domains FOR EACH ROW EXECUTE FUNCTION platform.record_org_domain();
-- Un accès de l'équipe plateforme dont l'échéance avance ; prolongé, il ne s'inscrit pas.
CREATE TRIGGER platform_grants_record_shortening AFTER UPDATE OF expires_at ON platform.platform_grants FOR EACH ROW WHEN (((new.revoked_at IS NULL) AND (new.expires_at IS NOT NULL) AND ((old.expires_at IS NULL) OR (new.expires_at < old.expires_at)))) EXECUTE FUNCTION platform.record_erasure('platform_grant_shortened', '', '', 'id', 'expires_at');
-- Une autorisation à révoquer chez un tiers, puis réglée ; réglée aussi quand son organisation ou sa personne part, d'où
-- l'absence de parent. Celle qu'aucun essai n'a révoquée (sans jeton) quitte la base à son terme sans être réglée.
CREATE TRIGGER pending_revocations_record_pending AFTER INSERT ON platform.pending_revocations FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('revocation_pending', '', '', 'id', 'org_id', 'user_id', 'connector');
CREATE TRIGGER pending_revocations_record_settling AFTER DELETE ON platform.pending_revocations FOR EACH ROW WHEN ((old.token_ciphertext IS NOT NULL)) EXECUTE FUNCTION platform.record_erasure('revocation_settled', '', '', 'id');
CREATE TRIGGER node_origins_record_forgetting AFTER UPDATE OF created_by, updated_by ON platform.node_origins FOR EACH ROW WHEN ((((old.created_by IS NOT NULL) AND (new.created_by IS NULL)) OR ((old.updated_by IS NOT NULL) AND (new.updated_by IS NULL)))) EXECUTE FUNCTION platform.record_forgotten_origin();
CREATE TRIGGER row_origins_record_forgetting AFTER UPDATE OF created_by, updated_by ON platform.row_origins FOR EACH ROW WHEN ((((old.created_by IS NOT NULL) AND (new.created_by IS NULL)) OR ((old.updated_by IS NOT NULL) AND (new.updated_by IS NULL)))) EXECUTE FUNCTION platform.record_forgotten_origin();

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente)
--   drop trigger connector_openings_record_closing on platform.connector_openings ;
--   drop trigger connector_openings_record_opening on platform.connector_openings ;
--   drop trigger connector_openings_record_change on platform.connector_openings ;
--   drop trigger staff_closed_connectors_record_closing on platform.staff_closed_connectors ;
--   drop trigger private_connector_applications_record_removal on platform.private_connector_applications ;
--   drop trigger private_connector_applications_record_replacement on platform.private_connector_applications ;
--   drop trigger org_oauth_applications_record_removal on platform.org_oauth_applications ;
--   drop trigger org_oauth_applications_record_replacement on platform.org_oauth_applications ;
--   drop trigger platform_grants_record_shortening on platform.platform_grants ;
--   drop trigger pending_revocations_record_pending on platform.pending_revocations ;
--   drop trigger pending_revocations_record_settling on platform.pending_revocations ;
--   drop function platform.record_org_domain(), platform.record_forgotten_origin() cascade (leurs trois déclencheurs avec elles) ;
--   les lignes déjà inscrites restent : le paquet précédent les dépose, mais arrête un rejeu sur leur nature.
