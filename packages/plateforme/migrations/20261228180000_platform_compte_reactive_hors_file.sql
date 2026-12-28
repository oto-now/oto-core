-- Un compte relié chez un tiers et réactivé sort de la file des identifiants à supprimer chez le tiers (connecteurs et
-- comptes, § Sièges désignés), comme un compte relié de nouveau (`link_hosted_account`).
-- 1. `keep_hosted_account(compte)`, `security definer`, accordée au rôle du serveur seul, appelée par le service dans la
--    transaction qui réactive le compte, avant de l'écrire : sous le verrou de l'identifiant (7601,
--    `connecteur/identifiant`, celui de `link_hosted_account` et de `queue_hosted_releases`, pris avant la ligne du
--    compte comme par elles), l'identifiant sort de `hosted_releases` si le compte, relu sous le verrou, le porte encore. Rien pour un compte jamais relié, hors de portée de
--    l'appelant, ou dont la personne n'est plus membre de l'organisation : son identifiant reste libéré.
-- 2. Reprise unique : les identifiants en file qu'un compte en usage porte (réactivés avant ce fichier) en sortent.
-- Additive ; le paquet sans elle échoue à la réactivation d'un compte.

CREATE FUNCTION platform.keep_hosted_account(p_account uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_connector text;
  v_linked text;
begin
  select a.connector, a.linked_id into v_connector, v_linked from platform.accounts a
   where a.id = p_account and a.linked_id is not null and a.org_id in (select platform.member_orgs())
     and (a.owner_kind <> 'user'
          or exists (select 1 from platform.members m where m.org_id = a.org_id and m.user_id = a.owner_user_id));
  if not found then
    return;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(7601, pg_catalog.hashtext(v_connector || '/' || v_linked));
  -- Relu sous le verrou : le compte porte encore cet identifiant.
  delete from platform.hosted_releases h
   where h.connector = v_connector and h.linked_id = v_linked
     and exists (select 1 from platform.accounts a where a.id = p_account and a.connector = v_connector and a.linked_id = v_linked);
end
$$;

REVOKE ALL ON FUNCTION platform.keep_hosted_account(p_account uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.keep_hosted_account(p_account uuid) TO platform_server;

-- La reprise, une fois, à l'application.
DELETE FROM platform.hosted_releases h
 WHERE NOT EXISTS (SELECT 1 FROM platform.hosted_ids_released(h.connector, ARRAY[h.linked_id]));

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne l'appelle pas)
--   drop function platform.keep_hosted_account(uuid).
