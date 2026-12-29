-- Une demande de branchement d'un compte hébergé par un tiers (connecteurs et comptes, § Compte de l'hôte et compte
-- rattaché) se ferme après cinq retours refusés : la personne la recommence.
-- 1. `hosted_link_requests.return_count` : les retours pris sur la demande, sauf ceux rendus.
-- 2. `take_hosted_return(demande)`, `security definer`, accordée au rôle du serveur seul, appelée au retour avant tout
--    appel au tiers : compte ce retour, dans sa propre transaction, et rend `null` ; sinon le refus : `not_found` (demande
--    qui n'est pas à l'appelant, ou consommée), `expired` (échue, ou qui a déjà cinq retours). Deux retours simultanés se comptent l'un après l'autre (verrou de ligne).
-- 3. `settle_hosted_return(demande, refusé)`, de même : refusé, la demande qui a ses cinq retours échoit aussitôt ; sinon
--    (panne du tiers, connecteur fermé, limite), le retour est rendu.
-- Additive, aucune ligne réécrite : le paquet précédent marche avec ; le paquet sans elle échoue à tout retour.

ALTER TABLE platform.hosted_link_requests
    ADD COLUMN return_count integer DEFAULT 0 NOT NULL,
    ADD CONSTRAINT hosted_link_requests_return_count_check CHECK ((return_count >= 0) AND (return_count <= 5));

CREATE FUNCTION platform.take_hosted_return(p_request uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update platform.hosted_link_requests r set return_count = r.return_count + 1
   where r.id = p_request and r.user_id = (select auth.uid()) and r.org_id in (select platform.member_orgs())
     and r.consumed_at is null and r.expires_at > now() and r.return_count < 5;
  if found then
    return null;
  end if;
  if exists (select 1 from platform.hosted_link_requests r
              where r.id = p_request and r.user_id = (select auth.uid()) and r.org_id in (select platform.member_orgs())
                and r.consumed_at is null) then
    return 'expired';
  end if;
  return 'not_found';
end
$$;

REVOKE ALL ON FUNCTION platform.take_hosted_return(p_request uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.take_hosted_return(p_request uuid) TO platform_server;

CREATE FUNCTION platform.settle_hosted_return(p_request uuid, p_refused boolean) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  update platform.hosted_link_requests r
     set return_count = case when p_refused then r.return_count else greatest(r.return_count - 1, 0) end,
         expires_at = case when p_refused and r.return_count >= 5 then least(r.expires_at, now()) else r.expires_at end
   where r.id = p_request and r.user_id = (select auth.uid()) and r.org_id in (select platform.member_orgs())
     and r.consumed_at is null
$$;

REVOKE ALL ON FUNCTION platform.settle_hosted_return(p_request uuid, p_refused boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.settle_hosted_return(p_request uuid, p_refused boolean) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne les appelle pas)
--   drop function platform.settle_hosted_return(uuid, boolean);
--   drop function platform.take_hosted_return(uuid);
--   alter table platform.hosted_link_requests drop column return_count.
