-- Migration : platform_application_oauth_d_une_organisation
-- Description : l'application OAuth qu'une organisation a créée chez un tiers, sur un connecteur partagé
-- (`docs/conception/application-oauth-d-une-organisation.md`).
--   1. `org_oauth_applications` : une application par organisation et par tiers, son secret chiffré par le coffre, les
--      adresses pour lesquelles elle a été saisie et son groupe de révocation, calculé par l'hôte. Écrite par un
--      administrateur de l'organisation, hors de l'équipe plateforme sauf dans une organisation à elle
--      (`may_open_provider`, 20261230233100).
--   2. `connector_openings` : l'ouverture d'un connecteur à une organisation, par quelle application elle s'y connecte et
--      les domaines attendus. Écrite par l'équipe plateforme seule : la policy l'exige.
--   3. `accounts.application_id` : l'application qui a connecté le compte ; nulle, celle de l'hôte.
--   4. `connector_consents.application_id` : ce que le départ d'un consentement a retenu, avec son client.
--   5. `pending_revocations` : une autorisation chez le tiers à révoquer plus tard, avec son jeton chiffré. Tant que le
--      jeton y est, elle compte comme un compte.
--   6. Les fonctions qui lisent ou écrivent au-delà des droits de l'appelant, réservées au rôle du serveur. L'équipe
--      plateforme n'y retire aucune autorisation d'un connecteur qui lui est fermé (`closed_connectors_for`).
-- Chaque renvoi à une application porte l'organisation : la base refuse celle d'une autre. Additive : trois tables, deux
-- colonnes nullables, une contrainte élargie ; `account_disconnection` rend une colonne de plus. Sans ligne neuve, rien ne
-- change. Le paquet précédent sert sur cette base, sauf `org export`. Un seul bloc ROLLBACK en fin de fichier.
SET LOCAL lock_timeout = '5s';

-- 1. L'application d'une organisation chez un tiers.
CREATE TABLE platform.org_oauth_applications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    org_id uuid NOT NULL,
    provider text NOT NULL,
    client_id text NOT NULL,
    client_secret_ciphertext text NOT NULL,
    revocation_group text NOT NULL,
    bound_to text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT org_oauth_applications_provider_check CHECK ((provider ~ '^[a-z][a-z0-9_]{0,39}$'::text)),
    CONSTRAINT org_oauth_applications_client_id_check CHECK (((char_length(client_id) >= 1) AND (char_length(client_id) <= 500))),
    CONSTRAINT org_oauth_applications_ciphertext_check CHECK ((client_secret_ciphertext ~~ 'v2:%'::text)),
    CONSTRAINT org_oauth_applications_revocation_group_check CHECK (((char_length(revocation_group) >= 1) AND (char_length(revocation_group) <= 200))),
    CONSTRAINT org_oauth_applications_bound_to_check CHECK (((char_length(bound_to) >= 1) AND (char_length(bound_to) <= 2000)))
);

COMMENT ON TABLE platform.org_oauth_applications IS 'Application OAuth d''une organisation chez un tiers, pour ses connecteurs partagés : client, secret chiffré, adresses pour lesquelles elle a été saisie. Client, secret et groupe lus et écrits sous le rôle du serveur seul.';

ALTER TABLE ONLY platform.org_oauth_applications
    ADD CONSTRAINT org_oauth_applications_pkey PRIMARY KEY (id);

ALTER TABLE ONLY platform.org_oauth_applications
    ADD CONSTRAINT org_oauth_applications_org_id_provider_key UNIQUE (org_id, provider);

-- Ce que visent les renvois : une application et son organisation, ensemble.
ALTER TABLE ONLY platform.org_oauth_applications
    ADD CONSTRAINT org_oauth_applications_org_id_id_key UNIQUE (org_id, id);

ALTER TABLE ONLY platform.org_oauth_applications
    ADD CONSTRAINT org_oauth_applications_org_id_fkey FOREIGN KEY (org_id) REFERENCES platform.orgs(id) ON DELETE CASCADE;

-- 2. L'ouverture d'un connecteur à une organisation.
CREATE TABLE platform.connector_openings (
    org_id uuid NOT NULL,
    connector text NOT NULL,
    application text NOT NULL,
    domains text[] DEFAULT '{}'::text[] NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT connector_openings_application_check CHECK ((application = ANY (ARRAY['host'::text, 'org'::text]))),
    CONSTRAINT connector_openings_domains_check CHECK (((cardinality(domains) <= 20) AND (array_position(domains, NULL::text) IS NULL) AND (array_to_string(domains, ' '::text) ~ '^([a-z0-9-]+(\.[a-z0-9-]+)+( [a-z0-9-]+(\.[a-z0-9-]+)+)*)?$'::text))),
    CONSTRAINT connector_openings_org_domains_check CHECK (((application = 'host'::text) OR (cardinality(domains) >= 1)))
);

