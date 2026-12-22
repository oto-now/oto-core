-- Version 3.5.0 du paquet (un seul fichier de migration par version publiée, database-patterns.md § Règles) :
-- les 3 migrations ajoutées depuis la version précédente, réunies au contenu identique, dans l'ordre
-- de leurs horodatages, chacune précédée d'une bannière qui nomme son fichier d'origine. Aucune ligne des parties
-- n'est changée ; une seule est ajoutée, le plafond d'attente ci-dessous.

-- Au-delà de 5 s d'attente d'un verrou (`files`, `orgs`, `private_connectors`, `connector_consents`), la migration échoue
-- sans rien écrire, plutôt qu'attendre derrière une longue transaction en bloquant les autres ; elle se relance. Pour cette
-- transaction seule : la CLI applique chaque fichier dans la sienne.
SET LOCAL lock_timeout = '5s';

-- ====================================================================================================
-- Partie 1 sur 3 : écrite en 20261222142041_platform_taille_du_texte.sql.
-- ====================================================================================================

-- Migration : platform_taille_du_texte
-- Description : la taille du texte des pages, choisie par la personne dans Profil (`text_size` : `small`, `large`,
-- `larger` ; absente, la taille standard), appliquée au corps des documents par la coque (`TEXT_SIZES` de
-- `schemas/profile.ts`). `update_my_profile` re-versionnée avec sa signature : elle admet la clé `text_size`, bornée à
-- ces trois valeurs ; une chaîne vide la retire, comme pour les autres clés. Rien d'autre ne change dans son corps,
-- recopié de `20261207120000_platform_teinte_prune.sql`.
-- Additive au sens de FR-INST-04 : une fonction re-versionnée avec sa signature (ses privilèges restent, redits
-- ci-dessous), aucune table ni colonne, aucune ligne réécrite, tout dans `platform`. Portable : Supabase comme Postgres nu.

create or replace function platform.update_my_profile(p_org uuid, p_patch jsonb) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_uid uuid := (select auth.uid());
  v_limits constant jsonb := '{"name": 80, "first_name": 80, "last_name": 80, "language": 2, "theme": 9, "text_size": 6}';
  v_themes constant text[] := array['manuscrit', 'ardoise', 'grenat', 'brique', 'foret', 'lagune', 'cobalt', 'violet', 'prune'];
  v_text_sizes constant text[] := array['small', 'large', 'larger'];
  v_profile jsonb;
  v_key text;
  v_value jsonb;
  v_text text;
  v_name text;
