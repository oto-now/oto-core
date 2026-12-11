-- La garde des sièges au branchement (connecteurs et comptes, § Compte de l'hôte et compte rattaché) : pour un connecteur
-- dont l'hôte vend des sièges (`host_seats_max`), seule une personne qui tient un siège valide relie un compte, ou en
-- réactive un. Valide : une désignation (`connector_seats`) parmi les `plafond` premières de l'organisation, rangées par
-- date de désignation puis personne (l'ordre que garde `trim_host_seats`) : un plafond abaissé sans mise au plafond ne
-- laisse pas brancher les désignations en trop.
-- 1. `holds_host_seat(organisation, personne, connecteur, plafond)`, accordée au rôle du serveur seul : sous la ligne de
--    membre de la personne partagée jusqu'à la fin de la transaction (`for share`, en conflit avec le `for no key
--    update` de `release_seat_holder` et avec la suppression d'un membre), vrai si la personne est membre et que sa
--    désignation est parmi les `plafond` premières. Tout retrait d'une désignation passe par la ligne de membre
--    (`release_seat_holder`, appelé aussi par `trim_host_seats` ; la cascade du retrait d'un membre ; `forget_user`, qui
--    retire ses lignes `members`) : un retrait en cours fait attendre la lecture, qui le voit ensuite ; un retrait qui
--    suit attend la fin de la transaction qui a lu, puis désactive ce qu'elle a relié. Une désignation ajoutée ne recule
--    personne au-delà du plafond : elle se compte au plafond sous le verrou des limites. Une organisation hors de portée
--    de l'appelant lève 42501 ; un plafond absent ou négatif, 22023 (0 est accepté : aucun siège valide).
-- 2. `link_hosted_account(demande, identifiant, date, libellé, plafond)`, la surcharge à un paramètre de plus (corps de
--    20261211141649) : `p_seats_max` nul, aucun siège exigé ; sinon, après le contrôle de la demande et avant le verrou
--    de l'identifiant, la personne sans siège valide est refusée (`seat_required`), rien n'est écrit. Le plafond est
--    celui que le serveur lit chez l'hôte, jamais fourni par un client.
-- 3. `link_hosted_account(demande, identifiant, date, libellé)`, re-versionnée à signature identique : elle appelle la
--    surcharge sans plafond (un seul corps).
-- Additive : aucune ligne réécrite ; le paquet sans elle échoue au retour de tout branchement hébergé (la surcharge
-- absente), qu'il appelle avec ou sans plafond.

CREATE FUNCTION platform.holds_host_seat(p_org uuid, p_user uuid, p_connector text, p_max integer) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not coalesce(p_org in (select platform.member_orgs()), false) then
    raise exception 'organisation not reachable' using errcode = '42501';
  end if;
  if p_max is null or p_max < 0 then
    raise exception 'holds_host_seat needs a ceiling of 0 or more' using errcode = '22023';
  end if;
  -- La ligne de membre partagée jusqu'à la fin de la transaction : un retrait de la désignation (sa ligne de membre
  -- d'abord) attend ce qui suit la lecture, ou s'est vu avant elle.
  perform 1 from platform.members m where m.org_id = p_org and m.user_id = p_user for share;
  if not found then
    return false;
  end if;
  return exists (
    select 1 from (
      select s.user_id from platform.connector_seats s
       where s.org_id = p_org and s.connector = p_connector
       order by s.assigned_at, s.user_id
       limit p_max
    ) kept
     where kept.user_id = p_user);
end
$$;

REVOKE ALL ON FUNCTION platform.holds_host_seat(p_org uuid, p_user uuid, p_connector text, p_max integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.holds_host_seat(p_org uuid, p_user uuid, p_connector text, p_max integer) TO platform_server;

CREATE FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer) RETURNS TABLE(account_id uuid, refusal text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
declare
  v_user uuid := (select auth.uid());
  v_request platform.hosted_link_requests%rowtype;
  v_account uuid;
begin
  if v_user is null then
    return query select null::uuid, 'not_found'::text;
    return;
  end if;
  if p_linked_id is null or p_linked_id !~ '^[A-Za-z0-9_-]{1,128}$' then
    return query select null::uuid, 'invalid_arguments'::text;
    return;
  end if;
  select r.* into v_request from platform.hosted_link_requests r
   where r.id = p_request and r.user_id = v_user and r.org_id in (select platform.member_orgs());
  if not found then
    return query select null::uuid, 'not_found'::text;
    return;
  end if;
  -- Sa ligne de membre partagée jusqu'à la fin : un retrait concurrent de la personne attend la liaison, puis désactive
  -- le compte qu'elle a relié (`members_release_hosted`) ; un retrait déjà fait se voit à la relecture qui suit.
  -- Lue dans `members` même (un accès de l'équipe plateforme n'est pas une appartenance) : absente, ou partie pendant
  -- l'attente du verrou, la liaison est refusée.
  perform 1 from platform.members m where m.org_id = v_request.org_id and m.user_id = v_user for share;
  if not found then
    return query select null::uuid, 'not_found'::text;
    return;
  end if;
  -- Toutes les demandes ouvertes de l'appelant pour ce connecteur, verrouillées dans un ordre fixe avant le verrou de
  -- l'identifiant : deux liaisons de la même personne s'attendent sans s'interbloquer, la seconde trouve la sienne
  -- consommée.
  perform 1 from platform.hosted_link_requests r
   where r.user_id = v_user and r.connector = v_request.connector and r.consumed_at is null
   order by r.id
     for update;
  select r.* into v_request from platform.hosted_link_requests r where r.id = p_request;
  if v_request.consumed_at is not null then
    return query select null::uuid, 'not_found'::text;
    return;
  end if;
  if v_request.expires_at <= now() then
    return query select null::uuid, 'expired'::text;
    return;
  end if;
  -- Un connecteur à sièges : seule une personne qui tient un siège valide relie, sous sa ligne de membre partagée (déjà
  -- prise plus haut) ; un retrait de la désignation en cours a fini avant cette lecture, un retrait suivant attend la
  -- liaison puis désactive le compte.
  if p_seats_max is not null and not platform.holds_host_seat(v_request.org_id, v_user, v_request.connector, p_seats_max) then
    return query select null::uuid, 'seat_required'::text;
    return;
  end if;
  perform pg_advisory_xact_lock(7601, hashtext(v_request.connector || '/' || p_linked_id));
  if exists (select 1 from platform.accounts a
              where a.connector = v_request.connector and a.linked_id = p_linked_id and a.owner_user_id is distinct from v_user) then
    return query select null::uuid, 'forbidden'::text;
    return;
  end if;
  if not exists (select 1 from platform.accounts a
                  where a.connector = v_request.connector and a.linked_id = p_linked_id and a.owner_kind = 'user' and a.owner_user_id = v_user) then
    if p_created_at is null or p_created_at < v_request.created_at - interval '5 minutes' then
      return query select null::uuid, 'no_candidate'::text;
      return;
    end if;
    if exists (select 1 from platform.hosted_link_requests r
                where r.connector = v_request.connector and r.user_id <> v_user and r.consumed_at is null and r.expires_at > now()
                  and p_created_at >= r.created_at - interval '5 minutes') then
      return query select null::uuid, 'ambiguous_candidates'::text;
      return;
    end if;
  end if;
  select a.id into v_account from platform.accounts a
   where a.org_id = v_request.org_id and a.connector = v_request.connector and a.owner_kind = 'user' and a.owner_user_id = v_user
     and (a.linked_id = p_linked_id or lower(a.label) = lower(p_label))
   order by (a.linked_id is not distinct from p_linked_id) desc
   limit 1
     for update;
  if v_account is null then
    insert into platform.accounts (org_id, connector, owner_kind, owner_team_id, owner_user_id, label, mode, status)
    values (v_request.org_id, v_request.connector, 'user', null, v_user, p_label, 'reel', 'active')
    returning id into v_account;
  end if;
  update platform.accounts set linked_id = p_linked_id, linked_at = now(), status = 'active', status_reason = null where id = v_account;
  update platform.hosted_link_requests set consumed_at = now()
   where user_id = v_user and connector = v_request.connector and consumed_at is null;
  -- Relié de nouveau, l'identifiant sert : il sort de la file des identifiants à supprimer chez le tiers, sous le même
  -- verrou que la libération qui l'y a mis.
  delete from platform.hosted_releases h where h.connector = v_request.connector and h.linked_id = p_linked_id;
  return query select v_account, null::text;
end
$$;

REVOKE ALL ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer) TO platform_server;

-- La version à quatre paramètres reste pour la fenêtre de montée où la migration passe avant le paquet : à retirer une
-- semaine après la montée de la 2.10.0 (issue d'échéance).
CREATE OR REPLACE FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text) RETURNS TABLE(account_id uuid, refusal text)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select * from platform.link_hosted_account(p_request, p_linked_id, p_created_at, p_label, null::integer)
$$;

REVOKE ALL ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui n'appelle pas ces fonctions)
--   link_hosted_account (4 paramètres) : reprendre son corps de 20261211141649_platform_sieges_des_connecteurs.sql ;
--   drop function platform.link_hosted_account(uuid, text, timestamptz, text, integer) ;
--   drop function platform.holds_host_seat(uuid, uuid, text, integer).