COMMENT ON TABLE platform.connector_openings IS 'Connecteur ouvert à une organisation par l''équipe plateforme : par quelle application elle s''y connecte (celle de l''hôte ou la sienne), et les domaines de ses personnes.';

ALTER TABLE ONLY platform.connector_openings
    ADD CONSTRAINT connector_openings_pkey PRIMARY KEY (org_id, connector);

ALTER TABLE ONLY platform.connector_openings
    ADD CONSTRAINT connector_openings_org_id_fkey FOREIGN KEY (org_id) REFERENCES platform.orgs(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform.connector_openings
    ADD CONSTRAINT connector_openings_connector_fkey FOREIGN KEY (connector) REFERENCES platform.connectors(name) ON UPDATE CASCADE ON DELETE RESTRICT;

CREATE INDEX idx_connector_openings_connector ON platform.connector_openings USING btree (connector);

-- 3. L'application qui a connecté un compte. Sans cascade, jugée en fin de transaction : une application dont un compte
--    dépend ne se retire pas, et supprimer l'organisation emporte les deux.
ALTER TABLE platform.accounts ADD COLUMN application_id uuid;
COMMENT ON COLUMN platform.accounts.application_id IS 'Application OAuth de l''organisation qui a connecté le compte ; nulle : celle de l''hôte. Posée au consentement par le serveur.';
ALTER TABLE ONLY platform.accounts
    ADD CONSTRAINT accounts_application_fkey FOREIGN KEY (org_id, application_id) REFERENCES platform.org_oauth_applications(org_id, id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX idx_accounts_application_id ON platform.accounts USING btree (application_id) WHERE (application_id IS NOT NULL);

-- 4. Ce que retient le départ d'un consentement par l'application d'une organisation. Une demande vaut dix minutes et ne
--    tient aucune autorisation : elle part avec l'application, et le retour la dit inconnue.
ALTER TABLE platform.connector_consents ADD COLUMN application_id uuid;
ALTER TABLE ONLY platform.connector_consents
    ADD CONSTRAINT connector_consents_application_fkey FOREIGN KEY (org_id, application_id) REFERENCES platform.org_oauth_applications(org_id, id) ON DELETE CASCADE;
CREATE INDEX idx_connector_consents_application_id ON platform.connector_consents USING btree (application_id) WHERE (application_id IS NOT NULL);
ALTER TABLE platform.connector_consents DROP CONSTRAINT connector_consents_private_check, ADD CONSTRAINT connector_consents_private_check CHECK ((((client_id IS NOT NULL) = ((secret_origin IS NOT NULL) OR (application_id IS NOT NULL))) AND ((secret_origin IS NULL) OR (application_id IS NULL)) AND ((connector ~ '^custom_[0-9a-f]{8}$'::text) = (secret_origin IS NOT NULL))));

-- 5. Une autorisation à révoquer plus tard. Le jeton parti (sept jours sans réponse favorable), la ligne ne tient plus rien
--    et reste pour dire l'échec à sa personne.
CREATE TABLE platform.pending_revocations (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    connector text NOT NULL,
    access text,
    application_id uuid,
    provider_grant text NOT NULL,
    token_ciphertext text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    failed_at timestamp with time zone,
    CONSTRAINT pending_revocations_token_check CHECK (((token_ciphertext IS NULL) OR (token_ciphertext ~~ 'v2:%'::text))),
    CONSTRAINT pending_revocations_failed_check CHECK ((((token_ciphertext IS NULL) = (failed_at IS NOT NULL)) AND ((failed_at IS NULL) OR (application_id IS NULL)))),
    CONSTRAINT pending_revocations_attempts_check CHECK ((attempts >= 0))
);

COMMENT ON TABLE platform.pending_revocations IS 'Autorisation chez un tiers à révoquer plus tard, avec son jeton chiffré. Écrite par le serveur, lue de sa personne seule, sans jeton ni empreinte.';

ALTER TABLE ONLY platform.pending_revocations
    ADD CONSTRAINT pending_revocations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY platform.pending_revocations
    ADD CONSTRAINT pending_revocations_org_id_fkey FOREIGN KEY (org_id) REFERENCES platform.orgs(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform.pending_revocations
    ADD CONSTRAINT pending_revocations_connector_fkey FOREIGN KEY (connector) REFERENCES platform.connectors(name) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY platform.pending_revocations
    ADD CONSTRAINT pending_revocations_application_fkey FOREIGN KEY (org_id, application_id) REFERENCES platform.org_oauth_applications(org_id, id) DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX idx_pending_revocations_org_id ON platform.pending_revocations USING btree (org_id, user_id);
CREATE INDEX idx_pending_revocations_user_id ON platform.pending_revocations USING btree (user_id);
CREATE INDEX idx_pending_revocations_connector ON platform.pending_revocations USING btree (connector);
CREATE INDEX idx_pending_revocations_application_id ON platform.pending_revocations USING btree (application_id) WHERE (application_id IS NOT NULL);
CREATE INDEX idx_pending_revocations_provider_grant ON platform.pending_revocations USING btree (provider_grant) WHERE (token_ciphertext IS NOT NULL);
CREATE INDEX idx_pending_revocations_next_attempt_at ON platform.pending_revocations USING btree (next_attempt_at) WHERE (token_ciphertext IS NOT NULL);

-- Row level security.
ALTER TABLE platform.org_oauth_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.connector_openings ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.pending_revocations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_oauth_applications_select_member ON platform.org_oauth_applications;
CREATE POLICY org_oauth_applications_select_member ON platform.org_oauth_applications FOR SELECT TO authenticated USING ((org_id IN ( SELECT platform.member_orgs() AS member_orgs)));

DROP POLICY IF EXISTS org_oauth_applications_insert_admin ON platform.org_oauth_applications;
CREATE POLICY org_oauth_applications_insert_admin ON platform.org_oauth_applications FOR INSERT TO platform_server WITH CHECK (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.may_open_provider(org_id)));

DROP POLICY IF EXISTS org_oauth_applications_update_admin ON platform.org_oauth_applications;
CREATE POLICY org_oauth_applications_update_admin ON platform.org_oauth_applications FOR UPDATE TO platform_server USING (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.may_open_provider(org_id))) WITH CHECK (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.may_open_provider(org_id)));