begin
  if v_uid is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  select m.profile into v_profile from platform.members m
   where m.org_id = p_org and m.user_id = v_uid for update;
  if v_profile is null then
    raise exception 'not a member of this organization' using errcode = '42501';
  end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'the patch must be an object' using errcode = '22023';
  end if;
  for v_key, v_value in select e.key, e.value from jsonb_each(p_patch) e loop
    if not (v_limits ? v_key) then
      raise exception 'unknown profile field %; fields: name, first_name, last_name, language, theme, text_size', v_key
        using errcode = '22023';
    end if;
    if jsonb_typeof(v_value) <> 'string' then
      raise exception '% must be a string', v_key using errcode = '22023';
    end if;
    v_text := btrim(v_value #>> '{}');
    if v_text = '' then
      v_profile := v_profile - v_key;
    elsif char_length(v_text) > (v_limits ->> v_key)::int then
      raise exception '% holds % characters at most', v_key, v_limits ->> v_key using errcode = '22023';
    elsif v_key = 'language' and v_text not in ('fr', 'en') then
      raise exception 'language must be fr or en' using errcode = '22023';
    elsif v_key = 'theme' and not (v_text = any (v_themes)) then
      raise exception 'theme must be one of %', array_to_string(v_themes, ', ') using errcode = '22023';
    elsif v_key = 'text_size' and not (v_text = any (v_text_sizes)) then
      raise exception 'text_size must be one of %', array_to_string(v_text_sizes, ', ') using errcode = '22023';
    else
      v_profile := jsonb_set(v_profile, array[v_key], to_jsonb(v_text));
    end if;
  end loop;
  -- Le prénom ou le nom écrit recompose le nom affiché, après le `name` que le même patch porterait.
  if p_patch ? 'first_name' or p_patch ? 'last_name' then
    v_name := concat_ws(' ', v_profile ->> 'first_name', v_profile ->> 'last_name');
    if v_name = '' then
      v_profile := v_profile - 'name';
    else
      v_profile := jsonb_set(v_profile, '{name}', to_jsonb(v_name));
    end if;
  end if;
  update platform.members set profile = v_profile where org_id = p_org and user_id = v_uid;
  return v_profile;
end;
$$;

revoke all on function platform.update_my_profile(p_org uuid, p_patch jsonb) from public;
grant all on function platform.update_my_profile(p_org uuid, p_patch jsonb) to authenticated;

-- ROLLBACK:
-- le corps d'`update_my_profile` de `20261207120000_platform_teinte_prune.sql` (sans `text_size`), par
--   `create or replace function` ; ses privilèges ne changent pas. Une clé `text_size` déjà écrite reste dans
--   `members.profile`, ignorée par un paquet qui ne la connaît pas.

-- ====================================================================================================
-- Partie 2 sur 3 : écrite en 20261222144556_platform_file_de_suppressions.sql.
-- ====================================================================================================

-- La file des objets à retirer du stockage (fichiers et stockage, § Durée de vie, duplication, purge). La ligne d'un
-- fichier part en base, puis son objet, après la validation : un stockage qui refuse, ou un processus arrêté entre les
-- deux, laissait l'objet sans rien qui le retrouve. Un déclencheur inscrit chaque ligne supprimée, quel que soit le chemin
-- (service, purge, cascade d'une page ou d'une organisation, SQL), dans la transaction qui la supprime : annulée, elle
-- n'inscrit rien. `oto-platform transit purge` vide la file, sur la connexion d'administration : l'objet, puis son
-- entrée ; un objet refusé garde la sienne et se reprend à la passe suivante. La requête qui a supprimé la ligne tente
-- encore l'objet aussitôt (`removeObjects`) et laisse l'entrée : supprimer un objet absent réussit.
-- Additive : le paquet de la version précédente marche avec, sans vider la file. Un seul bloc ROLLBACK en fin de fichier.

-- 1. La table. Aucune clé vers `orgs` ni `files` : une entrée survit à l'organisation supprimée en SQL. Aucune personne.
CREATE TABLE platform.file_removals (
    file_id uuid NOT NULL,
    org_id uuid NOT NULL,
    queued_at timestamp with time zone DEFAULT now() NOT NULL
);

COMMENT ON TABLE platform.file_removals IS 'Objets du stockage à retirer : un par ligne `files` supprimée, sous la clé `<org_id>/<file_id>`. Inscrits par un déclencheur, retirés par `oto-platform transit purge` une fois l''objet parti.';

ALTER TABLE ONLY platform.file_removals
    ADD CONSTRAINT file_removals_pkey PRIMARY KEY (file_id);

-- Les entrées d'une organisation que l'hôte supprime (`org delete`).
CREATE INDEX idx_file_removals_org_id ON platform.file_removals USING btree (org_id);

ALTER TABLE platform.file_removals ENABLE ROW LEVEL SECURITY;

-- 2. Une lecture fermée, comme celle du grand livre (`usage_ledger_select_none`) : une session n'y voit aucune ligne et
--    n'y écrit pas ; seuls le déclencheur et la connexion d'administration la touchent.
DROP POLICY IF EXISTS file_removals_select_none ON platform.file_removals;
CREATE POLICY file_removals_select_none ON platform.file_removals FOR SELECT TO authenticated USING (false);

REVOKE ALL ON TABLE platform.file_removals FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.file_removals TO authenticated;

-- 3. Le déclencheur. `security definer` : la session qui supprime la ligne n'a aucun droit d'écrire la file.
CREATE FUNCTION platform.files_queue_removal() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  insert into platform.file_removals (file_id, org_id) values (old.id, old.org_id)
  on conflict (file_id) do nothing;
  return old;
end
$$;

REVOKE ALL ON FUNCTION platform.files_queue_removal() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS files_queue_removal ON platform.files;
CREATE TRIGGER files_queue_removal AFTER DELETE ON platform.files FOR EACH ROW EXECUTE FUNCTION platform.files_queue_removal();

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente)
--   drop trigger files_queue_removal on platform.files ; drop function platform.files_queue_removal() ;
--   drop table platform.file_removals (les objets encore en file restent dans le stockage : lancer `transit purge` avant).

-- ====================================================================================================
-- Partie 3 sur 3 : écrite en 20261222150000_platform_application_oauth_d_un_connecteur_prive.sql.
-- ====================================================================================================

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
