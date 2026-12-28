-- Plusieurs personnes branchent leur compte hébergé en même temps (connecteurs et comptes, § Compte de l'hôte et compte
-- rattaché, Les gardes) : le tiers rend au retour l'identifiant du compte qu'il vient de connecter ; la demande encore
-- ouverte d'une autre personne ne refuse donc plus la liaison.
-- 1. `link_hosted_account(demande, identifiant, date, libellé, plafond, nommé)`, la surcharge à un paramètre de plus
--    (corps de 20261215171246, partie 5 de 20261217105132) : `p_named` vrai, l'identifiant est celui que porte
--    l'adresse de retour de cette demande, et les demandes ouvertes des autres ne comptent pas ; faux ou nul, elles refusent comme avant
--    (`ambiguous_candidates`). Toutes les autres gardes restent, `p_named` ou non : demande de l'appelant, ouverte et non
--    échue, siège, identifiant d'une autre personne, date de création. Le serveur dit `p_named`, jamais un client.
-- 2. `link_hosted_account(demande, identifiant, date, libellé, plafond)`, re-versionnée à signature identique : elle
--    appelle la surcharge avec `p_named` faux (un seul corps).
-- Additive : aucune ligne réécrite ; le paquet sans elle échoue au retour de tout branchement hébergé (la surcharge
-- absente) ; un paquet plus ancien avec elle garde son comportement.

CREATE FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer, p_named boolean) RETURNS TABLE(account_id uuid, refusal text)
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
    -- Sans l'identifiant porté par l'adresse de retour de cette demande, la date seule relie le compte à elle : une autre demande
    -- ouverte qu'elle couvre aussi refuse. Nommé, la demande d'une autre personne ne dit rien de ce compte.
    if not coalesce(p_named, false) and exists (select 1 from platform.hosted_link_requests r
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

REVOKE ALL ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer, p_named boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer, p_named boolean) TO platform_server;

-- La version à cinq paramètres reste pour la fenêtre de montée où la migration passe avant le paquet.
CREATE OR REPLACE FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer) RETURNS TABLE(account_id uuid, refusal text)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select * from platform.link_hosted_account(p_request, p_linked_id, p_created_at, p_label, p_seats_max, false)
$$;

REVOKE ALL ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui n'appelle pas la surcharge)
--   link_hosted_account (5 paramètres) : reprendre son corps de 20261217105132_v3_0_0.sql, partie 5 ;
--   drop function platform.link_hosted_account(uuid, text, timestamptz, text, integer, boolean).