DROP POLICY IF EXISTS org_oauth_applications_delete_admin ON platform.org_oauth_applications;
CREATE POLICY org_oauth_applications_delete_admin ON platform.org_oauth_applications FOR DELETE TO platform_server USING (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.may_open_provider(org_id)));

DROP POLICY IF EXISTS connector_openings_select_member ON platform.connector_openings;
CREATE POLICY connector_openings_select_member ON platform.connector_openings FOR SELECT TO authenticated USING ((org_id IN ( SELECT platform.member_orgs() AS member_orgs)));

-- L'ouverture ne s'écrit que par l'équipe plateforme, sous un accès en cours à l'organisation : un administrateur de
-- l'organisation bloque ce qui lui est ouvert (`connector_activations`), il ne l'ouvre pas.
DROP POLICY IF EXISTS connector_openings_insert_staff ON platform.connector_openings;
CREATE POLICY connector_openings_insert_staff ON platform.connector_openings FOR INSERT TO platform_server WITH CHECK (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.is_staff()));

DROP POLICY IF EXISTS connector_openings_update_staff ON platform.connector_openings;
CREATE POLICY connector_openings_update_staff ON platform.connector_openings FOR UPDATE TO platform_server USING (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.is_staff())) WITH CHECK (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.is_staff()));

DROP POLICY IF EXISTS connector_openings_delete_staff ON platform.connector_openings;
CREATE POLICY connector_openings_delete_staff ON platform.connector_openings FOR DELETE TO platform_server USING (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.is_staff()));

DROP POLICY IF EXISTS pending_revocations_select_own ON platform.pending_revocations;
CREATE POLICY pending_revocations_select_own ON platform.pending_revocations FOR SELECT TO authenticated USING (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs))));

DROP POLICY IF EXISTS pending_revocations_insert_own ON platform.pending_revocations;
CREATE POLICY pending_revocations_insert_own ON platform.pending_revocations FOR INSERT TO platform_server WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs))));

DROP TRIGGER IF EXISTS set_updated_at ON platform.org_oauth_applications;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON platform.org_oauth_applications FOR EACH ROW EXECUTE FUNCTION platform.set_updated_at();

DROP TRIGGER IF EXISTS set_updated_at ON platform.connector_openings;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON platform.connector_openings FOR EACH ROW EXECUTE FUNCTION platform.set_updated_at();

