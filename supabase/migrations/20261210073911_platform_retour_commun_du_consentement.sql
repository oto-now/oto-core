-- Le retour commun du consentement d'une personne (connecteurs et comptes, § Consentement d'une personne) : un hôte dont
-- chaque organisation a son adresse déclare chez le tiers une seule adresse de retour, sous son origine commune, d'où
-- le navigateur repart vers l'adresse de l'organisation d'où le consentement est parti. Additif : la demande retient
-- cette origine, et une fonction la rend, sans session, pour l'empreinte d'un `state` en cours. Aucune colonne de
-- personne. Un seul bloc ROLLBACK en fin de fichier.

-- 1. L'origine de confiance de l'organisation d'où part le consentement (`https://acme.example.com`), celle de l'hôte qui
--    a résolu l'identité au départ ; nulle sans elle, et pour une demande posée avant cette migration. Jamais tirée du
--    retour. `https`, un nom d'hôte et un port facultatif ; `http` sur le poste local seul.
ALTER TABLE platform.connector_consents ADD COLUMN origin text;

ALTER TABLE platform.connector_consents ADD CONSTRAINT connector_consents_origin_check CHECK (((char_length(origin) <= 300) AND ((origin ~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?$'::text) OR (origin ~ '^http://(localhost|[a-z0-9.-]+\.localhost|127\.0\.0\.1)(:[0-9]{1,5})?$'::text))));

GRANT INSERT(origin) ON TABLE platform.connector_consents TO platform_server;

-- 2. Le retour commun (`GET connector-consent/return`) arrive sans session, à une origine qui ne sert aucune
--    organisation : il lit l'origine retenue de la demande en cours dont il tient l'empreinte du `state`, et rien
--    d'autre ; il ne la consomme pas (le retour à l'adresse de l'organisation, sous la session de la personne, la
--    consomme). L'origine n'est rendue que si son hôte est une adresse de l'organisation de la demande (`org_domains`).
--    Exécutable par `anon` seul, comme `org_by_host` ; aucune demande, une demande échue, sans origine ou d'un hôte hors
--    de son organisation : null.
CREATE FUNCTION platform.connector_consent_origin(p_state_hash text) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
  select c.origin
    from platform.connector_consents c
    join platform.org_domains d
      on d.org_id = c.org_id
     and d.host = substring(c.origin from '^https?://([a-z0-9.-]+)(?::[0-9]{1,5})?$')
   where c.state_hash = p_state_hash
     and c.expires_at > now()
$_$;

REVOKE ALL ON FUNCTION platform.connector_consent_origin(p_state_hash text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.connector_consent_origin(p_state_hash text) TO anon;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop function platform.connector_consent_origin(text) ;
--   revoke insert(origin) on platform.connector_consents from platform_server ;
--   alter table platform.connector_consents drop constraint connector_consents_origin_check, drop column origin.
