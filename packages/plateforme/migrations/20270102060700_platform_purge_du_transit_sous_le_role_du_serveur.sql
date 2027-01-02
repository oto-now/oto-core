-- La purge des fichiers en transit sous le rôle du serveur (base et portabilité, § Port de base) : `oto-platform transit
-- purge` tournait sur la connexion d'administration. Elle se connecte désormais comme `journal purge` et `comments notify`
-- (`20261229193100`) : par la connexion du serveur (`PLATFORM_DATABASE_URL`), sous `platform_server`, sans personne. Ce
-- rôle ne voit aucune ligne de `files`, `file_removals`, `erased_files` ni `orgs` sans personne : chaque geste passe par
-- une fonction `security definer`, `search_path` vide, accordée à lui seul, qui refuse une transaction portant une
-- personne (42501). Chaque condition de la purge est jugée ici, à l'horloge de la base : aucun argument n'élargit ce
-- qu'une fonction rend ou efface. `p_orgs` ne fait que restreindre, à des organisations ; nul, toutes : la commande passe
-- nul, les essais d'une base partagée nomment les leurs.
--
-- 1. `transit_purge_rows(organisations)` : les traces d'effacement passé leurs 30 jours, les fichiers en transit échus (le
--    prédicat de `purge_transit_files`) et les envois vers une page jamais confirmés au bout de 24 heures. Rend les trois
--    nombres et l'heure de la passe. Les déclencheurs de `files` posent la trace et mettent chaque objet en file.
-- 2. `transit_purge_queue(heure de la passe, après, jusqu'à, organisations)`, en lecture : huit entrées de la file au plus,
--    dans l'ordre de leur clé, avec ce qui dit quels objets retirer. Jamais une entrée plus récente que la passe, ni celle
--    d'un objet rangé sous `transit/` avant 10 minutes : une garde commencée avant la suppression a pu copier l'objet à
--    l'adresse d'un fichier joint, et une copie arrivée après la passe ne serait plus reprise.
-- 3. `transit_purge_settle(fichier, heure, objet à part, ligne présente, heure de la passe)` : efface l'entrée lue, et elle
--    seule : une ligne supprimée depuis la lecture a remis la sienne en file, avec une autre heure. Elle ne part que si la
--    ligne du fichier est présente (rien de plus à retirer), ou passé 10 minutes en file : l'adresse d'envoi (5 minutes)
--    reprend un objet une fois qu'il est supprimé, l'entrée reste donc jusqu'à ce qu'elle ait expiré.
-- 4. `transit_purge_orgs(organisations)`, en lecture : l'identifiant de chaque organisation, et rien d'autre, pour retirer
--    du stockage ses exports échus, qu'aucune ligne n'inscrit.
-- Additive : aucune table, colonne, policy ni index ; aucune ligne réécrite. Le paquet sans elle échoue sur cette commande
-- seule, sans rien supprimer ; un paquet plus ancien avec elle ne les appelle pas.

CREATE FUNCTION platform.transit_purge_rows(p_orgs uuid[])
    RETURNS TABLE(files bigint, unconfirmed bigint, traces bigint, started timestamp with time zone)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
declare
  v_files bigint;
  v_unconfirmed bigint;
  v_traces bigint;
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  delete from platform.erased_files e
   where e.keep_until <= pg_catalog.now() and (p_orgs is null or e.org_id = any (p_orgs));
  get diagnostics v_traces = row_count;
  delete from platform.files f
   where f.node_id is null and f.expires_at <= pg_catalog.now() and (p_orgs is null or f.org_id = any (p_orgs));
  get diagnostics v_files = row_count;
  delete from platform.files f
   where f.node_id is not null and f.status = 'pending' and f.created_at <= pg_catalog.now() - interval '24 hours'
     and (p_orgs is null or f.org_id = any (p_orgs));
  get diagnostics v_unconfirmed = row_count;
  return query select v_files, v_unconfirmed, v_traces, pg_catalog.now();
end
$$;

REVOKE ALL ON FUNCTION platform.transit_purge_rows(p_orgs uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.transit_purge_rows(p_orgs uuid[]) TO platform_server;

-- L'heure de la passe vient de l'appelant : bornée par l'horloge de la base, une heure à venir n'avance rien, et nulle, elle
-- ne rend rien.
CREATE FUNCTION platform.transit_purge_queue(p_started timestamp with time zone, p_after uuid, p_until uuid, p_orgs uuid[])
    RETURNS TABLE(file_id uuid, org_id uuid, transit_object boolean, queued_at timestamp with time zone, present boolean, present_apart boolean)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return query
    select r.file_id, r.org_id, r.transit_object, r.queued_at, f.id is not null, coalesce(f.transit_object, false)
      from platform.file_removals r
      left join platform.files f on f.org_id = r.org_id and f.id = r.file_id
     where r.queued_at <= p_started - case when r.transit_object then interval '10 minutes' else interval '0' end
       and r.queued_at <= pg_catalog.now() - case when r.transit_object then interval '10 minutes' else interval '0' end
       and (p_orgs is null or r.org_id = any (p_orgs))
       and (p_after is null or r.file_id > p_after)
       and (p_until is null or r.file_id <= p_until)
     order by r.file_id limit 8;
end
$$;

REVOKE ALL ON FUNCTION platform.transit_purge_queue(p_started timestamp with time zone, p_after uuid, p_until uuid, p_orgs uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.transit_purge_queue(p_started timestamp with time zone, p_after uuid, p_until uuid, p_orgs uuid[]) TO platform_server;

-- `p_present` est ce que la lecture a rendu, et la ligne est relue ici : l'un sans l'autre, l'entrée attend son délai.
CREATE FUNCTION platform.transit_purge_settle(p_file uuid, p_queued_at timestamp with time zone, p_transit_object boolean, p_present boolean, p_started timestamp with time zone)
    RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  delete from platform.file_removals r
   where r.file_id = p_file and r.queued_at = p_queued_at and r.transit_object = p_transit_object
     and ((p_present and exists (select 1 from platform.files f where f.org_id = r.org_id and f.id = r.file_id))
          or (r.queued_at <= p_started - interval '10 minutes' and r.queued_at <= pg_catalog.now() - interval '10 minutes'));
end
$$;

REVOKE ALL ON FUNCTION platform.transit_purge_settle(p_file uuid, p_queued_at timestamp with time zone, p_transit_object boolean, p_present boolean, p_started timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.transit_purge_settle(p_file uuid, p_queued_at timestamp with time zone, p_transit_object boolean, p_present boolean, p_started timestamp with time zone) TO platform_server;

CREATE FUNCTION platform.transit_purge_orgs(p_orgs uuid[]) RETURNS SETOF uuid
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return query
    select o.id from platform.orgs o where p_orgs is null or o.id = any (p_orgs) order by o.id;
end
$$;

REVOKE ALL ON FUNCTION platform.transit_purge_orgs(p_orgs uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.transit_purge_orgs(p_orgs uuid[]) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente)
--   drop function platform.transit_purge_rows(uuid[]) ; drop function platform.transit_purge_orgs(uuid[]) ;
--   drop function platform.transit_purge_queue(timestamp with time zone, uuid, uuid, uuid[]) ;
--   drop function platform.transit_purge_settle(uuid, timestamp with time zone, boolean, boolean, timestamp with time zone).