-- Sous un jeton de personne, l'état seul : ni le client, ni le chiffré, ni le groupe, ni l'empreinte, ni le jeton.
GRANT SELECT(id, org_id, provider, bound_to, updated_at) ON TABLE platform.org_oauth_applications TO authenticated;
GRANT SELECT(client_id, client_secret_ciphertext, revocation_group) ON TABLE platform.org_oauth_applications TO platform_server;
GRANT INSERT(id, org_id, provider, client_id, client_secret_ciphertext, revocation_group, bound_to) ON TABLE platform.org_oauth_applications TO platform_server;
GRANT UPDATE(client_id, client_secret_ciphertext, revocation_group, bound_to) ON TABLE platform.org_oauth_applications TO platform_server;
GRANT DELETE ON TABLE platform.org_oauth_applications TO platform_server;

GRANT SELECT(org_id, connector, application, domains, updated_at) ON TABLE platform.connector_openings TO authenticated;
GRANT INSERT(org_id, connector, application, domains) ON TABLE platform.connector_openings TO platform_server;
GRANT UPDATE(application, domains) ON TABLE platform.connector_openings TO platform_server;
GRANT DELETE ON TABLE platform.connector_openings TO platform_server;

GRANT SELECT(application_id) ON TABLE platform.accounts TO authenticated;
GRANT UPDATE(application_id) ON TABLE platform.accounts TO platform_server;
GRANT SELECT(application_id), INSERT(application_id) ON TABLE platform.connector_consents TO platform_server;

GRANT SELECT(id, org_id, user_id, connector, access, created_at, failed_at) ON TABLE platform.pending_revocations TO authenticated;
GRANT INSERT(id, org_id, user_id, connector, access, application_id, provider_grant, token_ciphertext) ON TABLE platform.pending_revocations TO platform_server;

-- 6. Les fonctions.
-- L'adresse d'une personne est-elle dans ces domaines ? Comparée entière, sans sous-domaine. Absente : non.
CREATE FUNCTION platform.email_in_domains(p_email text, p_domains text[]) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $_$
  select coalesce(pg_catalog.lower(pg_catalog.substring(p_email, '^[^@]+@([^@]+)$')) = any (p_domains), false)
$_$;

