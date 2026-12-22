-- L'application OAuth d'un connecteur privé (connecteurs privés, § Consentement d'une personne) : un connecteur privé
-- `oauth2_user` consent sous l'application que l'organisation a créée chez le tiers, saisie par un de ses administrateurs
-- à l'écran Connecteurs. Trois ajouts, aucune ligne réécrite, aucune colonne de personne (le journal nomme l'auteur).
-- 1. `private_connector_applications` : une application par connecteur, son secret chiffré par le coffre, et la liaison
--    pour laquelle elle a été saisie (mode et origine de chaque rôle) ; le service ne l'envoie jamais ailleurs.
-- 2. `connector_consents` retient la liaison et le client du départ : au retour, un code ne s'échange qu'avec eux. Le
--    droit de lecture de la table passe de la table entière à ses colonnes, sans ces deux-là, que le serveur seul lit.
-- 3. Le retour commun exige la clé du connecteur privé de la demande : chaque connecteur privé a son adresse de retour,
--    jamais celle des connecteurs de l'instance (RFC 9700, § 4.4 : confusion de serveurs d'autorisation).
-- Le paquet sans elle échoue sur l'application et le consentement d'un connecteur privé. Rien à relancer avant. Un seul
-- bloc ROLLBACK en fin de fichier.

-- 1. L'application d'un connecteur privé.
CREATE TABLE platform.private_connector_applications (
    private_connector_id uuid NOT NULL,
    org_id uuid NOT NULL,
    client_id text NOT NULL,
    client_secret_ciphertext text NOT NULL,
    secret_origin text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT private_connector_applications_client_id_check CHECK (((char_length(client_id) >= 1) AND (char_length(client_id) <= 500))),
    CONSTRAINT private_connector_applications_ciphertext_check CHECK ((client_secret_ciphertext ~~ 'v2:%'::text)),
    CONSTRAINT private_connector_applications_secret_origin_check CHECK ((secret_origin ~ '^oauth2_user token=https://[^ ]+ authorize=https://[^ ]+ api=https://[^ ]+( identity=https://[^ ]+)?$'::text))
);

COMMENT ON TABLE platform.private_connector_applications IS 'Application OAuth d''un connecteur privé (connecteurs privés) : client, secret chiffré, liaison pour laquelle elle a été saisie. Client et secret lus et écrits sous le rôle du serveur seul.';

ALTER TABLE ONLY platform.private_connector_applications
    ADD CONSTRAINT private_connector_applications_pkey PRIMARY KEY (private_connector_id);

-- Une application reste dans l'organisation de son connecteur, comme une version.
ALTER TABLE ONLY platform.private_connector_applications
    ADD CONSTRAINT private_connector_applications_connector_fkey FOREIGN KEY (private_connector_id, org_id) REFERENCES platform.private_connectors(id, org_id) ON DELETE CASCADE;

ALTER TABLE ONLY platform.private_connector_applications
    ADD CONSTRAINT private_connector_applications_org_id_fkey FOREIGN KEY (org_id) REFERENCES platform.orgs(id) ON DELETE CASCADE;

CREATE INDEX idx_private_connector_applications_org_id ON platform.private_connector_applications USING btree (org_id);

DROP TRIGGER IF EXISTS set_updated_at ON platform.private_connector_applications;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON platform.private_connector_applications FOR EACH ROW EXECUTE FUNCTION platform.set_updated_at();

ALTER TABLE platform.private_connector_applications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS private_connector_applications_select_member ON platform.private_connector_applications;
CREATE POLICY private_connector_applications_select_member ON platform.private_connector_applications FOR SELECT TO authenticated USING ((org_id IN ( SELECT platform.member_orgs() AS member_orgs)));

DROP POLICY IF EXISTS private_connector_applications_insert_admin ON platform.private_connector_applications;
CREATE POLICY private_connector_applications_insert_admin ON platform.private_connector_applications FOR INSERT TO platform_server WITH CHECK (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.is_org_admin(org_id)));

DROP POLICY IF EXISTS private_connector_applications_update_admin ON platform.private_connector_applications;
CREATE POLICY private_connector_applications_update_admin ON platform.private_connector_applications FOR UPDATE TO platform_server USING (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.is_org_admin(org_id))) WITH CHECK (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.is_org_admin(org_id)));

