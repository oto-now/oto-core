-- Le décompte des sièges et leur mise au plafond par le serveur de l'hôte (connecteurs et comptes, § Compte de l'hôte et
-- compte rattaché) : quand le plafond `host_seats_max` d'un connecteur baisse, ou que l'offre de l'organisation descend,
-- le serveur de l'hôte retire, sans personne connectée, les désignations au-delà du plafond (`syncHostSeats`).
-- 1. `release_seat_holder(organisation, personne, connecteur)` : le cœur du retrait d'une désignation, sorti de
--    `release_seat_accounts` (20261211141649) sans son contrôle d'appelant : sous le verrou de la ligne de membre de la
--    personne, pris avant tout (comme le retrait d'un membre), la désignation supprimée, puis, sous le verrou de chaque
--    identifiant, les comptes de la personne sur ce connecteur dans l'organisation passent `disabled` (`seat_removed`) ;
--    les identifiants libérés sont mis en attente (`queue_hosted_releases`) et rendus ; `null` sans désignation, rien
--    n'est écrit. Appelée par les seules fonctions de la base.
-- 2. `release_seat_accounts`, re-versionnée à signature identique : le contrôle de l'appelant (42501 hors de sa portée),
--    puis le verrou des limites de l'organisation (7601), celui de `trim_host_seats` et de la désignation, puis le cœur :
--    les verrous dans l'ordre de `trim_host_seats` (organisation, ligne de membre, identifiants triés). Un retrait
--    concurrent d'une mise au plafond attend qu'elle finisse, ou la fait attendre : elle compte alors les désignations
--    qui restent, sans en libérer une de trop.
-- 3. `org_slug(organisation)` : l'adresse courte d'une organisation par son identifiant, `null` si elle n'existe pas,
--    sur le modèle d'`org_usage` (20261001090000) ; accordée au rôle du serveur seul : le serveur de l'hôte lit les
--    capacités de l'organisation (`orgLimits`) sans appelant. Une transaction qui porte une personne (`auth.uid()`)
--    lève 42501 : la fonction est liée à la session du serveur sans personne.
-- 4. `trim_host_seats(organisation, connecteur, plafond)`, accordée au rôle du serveur seul, sans appelant (session du
--    serveur sans personne, `withRunnerSession`) : sous le verrou des limites de l'organisation (7601), les désignations
--    au-delà du plafond, les plus récentes (rangées par date de désignation puis personne, les premières gardées),
--    retirées une à une par le cœur ; une ligne au journal de l'organisation, sans personne, quand elle en retire. Le plafond est
--    celui que le serveur lit chez l'hôte, jamais fourni par un client. Une organisation inconnue lève P0002, rien
--    n'est écrit ; un plafond négatif, 22023 ; une transaction qui porte une personne, 42501.
-- 5. `connector_seats.assigned_at` prend par défaut `clock_timestamp()`, l'heure de l'écriture, au lieu de `now()`, celle du
--    début de la transaction : une désignation attend le verrou des limites après l'ouverture de sa transaction, et
--    l'ordre des désignations, qui décide des N premières (`trim_host_seats`), doit suivre celui où elles ont été
--    comptées. Le rôle du serveur n'écrit toujours pas la colonne (droit d'insertion par colonne inchangé).
-- Additive : aucune ligne réécrite ; le paquet sans elle échoue sur `syncHostSeats` seul.

CREATE FUNCTION platform.release_seat_holder(p_org uuid, p_user uuid, p_connector text) RETURNS text[]
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_ids text[];
  v_id text;
begin
  -- La ligne de membre de la personne d'abord, comme le retrait d'un membre (sa ligne, puis la cascade vers son siège) :
  -- les deux retraits simultanés s'attendent sans s'interbloquer. Une liaison en cours (`link_hosted_account`, qui la
  -- partage) finit avant, une liaison suivante attend la fin du retrait ; aucun compte ne se relie entre la lecture et
  -- la désactivation.
  perform 1 from platform.members m where m.org_id = p_org and m.user_id = p_user for no key update;
  delete from platform.connector_seats s where s.org_id = p_org and s.connector = p_connector and s.user_id = p_user;
  if not found then
    return null;
  end if;
  -- Les identifiants de ses comptes de ce connecteur, désactivés avant compris, verrouillés avant de désactiver.
  select coalesce(array_agg(a.linked_id order by a.linked_id), '{}') into v_ids from platform.accounts a
   where a.org_id = p_org and a.connector = p_connector and a.owner_kind = 'user' and a.owner_user_id = p_user
     and a.linked_id is not null;
  foreach v_id in array v_ids loop
    perform pg_catalog.pg_advisory_xact_lock(7601, pg_catalog.hashtext(p_connector || '/' || v_id));
  end loop;
  update platform.accounts a set status = 'disabled', status_reason = 'seat_removed'
   where a.org_id = p_org and a.connector = p_connector and a.owner_kind = 'user' and a.owner_user_id = p_user
     and a.status <> 'disabled';
  return (select coalesce(array_agg(r.id order by r.id), '{}') from platform.queue_hosted_releases(p_connector, v_ids, 'seat_removed') as r(id));
