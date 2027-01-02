-- Migration : platform_regions_d_une_application_oauth
-- Description : la région d'une application OAuth d'organisation, et l'oubli de l'organisation du tiers
-- (`docs/conception/application-oauth-d-une-organisation.md` § Un tiers à régions).
--   1. `org_oauth_applications.address` admet, en plus d'une adresse de connexion, les régions de Zoho, une à une.
--   2. `accounts.provider_org_id` : l'organisation du tiers sous laquelle un compte a été rangé ; il ne sert que tant que son
--      application tient la même. Reprise depuis l'application pour les comptes déjà rangés.
--   3. `forget_provider_organization` : un administrateur efface l'organisation du tiers retenue ; les comptes de
--      l'application passent à reconnecter.
-- Additive : une contrainte élargie, une colonne nullable, une fonction neuve ; seules lignes réécrites, les comptes déjà connectés
-- par l'application d'une organisation qui tient une organisation du tiers. Le paquet précédent sert sur cette base tant
-- qu'aucune application à région n'est saisie. Un seul bloc ROLLBACK en fin de fichier.
SET LOCAL lock_timeout = '5s';

-- 1. La liste est exacte ; le code refuse en plus la valeur d'un autre tiers. Une région de plus demande une migration.
ALTER TABLE platform.org_oauth_applications DROP CONSTRAINT org_oauth_applications_address_check,
    ADD CONSTRAINT org_oauth_applications_address_check CHECK (((address = ANY (ARRAY['com'::text, 'eu'::text])) OR (address ~ '^https://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.(sandbox|develop|scratch|demo|patch|free|trailblaze))?\.my\.salesforce\.com$'::text)));
COMMENT ON COLUMN platform.org_oauth_applications.address IS 'Adresse de connexion de l''organisation chez le tiers, ou sa région, saisie avec le client et le secret ; nulle : le tiers a des adresses fixes.';

-- 2. Au rôle du serveur seul, comme celle de l'application : une personne ne la lit ni ne l'écrit.
ALTER TABLE platform.accounts ADD COLUMN provider_org_id text;
ALTER TABLE ONLY platform.accounts
    ADD CONSTRAINT accounts_provider_org_check CHECK (((provider_org_id IS NULL) OR ((char_length(provider_org_id) >= 1) AND (char_length(provider_org_id) <= 200))));
COMMENT ON COLUMN platform.accounts.provider_org_id IS 'Organisation du tiers sous laquelle le compte a été rangé, par une application à adresse de connexion ; autre que celle de l''application : le compte est à reconnecter.';
GRANT SELECT(provider_org_id), UPDATE(provider_org_id) ON TABLE platform.accounts TO platform_server;
UPDATE platform.accounts a SET provider_org_id = o.provider_org_id
  FROM platform.org_oauth_applications o
 WHERE o.org_id = a.org_id AND o.id = a.application_id AND o.provider_org_id IS NOT NULL;

-- 3. À qui administre l'organisation, comme la saisie de l'application : il ne voit ni n'écrit les comptes personnels des autres.
CREATE FUNCTION platform.forget_provider_organization(p_application uuid, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_org uuid;
begin
  select o.org_id into v_org from platform.org_oauth_applications o where o.id = p_application for update;
  if v_org is null or v_org not in (select platform.member_orgs()) or not platform.may_open_provider(v_org) then
    raise exception 'platform.org_oauth_applications: only an administrator of the organisation forgets the organization it keeps' using errcode = '42501';
  end if;
  update platform.org_oauth_applications o set provider_org_id = null where o.id = p_application;
  update platform.accounts a set status = 'error', status_reason = left(p_reason, 500)
   where a.org_id = v_org and a.application_id = p_application and a.status = 'active';
end;
$$;

REVOKE ALL ON FUNCTION platform.forget_provider_organization(p_application uuid, p_reason text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.forget_provider_organization(p_application uuid, p_reason text) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   d'abord retirer les comptes, les autorisations à révoquer puis les applications dont `address` est une région ;
--   drop function platform.forget_provider_organization(uuid, text) ;
--   alter table platform.accounts drop column provider_org_id ;
--   alter table platform.org_oauth_applications drop constraint org_oauth_applications_address_check, puis la contrainte et
--   le commentaire de 20261231133000 (partie 5).
