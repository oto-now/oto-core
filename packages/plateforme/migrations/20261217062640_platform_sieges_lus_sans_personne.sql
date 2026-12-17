-- Le décompte des sièges et la file des identifiants libérés, pour le serveur de l'hôte sans personne connectée
-- (connecteurs et comptes, § Sièges désignés) : une tâche planifiée ou un webhook de paiement facture les sièges d'une
-- organisation (`hostSeatsUsage`), puis supprime chez le tiers les identifiants qu'aucun compte n'utilise plus et les
-- sort de la file (`pendingHostedReleases`, `settleHostedRelease`). Sans personne, la RLS ne montre au rôle du serveur
-- aucune ligne de `connector_seats` ni d'`accounts`, et rien ne lui accorde la suppression dans `hosted_releases` : les
-- trois passent par des fonctions accordées au rôle du serveur seul, en session sans personne (`withRunnerSession` ; une
-- transaction qui porte une personne lève 42501, comme `preview_host_seats`).
-- 1. `host_seats_usage(organisation, connecteur)`, en lecture (`stable`) : les personnes désignées (`used`) et les comptes
--    du connecteur branchés dans l'organisation (`linked` : actifs et reliés chez le tiers), comptés comme
--    `orgLimitsView` (`hostSeatCounts`, `billableAccount`). Une organisation inconnue lève P0002.
-- 2. `pending_hosted_releases(connecteur)`, en lecture (`stable`) : les identifiants en attente dans `hosted_releases`
--    qu'aucun compte en usage de ce connecteur ne porte, dans aucune organisation (`hosted_ids_released`), rangés par date
--    de mise en attente puis identifiant. Un identifiant resté en file mais de nouveau en usage (un compte désactivé
--    puis réactivé, `enableAccount`) n'y paraît pas : l'hôte ne le supprime pas chez le tiers. Aucun verrou : un
--    instantané.
-- 3. `settle_hosted_release(connecteur, identifiant)`, appelée par l'hôte après la suppression chez le tiers : sous le
--    verrou de l'identifiant (7601, `connecteur/identifiant`, celui de `link_hosted_account` et de
--    `queue_hosted_releases`), l'identifiant sort de la file s'il est toujours libéré ; rend vrai s'il en est sorti, faux
--    s'il n'y était plus (relié de nouveau, déjà soldé) ou s'il sert de nouveau (la ligne reste alors en file, cachée par
--    le point 2 tant qu'il sert).
-- Additive : aucune ligne réécrite ; le paquet sans elle échoue sur `hostSeatsUsage`, `pendingHostedReleases` et
-- `settleHostedRelease` seuls.

CREATE FUNCTION platform.host_seats_usage(p_org uuid, p_connector text) RETURNS TABLE(used integer, linked integer)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  -- La session du serveur sans personne seule (`withRunnerSession`), comme `preview_host_seats` : `platform_server` sert
  -- aussi aux transactions faites au nom d'une personne, qui lisent le décompte par `orgLimitsView`.
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  if not exists (select 1 from platform.orgs o where o.id = p_org) then
    raise exception 'organisation not found' using errcode = 'P0002';
  end if;
  return query
    select (select count(*)::integer from platform.connector_seats s where s.org_id = p_org and s.connector = p_connector),
           (select count(*)::integer from platform.accounts a
             where a.org_id = p_org and a.connector = p_connector and a.status = 'active' and a.linked_id is not null);
end
$$;

REVOKE ALL ON FUNCTION platform.host_seats_usage(p_org uuid, p_connector text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.host_seats_usage(p_org uuid, p_connector text) TO platform_server;

CREATE FUNCTION platform.pending_hosted_releases(p_connector text) RETURNS TABLE(linked_id text, reason text, queued_at timestamp with time zone)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return query
    with released as (
      select r.id from platform.hosted_ids_released(
        p_connector, array(select h.linked_id from platform.hosted_releases h where h.connector = p_connector)) as r(id)
    )
    select h.linked_id, h.reason, h.queued_at from platform.hosted_releases h
      join released on released.id = h.linked_id
     where h.connector = p_connector
     order by h.queued_at, h.linked_id;
end
$$;

REVOKE ALL ON FUNCTION platform.pending_hosted_releases(p_connector text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.pending_hosted_releases(p_connector text) TO platform_server;

CREATE FUNCTION platform.settle_hosted_release(p_connector text, p_linked_id text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  -- Le verrou de `link_hosted_account` : une liaison concurrente du même identifiant finit avant (elle l'a sorti de la
  -- file, rien à solder) ou attend après.
  perform pg_catalog.pg_advisory_xact_lock(7601, pg_catalog.hashtext(p_connector || '/' || p_linked_id));
  delete from platform.hosted_releases h
   where h.connector = p_connector and h.linked_id = p_linked_id
     and h.linked_id in (select r.id from platform.hosted_ids_released(p_connector, array[p_linked_id]) as r(id));
  return found;
end
$$;

REVOKE ALL ON FUNCTION platform.settle_hosted_release(p_connector text, p_linked_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.settle_hosted_release(p_connector text, p_linked_id text) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne les appelle pas)
--   drop function platform.host_seats_usage(uuid, text) ; drop function platform.pending_hosted_releases(text) ;
--   drop function platform.settle_hosted_release(text, text).
