-- Migration : platform_adresse_d_une_application_oauth
-- Description : l'adresse de connexion d'une application OAuth d'organisation, chez un tiers où chaque organisation a son
-- hôte (`docs/conception/application-oauth-d-une-organisation.md` § L'adresse de connexion).
--   1. `org_oauth_applications.address` : l'adresse saisie avec le client et le secret ; nulle chez un tiers à adresses fixes.
--      Ses hôtes admis sont ceux que porte la description du connecteur, tenus ici aussi ; un autre tiers demande une migration.
--   2. `org_oauth_applications.provider_org_id` : l'organisation du tiers, retenue au premier compte rangé.
--   3. `connector_consents.address` : l'adresse que le départ d'un consentement a retenue, comparée au retour.
--   4. `keep_provider_organization` retient l'organisation du tiers ; `open_revocation` rend l'adresse avec l'application.
-- Additive : trois colonnes nullables, une fonction neuve, une colonne de plus à `open_revocation`. Aucune ligne réécrite ;
-- sans adresse, rien ne change. Le paquet précédent sert sur cette base. Un seul bloc ROLLBACK en fin de fichier.
SET LOCAL lock_timeout = '5s';

-- 1 et 2. L'adresse de l'application, et l'organisation du tiers à laquelle elle tient.
ALTER TABLE platform.org_oauth_applications ADD COLUMN address text, ADD COLUMN provider_org_id text;
COMMENT ON COLUMN platform.org_oauth_applications.address IS 'Adresse de connexion de l''organisation chez le tiers, saisie avec le client et le secret ; nulle : le tiers a des adresses fixes.';
COMMENT ON COLUMN platform.org_oauth_applications.provider_org_id IS 'Identifiant de l''organisation chez le tiers, retenu au premier compte rangé ; un compte d''une autre est refusé.';
ALTER TABLE ONLY platform.org_oauth_applications
    ADD CONSTRAINT org_oauth_applications_address_check CHECK ((address ~ '^https://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.(sandbox|develop|scratch|demo|patch|free|trailblaze))?\.my\.salesforce\.com$'::text));
ALTER TABLE ONLY platform.org_oauth_applications
    ADD CONSTRAINT org_oauth_applications_provider_org_check CHECK (((provider_org_id IS NULL) OR ((address IS NOT NULL) AND (char_length(provider_org_id) >= 1) AND (char_length(provider_org_id) <= 200))));

GRANT SELECT(address, provider_org_id), INSERT(address), UPDATE(address, provider_org_id) ON TABLE platform.org_oauth_applications TO platform_server;

-- 3. Ce que retient le départ d'un consentement, avec l'application et son client.
ALTER TABLE platform.connector_consents ADD COLUMN address text;
ALTER TABLE ONLY platform.connector_consents
    ADD CONSTRAINT connector_consents_address_check CHECK (((address IS NULL) OR (application_id IS NOT NULL)));
GRANT SELECT(address), INSERT(address) ON TABLE platform.connector_consents TO platform_server;

-- 4. Retient l'organisation du tiers si l'application n'en tient aucune, et rend celle qu'elle tient. À qui vient de ranger
--    un compte à soi par cette application, dans son organisation ; deux premiers comptes à la fois se suivent sur la ligne.
CREATE FUNCTION platform.keep_provider_organization(p_application uuid, p_organization text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not exists (select 1 from platform.accounts a
                  where a.application_id = p_application and a.owner_kind = 'user' and a.owner_user_id = (select auth.uid())
                    and a.secret_ciphertext is not null and a.org_id in (select platform.member_orgs())) then
    raise exception 'platform.org_oauth_applications: only who holds an account of this application keeps its organization' using errcode = '42501';
  end if;
  update platform.org_oauth_applications o set provider_org_id = p_organization
   where o.id = p_application and o.address is not null and o.provider_org_id is null;
  return (select o.provider_org_id from platform.org_oauth_applications o where o.id = p_application);
end;
$$;

REVOKE ALL ON FUNCTION platform.keep_provider_organization(p_application uuid, p_organization text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.keep_provider_organization(p_application uuid, p_organization text) TO platform_server;

-- Une autorisation à révoquer, au corps de 20261231090000, avec l'adresse de l'application.
DROP FUNCTION IF EXISTS platform.open_revocation(p_id uuid);
CREATE FUNCTION platform.open_revocation(p_id uuid)
    RETURNS TABLE(connector text, access text, provider_grant text, token text, held boolean, application_id uuid, provider text, client_id text, client_secret_ciphertext text, bound_to text, address text)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return query
    select r.connector, r.access, r.provider_grant, r.token_ciphertext,
           exists (select 1 from platform.accounts a
                    where a.provider_grant = r.provider_grant and (a.secret_ciphertext is not null or a.token_ciphertext is not null)),
           r.application_id, o.provider, o.client_id, o.client_secret_ciphertext, o.bound_to, o.address
      from platform.pending_revocations r
      left join platform.org_oauth_applications o on o.org_id = r.org_id and o.id = r.application_id
     where r.id = p_id and r.token_ciphertext is not null;
end;
$$;

REVOKE ALL ON FUNCTION platform.open_revocation(p_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.open_revocation(p_id uuid) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   d'abord retirer les comptes, les autorisations à révoquer puis les applications qui portent une adresse ;
--   drop function platform.keep_provider_organization(uuid, text) ;
--   platform.open_revocation(uuid) : drop, puis le corps et les droits de 20261231090000 ;
--   alter table platform.connector_consents drop column address ;
--   alter table platform.org_oauth_applications drop column provider_org_id, drop column address.