-- L'équipe plateforme retire un connecteur privé, et son application avec lui, sous la règle qui lui laisse écrire
-- `private_connectors` (`is_staff()`) : sans elle, le retrait laisserait l'application sans le dire.
DROP POLICY IF EXISTS private_connector_applications_delete_admin ON platform.private_connector_applications;
CREATE POLICY private_connector_applications_delete_admin ON platform.private_connector_applications FOR DELETE TO platform_server USING (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND (platform.is_org_admin(org_id) OR platform.is_staff())));

-- Sous un jeton de personne, l'état seul (posée, pour quelle liaison, quand) : ni le client ni le chiffré. Le serveur les
-- lit pour tout membre, qui consent et renouvelle ; il ne rend le client qu'à un administrateur, le secret à personne.
GRANT SELECT(private_connector_id, org_id, secret_origin, updated_at) ON TABLE platform.private_connector_applications TO authenticated;
GRANT SELECT(client_id, client_secret_ciphertext) ON TABLE platform.private_connector_applications TO platform_server;
GRANT INSERT(private_connector_id, org_id, client_id, client_secret_ciphertext, secret_origin) ON TABLE platform.private_connector_applications TO platform_server;
GRANT UPDATE(client_id, client_secret_ciphertext, secret_origin) ON TABLE platform.private_connector_applications TO platform_server;
GRANT DELETE ON TABLE platform.private_connector_applications TO platform_server;

-- 2. Ce que le départ d'un consentement à un connecteur privé retient : la liaison servie et le client envoyé au tiers,
--    toujours présents pour lui, nuls pour un connecteur de l'instance et l'API de l'hôte. Écrits sous le rôle du serveur,
--    comme `origin`, et lus par lui seul : un droit de lecture sur la table entière les ouvrirait à toute session, et la
--    politique laisse lire à tout membre les demandes échues des autres.
ALTER TABLE platform.connector_consents ADD COLUMN secret_origin text;
ALTER TABLE platform.connector_consents ADD COLUMN client_id text;

ALTER TABLE platform.connector_consents ADD CONSTRAINT connector_consents_private_check CHECK ((((secret_origin IS NULL) = (client_id IS NULL)) AND ((connector ~ '^custom_[0-9a-f]{8}$'::text) = (secret_origin IS NOT NULL))));

REVOKE SELECT ON TABLE platform.connector_consents FROM authenticated;
GRANT SELECT(state_hash, org_id, user_id, connector, access, return_to, origin, expires_at, created_at) ON TABLE platform.connector_consents TO authenticated;
GRANT SELECT(secret_origin, client_id), INSERT(secret_origin, client_id) ON TABLE platform.connector_consents TO platform_server;

-- 3. Le retour commun, avec la clé que porte son adresse (`GET connector-consent/private-return/<clé>`) : l'origine retenue de la
--    demande, seulement si la demande est celle de ce connecteur privé ; sans clé (`p_private_key` nul), seulement si elle
--    n'est celle d'aucun connecteur privé. Le reste au corps de 20261217105132 (partie de `connector_consent_origin`).
CREATE FUNCTION platform.connector_consent_origin(p_state_hash text, p_private_key text) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
  select c.origin
    from platform.connector_consents c
   where c.state_hash = p_state_hash
     and c.expires_at > now()
     and case when c.connector ~ '^custom_[0-9a-f]{8}$' then c.connector = p_private_key else p_private_key is null end
     and not exists (
       select 1
         from platform.org_domains d
        where d.host = substring(c.origin from '^https?://([a-z0-9.-]+)(?::[0-9]{1,5})?$')
          and d.org_id <> c.org_id)
$_$;

REVOKE ALL ON FUNCTION platform.connector_consent_origin(p_state_hash text, p_private_key text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.connector_consent_origin(p_state_hash text, p_private_key text) TO anon;

-- L'ancienne signature, lue par le paquet précédent, est celle d'une adresse sans clé : elle ne rend plus rien pour un
-- connecteur privé.
CREATE OR REPLACE FUNCTION platform.connector_consent_origin(p_state_hash text) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
  select platform.connector_consent_origin(p_state_hash, null)
$_$;

REVOKE ALL ON FUNCTION platform.connector_consent_origin(p_state_hash text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.connector_consent_origin(p_state_hash text) TO anon;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   create or replace function platform.connector_consent_origin(p_state_hash text) : le corps de 20261217105132 ;
--   drop function platform.connector_consent_origin(text, text) ;
--   alter table platform.connector_consents drop constraint connector_consents_private_check, drop column client_id,
--     drop column secret_origin ; grant select on platform.connector_consents to authenticated ;
--   drop table platform.private_connector_applications.