REVOKE ALL ON FUNCTION platform.email_in_domains(p_email text, p_domains text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION platform.email_in_domains(p_email text, p_domains text[]) TO authenticated;

-- Une empreinte tenue ailleurs que par ce compte : un autre compte qui garde un secret ou un jeton, ou une autorisation à
-- révoquer. Interne aux fonctions qui suivent.
CREATE FUNCTION platform.provider_grant_held(p_grant text, p_except uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select p_grant is not null
     and (exists (select 1 from platform.accounts b
                   where b.provider_grant = p_grant and b.id is distinct from p_except
                     and (b.secret_ciphertext is not null or b.token_ciphertext is not null))
          or exists (select 1 from platform.pending_revocations r
                      where r.provider_grant = p_grant and r.id is distinct from p_except and r.token_ciphertext is not null))
$$;

REVOKE ALL ON FUNCTION platform.provider_grant_held(p_grant text, p_except uuid) FROM PUBLIC, anon, authenticated;

-- Ce que lit une déconnexion, au corps de 20261229170900 : `shared` compte aussi une autorisation à révoquer, et
-- l'application du compte est rendue.
DROP FUNCTION IF EXISTS platform.account_disconnection(p_account uuid);
CREATE FUNCTION platform.account_disconnection(p_account uuid)
    RETURNS TABLE(provider_grant text, secret text, token text, shared boolean, application_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select a.provider_grant, a.secret_ciphertext, a.token_ciphertext, platform.provider_grant_held(a.provider_grant, a.id), a.application_id
    from platform.accounts a
   where a.id = p_account and a.owner_kind = 'user' and a.linked_id is null
     and (platform.may_clean_departed_account(a.id)
          or (platform.manages_account(a.id) and not platform.account_owner_left(a.id)))
$$;

REVOKE ALL ON FUNCTION platform.account_disconnection(p_account uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.account_disconnection(p_account uuid) TO platform_server;

-- L'autorisation retirée par son titulaire, au corps de 20261229170900 : les comptes vidés ne tiennent plus à aucune
-- application, et rien n'est plus à révoquer de cette autorisation.
CREATE OR REPLACE FUNCTION platform.forget_provider_grant(p_account uuid, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_grant text;
begin
  select a.provider_grant into v_grant
    from platform.accounts a
   where a.id = p_account and a.owner_kind = 'user' and a.owner_user_id = (select auth.uid());
  if not found then
    raise exception 'platform.accounts: only its owner withdraws the authorization of an account' using errcode = '42501';
  end if;
  update platform.accounts a
     set secret_ciphertext = null, secret_fields = '{}'::text[], secret_updated_at = now(),
         token_ciphertext = null, token_expires_at = null, token_obtained_at = null, granted_scopes = null, provider_grant = null,
         application_id = null,
         status_reason = case when a.status = 'active' then p_reason else a.status_reason end,
         status = case when a.status = 'active' then 'error' else a.status end
   where a.id = p_account or a.provider_grant = v_grant;
  delete from platform.pending_revocations r where r.provider_grant = v_grant;
end;
$$;

REVOKE ALL ON FUNCTION platform.forget_provider_grant(p_account uuid, p_reason text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.forget_provider_grant(p_account uuid, p_reason text) TO platform_server;

-- Combien de comptes et d'autorisations à révoquer tiennent à une application : un nombre, à un administrateur de son
-- organisation, qui ne voit pas les comptes personnels des autres.
CREATE FUNCTION platform.application_holders(p_application uuid) RETURNS integer
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_org uuid;
begin
  select o.org_id into v_org from platform.org_oauth_applications o where o.id = p_application;
  if v_org is null or v_org not in (select platform.member_orgs()) or not platform.is_org_admin(v_org) then
    raise exception 'platform.org_oauth_applications: only an administrator counts what an application holds' using errcode = '42501';
  end if;
  return (select count(*) from platform.accounts a where a.org_id = v_org and a.application_id = p_application)::integer
       + (select count(*) from platform.pending_revocations r where r.org_id = v_org and r.application_id = p_application)::integer;
end;
$$;

REVOKE ALL ON FUNCTION platform.application_holders(p_application uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.application_holders(p_application uuid) TO platform_server;

-- Les comptes connectés d'un connecteur dans une organisation, et l'autorisation que chacun tient : à l'équipe plateforme,
-- sous un accès en cours, pour ce que coûte une fermeture. `revoking` : la fermeture faite (aucune ouverture), leurs
-- chiffrés aussi, de quoi révoquer, sauf d'un connecteur fermé à l'appelant (`closed_connectors_for`). Jamais à une session de
-- personne.
CREATE FUNCTION platform.opened_accounts(p_org uuid, p_connector text, p_revoking boolean)
    RETURNS TABLE(id uuid, access text, provider_grant text, secret text, token text, shared boolean, application_id uuid)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
begin
  if p_org not in (select platform.member_orgs()) or not platform.is_staff() then
    raise exception 'platform.connector_openings: reserved to the platform team' using errcode = '42501';
  end if;
  if p_revoking and exists (select 1 from platform.connector_openings o where o.org_id = p_org and o.connector = p_connector) then
    raise exception 'platform.connector_openings: close the connector before withdrawing its authorizations' using errcode = '55000';
  end if;
  if p_revoking and p_connector in (select c.connector from platform.closed_connectors_for(p_org, (select auth.uid())) c(connector)) then
    raise exception 'platform.connector_openings: the accounts of this connector are closed to the platform team' using errcode = '42501';
  end if;
  return query
    select a.id, a.access, a.provider_grant,
           case when p_revoking then a.secret_ciphertext end, case when p_revoking then a.token_ciphertext end,
           platform.provider_grant_held(a.provider_grant, a.id), a.application_id
      from platform.accounts a
     where a.org_id = p_org and a.connector = p_connector and a.owner_kind = 'user' and a.linked_id is null
       and (a.secret_ciphertext is not null or a.token_ciphertext is not null)
     order by a.id;
end;
$$;

REVOKE ALL ON FUNCTION platform.opened_accounts(p_org uuid, p_connector text, p_revoking boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.opened_accounts(p_org uuid, p_connector text, p_revoking boolean) TO platform_server;

-- Un compte d'un connecteur refermé perd ses jetons, sa révocation faite ou son autorisation tenue par un autre ; il reste
-- à reconnecter, avec ses partages.
CREATE FUNCTION platform.empty_closed_account(p_org uuid, p_account uuid, p_reason text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if p_org not in (select platform.member_orgs()) or not platform.is_staff() then
    raise exception 'platform.connector_openings: reserved to the platform team' using errcode = '42501';
  end if;
  if exists (select 1 from platform.accounts a
              where a.id = p_account and a.org_id = p_org
                and a.connector in (select c.connector from platform.closed_connectors_for(p_org, (select auth.uid())) c(connector))) then
    raise exception 'platform.connector_openings: the accounts of this connector are closed to the platform team' using errcode = '42501';
  end if;
  update platform.accounts a
     set secret_ciphertext = null, secret_fields = '{}'::text[], secret_updated_at = now(),
         token_ciphertext = null, token_expires_at = null, token_obtained_at = null, granted_scopes = null, provider_grant = null,
         application_id = null,
         status_reason = case when a.status = 'active' then p_reason else a.status_reason end,
         status = case when a.status = 'active' then 'error' else a.status end
   where a.id = p_account and a.org_id = p_org and a.owner_kind = 'user' and a.linked_id is null
     and not exists (select 1 from platform.connector_openings o where o.org_id = a.org_id and o.connector = a.connector);
  return found;
end;
$$;

REVOKE ALL ON FUNCTION platform.empty_closed_account(p_org uuid, p_account uuid, p_reason text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.empty_closed_account(p_org uuid, p_account uuid, p_reason text) TO platform_server;

-- Le nouvel essai des autorisations à révoquer, pour l'exécutant des travaux (une session du serveur sans personne) :
-- celles dont l'heure est venue ; au passage, un échec dit depuis 90 jours s'efface.
CREATE FUNCTION platform.due_revocations(p_limit integer) RETURNS SETOF uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  delete from platform.pending_revocations r where r.failed_at < now() - interval '90 days';
  return query
    select r.id from platform.pending_revocations r
     where r.token_ciphertext is not null and r.next_attempt_at <= now()
     order by r.next_attempt_at limit greatest(1, least(coalesce(p_limit, 1), 50));
end;
$$;

REVOKE ALL ON FUNCTION platform.due_revocations(p_limit integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.due_revocations(p_limit integer) TO platform_server;

-- Une autorisation à révoquer, ouverte pour un essai sous le verrou de son empreinte : `held`, un compte qui vit y tient.
-- L'application de l'organisation avec elle, son secret chiffré.
CREATE FUNCTION platform.open_revocation(p_id uuid)
    RETURNS TABLE(connector text, access text, provider_grant text, token text, held boolean, application_id uuid, provider text, client_id text, client_secret_ciphertext text, bound_to text)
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
           r.application_id, o.provider, o.client_id, o.client_secret_ciphertext, o.bound_to
      from platform.pending_revocations r
      left join platform.org_oauth_applications o on o.org_id = r.org_id and o.id = r.application_id
     where r.id = p_id and r.token_ciphertext is not null;
end;
$$;

REVOKE ALL ON FUNCTION platform.open_revocation(p_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.open_revocation(p_id uuid) TO platform_server;

-- L'issue d'un essai. `settled` : confirmée, ou tenue par un compte qui vit ; l'autorisation n'est plus à révoquer.
-- Sinon l'essai suivant se fait attendre (cinq minutes, doublées à chaque fois, douze heures au plus) ; sept jours après
-- l'inscription, le jeton s'efface et la ligne de l'échec est rendue, pour le journal de sa personne.
CREATE FUNCTION platform.settle_revocation(p_id uuid, p_settled boolean)
    RETURNS TABLE(org_id uuid, user_id uuid, email text, connector text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  if p_settled then
    delete from platform.pending_revocations r
     using platform.pending_revocations asked
     where asked.id = p_id and r.provider_grant = asked.provider_grant and r.token_ciphertext is not null;
    return;
  end if;
  update platform.pending_revocations r
     set attempts = r.attempts + 1, next_attempt_at = now() + least(interval '12 hours', interval '5 minutes' * power(2, least(r.attempts, 10)))
   where r.id = p_id and r.token_ciphertext is not null;
  return query
    with failed as (
      update platform.pending_revocations r
         set token_ciphertext = null, application_id = null, failed_at = now()
       where r.id = p_id and r.token_ciphertext is not null and r.created_at <= now() - interval '7 days'
      returning r.org_id, r.user_id, r.connector
    )
    select failed.org_id, failed.user_id, m.email, failed.connector
      from failed left join platform.members m on m.org_id = failed.org_id and m.user_id = failed.user_id;
end;
$$;

REVOKE ALL ON FUNCTION platform.settle_revocation(p_id uuid, p_settled boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.settle_revocation(p_id uuid, p_settled boolean) TO platform_server;

-- L'oubli d'une personne, au corps de 20261229170900 : ses autorisations à révoquer partent avec elle.
CREATE OR REPLACE FUNCTION platform.forget_user(p_user uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_others text;
  -- les organisations où partent des nœuds de la personne : leur lexique se reconstruit (E01-S13)
  v_orgs uuid[];
begin
  if p_user is null then
    raise exception 'forget_user needs the id of a person' using errcode = '22023';
  end if;
  -- Le verrou d'abord : les nœuds que la personne possède ne changent ni de propriétaire ni de place
  -- avant la fin de la transaction. Un nœud rangé dessous entre-temps reste possible : la suppression
  -- l'épargne, et la clé refuse.
  perform 1 from platform.nodes s where s.owner_user_id = p_user order by s.id for no key update;
  -- Fiche D19, option A : le privé part avec la personne, pas ce que d'autres possèdent dessous. Un
  -- nœud d'équipe déplacé dans un espace personnel garde son propriétaire (H71) : il le reste ici.
  -- Cette lecture ne sert qu'à nommer les chemins : le refus tient à la clé.
  select string_agg(distinct o.slug || ':' || n.path, ', ' order by o.slug || ':' || n.path)
    into v_others
    from platform.nodes s
    join platform.nodes n on n.org_id = s.org_id and n.lpath operator(extensions.<@) s.lpath
    join platform.orgs o on o.id = n.org_id
   where s.owner_user_id = p_user
     and n.owner_kind is not null
     and n.owner_user_id is distinct from p_user;
  if v_others is not null then
    raise exception 'forget_user: nodes of other owners lie under the nodes of this person, move them first: %', v_others
      using errcode = '23503';
  end if;
  -- Ne partent que les nœuds dont la personne est la propriétaire effective : ni un nœud d'un autre
  -- propriétaire explicite, ni ce qui est dessous. Un tel nœud présent à la fin de l'instruction, même
  -- rangé après la lecture, garde son parent : `nodes_parent_id_fkey` refuse (23503). La condition sur
  -- `n` lui-même se relit sur sa dernière version quand une autre transaction l'a changé entre-temps.
  -- Les organisations des nœuds supprimés, rendues par la suppression même (E01-S13).
  with gone as (
    delete from platform.nodes n
     using platform.nodes s
     where s.owner_user_id = p_user
       and n.org_id = s.org_id
       and n.lpath operator(extensions.<@) s.lpath
       and (n.owner_kind is null or n.owner_user_id is not distinct from p_user)
       and not exists (select 1 from platform.nodes x
                        where x.org_id = s.org_id
                          and x.lpath operator(extensions.<@) s.lpath
                          and n.lpath operator(extensions.<@) x.lpath
                          and x.owner_kind is not null
                          and x.owner_user_id is distinct from p_user)
    returning n.org_id
  )
  select array_agg(distinct gone.org_id) into v_orgs from gone;
  -- ses mots aussi : le lexique de ces organisations, reconstruit depuis ce qui reste (E01-S13)
  perform platform.lexicon_rebuild(o.id) from unnest(v_orgs) as o(id);
  -- autrefois en cascade
  delete from platform.members where user_id = p_user;
  delete from platform.team_members where user_id = p_user;
  delete from platform.access_rules where subject_user_id = p_user;
  delete from platform.accounts where owner_user_id = p_user;
  -- les envois partis de ses comptes hébergés, quel qu'en soit l'expéditeur ; et les siens depuis le compte d'un autre : ceux
  -- que les plafonds de ce compte lisent encore (vingt-quatre heures) restent sans elle, sans destinataire ni message
  delete from platform.connector_sends where coalesce(holder_user_id, user_id) = p_user or (user_id = p_user and reserved_at <= pg_catalog.now() - interval '24 hours');
  update platform.connector_sends set user_id = null, target_ciphertext = null, message_ciphertext = null where user_id = p_user;
  delete from platform.ctx where user_id = p_user;
  delete from platform.platform_grants where user_id = p_user;
  delete from platform.platform_staff where user_id = p_user;
  -- la trace de son passage dans l'équipe plateforme, que le déclencheur vient d'écrire
  delete from platform.former_platform_staff where user_id = p_user;
  -- ses correspondances chez les émetteurs (E01-S11)
  delete from platform.identities where user_id = p_user;
  -- autrefois `set null`
  update platform.teams set lead_user_id = null where lead_user_id = p_user;
  update platform.journal set user_id = null where user_id = p_user;
  update platform.invitations set invited_by = null where invited_by = p_user;
  update platform.invitations set accepted_by = null where accepted_by = p_user;
  update platform.nodes set created_by = null where created_by = p_user;
  update platform.nodes set updated_by = null where updated_by = p_user;
  update platform.access_rules set created_by = null where created_by = p_user;
  update platform.platform_staff set added_by = null where added_by = p_user;
  update platform.platform_grants set granted_by = null where granted_by = p_user;
  update platform.platform_grants set revoked_by = null where revoked_by = p_user;
  update platform.admin_journal set user_id = null where user_id = p_user;
  update platform.node_drafts set created_by = null where created_by = p_user;
  update platform.node_drafts set updated_by = null where updated_by = p_user;
  update platform.blocks set claimed_by_user = null where claimed_by_user = p_user;
  update platform.blocks set created_by = null where created_by = p_user;
  update platform.blocks set updated_by = null where updated_by = p_user;
  update platform.node_versions set author = null where author = p_user;
  update platform.node_aliases set created_by = null where created_by = p_user;
  update platform.feedback set user_id = null where user_id = p_user;
  update platform.feedback set handled_by = null where handled_by = p_user;
  update platform.connector_activations set activated_by = null where activated_by = p_user;
  -- qui a fermé un connecteur (écran Connecteurs, lot 2)
  update platform.connector_activations set closed_by = null where closed_by = p_user;
  update platform.sim_outbox set created_by = null where created_by = p_user;
  update platform.sim_outbox set sent_by = null where sent_by = p_user;
  -- l'auteur d'un lien public (E05-S10, ADR-013)
  update platform.node_shares set created_by = null where created_by = p_user;
  -- l'auteur d'un fichier joint (E10-S02)
  update platform.files set created_by = null where created_by = p_user;
  -- ses tickets de dépôt par lien (E10-S02 lot f, ADR-018)
  delete from platform.upload_tickets where user_id = p_user;
  -- ses exclusions (entrée sans invitation) : aucune ligne nominative ne reste ; l'auteur d'une exclusion s'efface
  delete from platform.member_exclusions where user_id = p_user;
  update platform.member_exclusions set excluded_by = null where excluded_by = p_user;
  -- ses commentaires et ses fils (commentaires d'une page) restent, sans elle ; elle sort des mentions
  update platform.comments set author = null where author = p_user;
  update platform.comments set mentions = array_remove(mentions, p_user) where p_user = any(mentions);
  update platform.comment_threads set created_by = null where created_by = p_user;
  update platform.comment_threads set resolved_by = null where resolved_by = p_user;
  -- le journal des partages (partage des comptes) : en dernier, après les règles retirées plus haut, que le
  -- déclencheur y a écrites ; la personne n'y reste ni comme auteur ni comme sujet, la ligne garde le geste
  update platform.account_share_events set actor_user_id = null where actor_user_id = p_user;
  update platform.account_share_events set subject_id = null where subject_kind = 'user' and subject_id = p_user;
  -- et de la trace gardée après un compte supprimé ; la personne qui le tenait y reste, comme dans son accord
  update platform.account_share_proofs set actor_user_id = null where actor_user_id = p_user;
  update platform.account_share_proofs set subject_id = null where subject_kind = 'user' and subject_id = p_user;
  -- ses sièges désignés sur un connecteur (sièges des connecteurs), partis déjà avec ses lignes `members` ; qui a désigné
  -- une personne s'efface
  delete from platform.connector_seats where user_id = p_user;
  update platform.connector_seats set assigned_by = null where assigned_by = p_user;
  -- le grand livre de la clé de l'hôte : les quantités restent, sans la personne
  update platform.usage_ledger set user_id = null where user_id = p_user;
  -- qui a ajouté un compte de connecteur : le compte reste, sans elle
  update platform.accounts set created_by = null where created_by = p_user;
  -- ses autorisations à révoquer (application OAuth d'une organisation) : la commande d'oubli les révoque avant
  delete from platform.pending_revocations where user_id = p_user;
end;
$$;

REVOKE ALL ON FUNCTION platform.forget_user(p_user uuid) FROM PUBLIC;

-- ROLLBACK: (jamais exécuté depuis le paquet ; les autorisations encore à révoquer se perdent : les révoquer avant)
--   create or replace function platform.forget_user(uuid) : le corps de 20261229170900 ;
--   drop function platform.settle_revocation(uuid, boolean) ; drop function platform.open_revocation(uuid) ;
--   drop function platform.due_revocations(integer) ; drop function platform.empty_closed_account(uuid, uuid, text) ;
--   drop function platform.opened_accounts(uuid, text, boolean) ; drop function platform.application_holders(uuid) ;
--   create or replace function platform.forget_provider_grant(uuid, text) : le corps de 20261229170900 ;
--   drop function platform.account_disconnection(uuid), puis sa création au corps de 20261229170900 ;
--   drop function platform.provider_grant_held(text, uuid) ; drop function platform.email_in_domains(text, text[]) ;
--   drop table platform.pending_revocations ;
--   delete from platform.connector_consents where application_id is not null ;
--   alter table platform.connector_consents drop constraint connector_consents_private_check, drop column application_id,
--     add constraint connector_consents_private_check : celle de 20261222165359 ;
--   alter table platform.accounts drop column application_id ;
--   drop table platform.connector_openings ; drop table platform.org_oauth_applications.
