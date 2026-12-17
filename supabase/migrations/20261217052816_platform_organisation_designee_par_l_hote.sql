-- L'organisation désignée par l'hôte (identité et connexion, § Organisation et appartenance) : un hôte qui sert plusieurs
-- organisations sur une même adresse désigne celle d'une requête par son slug, jamais par une adresse, et donne
-- lui-même l'origine des liens. Additif : une fonction de lecture par slug, sur le modèle d'`org_by_host`, et le retour
-- commun des consentements qui admet une origine commune. Aucune table, colonne, policy ni index. Un seul bloc ROLLBACK
-- en fin de fichier.

-- 1. L'organisation d'un slug, pour les portes qui la lisent avant toute appartenance : l'entrée sans invitation, le
--    refus `not_member` qui la nomme, les liens publics et le dépôt par lien, servis sans session. Les mêmes colonnes
--    qu'`org_by_host`, aucune donnée d'une personne ; exécutable par `anon` et `authenticated`, comme elle. Un slug
--    inconnu ou nul : aucune ligne.
CREATE FUNCTION platform.org_by_slug(p_slug text) RETURNS TABLE(id uuid, slug text, name text, prefix text, brand jsonb, domains text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select o.id, o.slug, o.name, o.prefix, o.brand, o.settings ->> 'domains'
    from platform.orgs o
   where o.slug = p_slug
$$;

REVOKE ALL ON FUNCTION platform.org_by_slug(p_slug text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.org_by_slug(p_slug text) TO anon;
GRANT EXECUTE ON FUNCTION platform.org_by_slug(p_slug text) TO authenticated;

-- 2. Le retour commun d'un consentement rend aussi l'origine retenue quand son hôte n'est l'adresse d'aucune
--    organisation : l'origine commune que l'hôte donne pour une organisation sans adresse propre. Elle n'est écrite que
--    par `platform_server` (le paquet, d'après l'adresse qui a désigné l'organisation ou les liens que l'hôte donne),
--    au format de `connector_consents_origin_check`. Une origine dont l'hôte est l'adresse d'une autre organisation que
--    celle de la demande reste refusée : un consentement ne repart jamais vers une autre organisation. Même signature,
--    mêmes privilèges, redits.
CREATE OR REPLACE FUNCTION platform.connector_consent_origin(p_state_hash text) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
  select c.origin
    from platform.connector_consents c
   where c.state_hash = p_state_hash
     and c.expires_at > now()
     and not exists (
       select 1
         from platform.org_domains d
        where d.host = substring(c.origin from '^https?://([a-z0-9.-]+)(?::[0-9]{1,5})?$')
          and d.org_id <> c.org_id)
$_$;

REVOKE ALL ON FUNCTION platform.connector_consent_origin(p_state_hash text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.connector_consent_origin(p_state_hash text) TO anon;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   create or replace function platform.connector_consent_origin(p_state_hash text) : le corps de
--     20261210073911_platform_retour_commun_du_consentement.sql ;
--   drop function platform.org_by_slug(text).