end
$$;

REVOKE ALL ON FUNCTION platform.release_seat_holder(p_org uuid, p_user uuid, p_connector text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION platform.release_seat_accounts(p_org uuid, p_user uuid, p_connector text) RETURNS text[]
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not coalesce(p_org in (select platform.member_orgs()), false) then
    raise exception 'organisation not reachable' using errcode = '42501';
  end if;
  -- Le verrou des limites de l'organisation d'abord, comme `trim_host_seats`, puis la ligne de membre et les
  -- identifiants (le cœur) : un retrait et une mise au plafond simultanés passent l'un après l'autre.
  perform pg_catalog.pg_advisory_xact_lock(7601, pg_catalog.hashtext(p_org::text));
  return platform.release_seat_holder(p_org, p_user, p_connector);
end
$$;

REVOKE ALL ON FUNCTION platform.release_seat_accounts(p_org uuid, p_user uuid, p_connector text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.release_seat_accounts(p_org uuid, p_user uuid, p_connector text) TO platform_server;

CREATE FUNCTION platform.org_slug(p_org uuid) RETURNS text
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  -- La session du serveur sans personne seule (`withRunnerSession`) : `platform_server` sert aussi aux transactions faites
  -- au nom d'une personne, qui n'appellent pas cette fonction.
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return (select o.slug from platform.orgs o where o.id = p_org);
end
$$;

REVOKE ALL ON FUNCTION platform.org_slug(p_org uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.org_slug(p_org uuid) TO platform_server;

CREATE FUNCTION platform.trim_host_seats(p_org uuid, p_connector text, p_max integer) RETURNS TABLE(user_id uuid, released text[])
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
declare
  v_user uuid;
  v_released text[];
  v_removed integer := 0;
begin
  -- La session du serveur sans personne seule (`withRunnerSession`) : `platform_server` sert aussi aux transactions faites
  -- au nom d'une personne, qui n'appellent pas cette fonction.
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  if p_max is null or p_max < 0 then
    raise exception 'trim_host_seats needs a ceiling of 0 or more' using errcode = '22023';
  end if;
  if not exists (select 1 from platform.orgs o where o.id = p_org) then
    raise exception 'organisation not found' using errcode = 'P0002';
  end if;
  -- Le verrou des limites de l'organisation, celui de la désignation (`requireHostSeat`) : une désignation concurrente
  -- attend, puis se compte contre ce qui reste.
  perform pg_catalog.pg_advisory_xact_lock(7601, pg_catalog.hashtext(p_org::text));
  for v_user in
    select s.user_id from platform.connector_seats s
     where s.org_id = p_org and s.connector = p_connector
     order by s.assigned_at, s.user_id
     offset p_max
  loop
    -- `null` : la désignation est partie entre-temps (la personne retirée de l'organisation), rien à compter.
    v_released := platform.release_seat_holder(p_org, v_user, p_connector);
    if v_released is not null then
      v_removed := v_removed + 1;
      return query select v_user, v_released;
    end if;
  end loop;
  if v_removed > 0 then
    insert into platform.journal (org_id, user_id, method, tool, target, args)
    values (p_org, null, 'api', 'host seats trimmed', p_connector, jsonb_build_object('max', p_max, 'removed', v_removed));
  end if;
end
$$;

REVOKE ALL ON FUNCTION platform.trim_host_seats(p_org uuid, p_connector text, p_max integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.trim_host_seats(p_org uuid, p_connector text, p_max integer) TO platform_server;

ALTER TABLE platform.connector_seats ALTER COLUMN assigned_at SET DEFAULT pg_catalog.clock_timestamp();

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui n'appelle pas ces fonctions)
--   drop function platform.trim_host_seats(uuid, text, integer) ; drop function platform.org_slug(uuid) ;
--   release_seat_accounts : reprendre son corps de 20261211141649 ; drop function platform.release_seat_holder(uuid, uuid, text) ;
--   alter table platform.connector_seats alter column assigned_at set default now().
