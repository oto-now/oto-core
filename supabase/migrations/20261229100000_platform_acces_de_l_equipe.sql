-- Migration : platform_acces_de_l_equipe
-- Description : l'accès de l'équipe plateforme à une organisation (`platform_grants`) prend une échéance et un motif, ne
-- donne jamais prise sur les comptes des connecteurs que l'hôte lui ferme, et ne se change plus en place permanente
-- (`docs/conception/acces-de-l-equipe-plateforme.md`).
--   1. `platform_grants.expires_at` : 7 jours par défaut. Les accès déjà ouverts gardent une échéance nulle, donc
--      restent ouverts : ils se datent à part (`oto-platform access date`), jamais par cette migration.
--   2. `platform_orgs` : les organisations de l'équipe plateforme elle-même, marquées par l'outillage seul.
--   3. `staff_closed_connectors` : les connecteurs dont un membre de l'équipe plateforme n'emploie aucun compte chez un
--      client, sauf le sien, sans autre exception. Les connecteurs privés du client qui visent Google s'y ajoutent
--      d'eux-mêmes (`closed_connectors_for`).
--   4. Les invitations : l'équipe plateforme n'invite et ne promeut chez un client que son premier administrateur
--      (`staff_invite_refused`), jamais un collègue.
--   5. L'accès en cours, jugé à chaque appel : échéance comprise, dans les cinq fonctions qui le lisent.
--   6. `open_platform_access` : accorder ou renouveler, motif exigé ; `create_org` avec un motif.
--   7. `claim_org_admin`, `open_entry_gate` et les invitations : l'équipe plateforme ne se fait plus membre d'un client.
--   8. `admin_journal` : lu de l'équipe plateforme seule.
-- Additive au sens de FR-INST-04 : trois tables, une colonne, des fonctions re-versionnées avec leur signature et leurs
-- privilèges. Le paquet précédent continue de servir sur cette base : ses accès neufs prennent l'échéance par défaut.
-- Portable : Supabase comme Postgres nu.
SET LOCAL lock_timeout = '5s';

-- 1. L'échéance. Ajoutée sans défaut, puis le défaut posé : une ligne existante reste nulle. `authenticated` lit la
--    colonne et ne l'écrit pas : aucune session ne prolonge un accès.
ALTER TABLE platform.platform_grants ADD COLUMN IF NOT EXISTS expires_at timestamp with time zone;
ALTER TABLE platform.platform_grants ALTER COLUMN expires_at SET DEFAULT (now() + interval '7 days');
GRANT SELECT(expires_at) ON TABLE platform.platform_grants TO authenticated;

-- 2. Les organisations de l'équipe plateforme. Une table à part, pas une colonne d'`orgs` : un administrateur écrit la
--    ligne de son organisation. L'outillage l'écrit seul, et le journal d'administration dit qui l'a demandé.
CREATE TABLE platform.platform_orgs (
    org_id uuid PRIMARY KEY REFERENCES platform.orgs(id) ON DELETE CASCADE,
    marked_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE platform.platform_orgs ENABLE ROW LEVEL SECURITY;
-- Une lecture fermée, comme le grand livre : aucune session ne lit la table.
CREATE POLICY platform_orgs_select_none ON platform.platform_orgs FOR SELECT TO authenticated USING (false);
REVOKE ALL ON TABLE platform.platform_orgs FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.platform_orgs TO authenticated;

CREATE FUNCTION platform.is_platform_org(p_org uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (select 1 from platform.platform_orgs o where o.org_id = p_org)
$$;
REVOKE ALL ON FUNCTION platform.is_platform_org(p_org uuid) FROM PUBLIC;

-- 3. Les connecteurs fermés à l'équipe plateforme : une ligne par connecteur, Google le premier. Un connecteur de plus
--    est une ligne de plus.
CREATE TABLE platform.staff_closed_connectors (
    connector text PRIMARY KEY
);
ALTER TABLE platform.staff_closed_connectors ENABLE ROW LEVEL SECURITY;
-- Une lecture fermée, comme le grand livre : aucune session ne lit la table.
CREATE POLICY staff_closed_connectors_select_none ON platform.staff_closed_connectors FOR SELECT TO authenticated USING (false);
REVOKE ALL ON TABLE platform.staff_closed_connectors FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.staff_closed_connectors TO authenticated;
INSERT INTO platform.staff_closed_connectors (connector) VALUES
    ('gmail'), ('google_calendar'), ('google_docs'), ('google_drive'), ('google_search_console'), ('google_sheets'), ('google_slides')
ON CONFLICT DO NOTHING;

-- Qui a quitté l'équipe plateforme : la fermeture des connecteurs le suit, sans quoi une place gardée chez un client lui
-- ouvrirait les comptes partagés le jour de son départ. Écrite par le déclencheur, quelle que soit la voie du retrait ;
-- reprise ici de qui a tenu ou accordé un accès sans être de l'équipe aujourd'hui.
CREATE TABLE platform.former_platform_staff (
    user_id uuid PRIMARY KEY,
    left_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE platform.former_platform_staff ENABLE ROW LEVEL SECURITY;
CREATE POLICY former_platform_staff_select_none ON platform.former_platform_staff FOR SELECT TO authenticated USING (false);
REVOKE ALL ON TABLE platform.former_platform_staff FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.former_platform_staff TO authenticated;
INSERT INTO platform.former_platform_staff (user_id)
  SELECT p.user_id FROM (SELECT user_id FROM platform.platform_grants UNION SELECT granted_by FROM platform.platform_grants) p
   WHERE p.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM platform.platform_staff s WHERE s.user_id = p.user_id)
ON CONFLICT DO NOTHING;

CREATE FUNCTION platform.platform_staff_departure() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if tg_op = 'DELETE' or new.user_id is distinct from old.user_id then
    insert into platform.former_platform_staff (user_id) values (old.user_id) on conflict do nothing;
  end if;
  return null;
end;
$$;
REVOKE ALL ON FUNCTION platform.platform_staff_departure() FROM PUBLIC;
CREATE TRIGGER platform_staff_departure AFTER DELETE OR UPDATE ON platform.platform_staff FOR EACH ROW EXECUTE FUNCTION platform.platform_staff_departure();

CREATE FUNCTION platform.was_or_is_staff(p_user uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (select 1 from platform.platform_staff s where s.user_id = p_user)
      or exists (select 1 from platform.former_platform_staff f where f.user_id = p_user)
$$;
REVOKE ALL ON FUNCTION platform.was_or_is_staff(p_user uuid) FROM PUBLIC;

-- Ce texte porte-t-il une adresse de Google ? Un nom d'hôte exact ou un de ses sous-domaines, casse et point final compris.
CREATE FUNCTION platform.reaches_google(p_addresses text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select coalesce(lower(p_addresses) ~ 'https://([^/ ]*[.])?(google|googleapis|googleusercontent|gmail|youtube)[.]com[.]?(:443)?([/ ]|$)', false)
$$;
REVOKE ALL ON FUNCTION platform.reaches_google(p_addresses text) FROM PUBLIC;

-- Les connecteurs fermés à cette personne dans cette organisation : aucun pour qui n'est ni n'a été de l'équipe plateforme, ou dans une
-- organisation de l'équipe. Comment la personne est entrée n'y change rien. La liste, et les connecteurs privés de l'organisation
-- qui visent Google : une adresse d'une de leurs versions (servie ou passée), ou l'origine gardée avec le secret d'un de
-- leurs comptes, que le service a déjà lue comme une adresse.
CREATE FUNCTION platform.closed_connectors_for(p_org uuid, p_user uuid) RETURNS SETOF text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select c.connector
    from (select s.connector from platform.staff_closed_connectors s
          union
          select p.name from platform.private_connectors p
            join platform.private_connector_versions v on v.private_connector_id = p.id
           where p.org_id = p_org
             and platform.reaches_google(concat_ws(' ', v.document #>> '{connector,base_url}', v.document #>> '{connector,auth,token_url}',
                                                   v.document #>> '{connector,auth,authorize_url}', v.document #>> '{connector,auth,identity,url}'))
          union
          select a.connector from platform.accounts a
            join platform.private_connectors p on p.org_id = a.org_id and p.name = a.connector
           where a.org_id = p_org
             and platform.reaches_google(a.secret_origin)) c
   where platform.was_or_is_staff(p_user)
     and not platform.is_platform_org(p_org)
   order by c.connector
$$;
REVOKE ALL ON FUNCTION platform.closed_connectors_for(p_org uuid, p_user uuid) FROM PUBLIC;

-- La même question pour l'appelant de la session, que lit l'identité.
CREATE FUNCTION platform.my_closed_connectors(p_org uuid) RETURNS SETOF text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select platform.closed_connectors_for(p_org, (select auth.uid()))
$$;
REVOKE ALL ON FUNCTION platform.my_closed_connectors(p_org uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.my_closed_connectors(p_org uuid) TO authenticated;

-- 5. L'accès en cours : ni révoqué, ni échu. Corps d'avant, ce test seul changé ; `account_level_of` ferme en plus les
--    comptes du client (3), avant tout rôle et toute règle de partage.
CREATE OR REPLACE FUNCTION platform.is_org_admin(org uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (select 1 from platform.members m
                  where m.org_id = org and m.user_id = (select auth.uid()) and m.role = 'admin')
      or exists (select 1 from platform.platform_grants g
                   join platform.platform_staff s on s.user_id = g.user_id
                  where g.org_id = org and g.user_id = (select auth.uid()) and g.revoked_at is null and (g.expires_at is null or g.expires_at > now()))
$function$;
REVOKE ALL ON FUNCTION platform.is_org_admin(uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION platform.is_org_admin(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION platform.member_orgs()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select m.org_id from platform.members m where m.user_id = (select auth.uid())
  union
  select g.org_id from platform.platform_grants g
    join platform.platform_staff s on s.user_id = g.user_id
   where g.user_id = (select auth.uid()) and g.revoked_at is null and (g.expires_at is null or g.expires_at > now())
$function$;
REVOKE ALL ON FUNCTION platform.member_orgs() FROM PUBLIC;
GRANT ALL ON FUNCTION platform.member_orgs() TO authenticated;

CREATE OR REPLACE FUNCTION platform.node_level_of(p_user uuid, p_org uuid, p_lpath extensions.ltree, p_owner_kind text, p_owner_team uuid, p_owner_user uuid)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := p_user;
  v_kind text := p_owner_kind;
  v_team uuid := p_owner_team;
  v_user uuid := p_owner_user;
  -- profondeur minimale d'une règle comptée : toute la branche pour un contenu de l'organisation, sous la racine
  -- ailleurs, sous le haut de son espace dans un espace personnel
  v_floor int := 0;
  -- une règle d'organisation compte, sauf dans un espace personnel (ADR-014)
  v_org_counts boolean;
  v_depth int;
  v_level int;
  v_team_level int;
  v_org_level int;
begin
  -- les organisations de la personne : `member_orgs()` pour elle
  if v_uid is null or p_org is null or p_lpath is null
     or not (exists (select 1 from platform.members m where m.org_id = p_org and m.user_id = v_uid)
             or exists (select 1 from platform.platform_grants g
                          join platform.platform_staff s on s.user_id = g.user_id
                         where g.org_id = p_org and g.user_id = v_uid and g.revoked_at is null and (g.expires_at is null or g.expires_at > now()))) then
    return 0;
  end if;
  -- (1 ter) la personne d'un espace personnel gère ses nœuds avant toute règle, de personne, d'équipe ou d'organisation,
  -- comme ses comptes : partager un dossier de son Privé avec sa propre équipe ne lui retire rien (décidé par Alexis le
  -- 18/12/2026). Son propriétaire est celui du nœud, où qu'il soit rangé ; aucune règle n'est lue, d'où sa place avant
  -- le plancher.
  if v_kind = 'user' and v_user = v_uid then
    return 3;
  end if;
  -- L'espace est écrit sur le nœud (migration 20261210074618) : plus aucun propriétaire ne se lit sur un ancêtre. Dans un
  -- espace personnel, seules comptent les règles posées sur le haut de l'espace (le nœud le moins profond de la suite
  -- d'ancêtres qui portent la même personne, `private/<handle>` pour l'espace d'origine) ou en dessous : une règle posée
  -- plus haut (`private`, la racine, le dossier où un contenu Privé est rangé) n'y ouvre rien et n'en ferme pas le
  -- propriétaire (D5, H61). Règle de la racine (28/10) : hors d'un contenu de l'organisation, une règle de la racine
  -- (profondeur 0) est ignorée.
  if v_kind is not distinct from 'user' then
    select coalesce(max(extensions.nlevel(a.lpath)) + 1, 0) into v_floor
      from platform.nodes a
     where a.org_id = p_org and a.lpath operator(extensions.@>) p_lpath
       and extensions.nlevel(a.lpath) < extensions.nlevel(p_lpath)
       and (a.owner_kind, a.owner_team_id, a.owner_user_id) is distinct from (v_kind, v_team, v_user);
  elsif v_kind is distinct from 'org' then
    v_floor := 1;
  end if;
  v_org_counts := v_kind is distinct from 'user';
  -- (1) administrateur, ou staff avec un accès en cours : gestion, sauf dans un espace personnel
  if v_kind <> 'user'
     and (exists (select 1 from platform.members m where m.org_id = p_org and m.user_id = v_uid and m.role = 'admin')
          or exists (select 1 from platform.platform_grants g
                       join platform.platform_staff s on s.user_id = g.user_id
                      where g.org_id = p_org and g.user_id = v_uid and g.revoked_at is null and (g.expires_at is null or g.expires_at > now()))) then
    return 3;
  end if;
  -- (1 bis) un responsable de l'équipe propriétaire (`team_members.role`, E05-S13) : gestion, sauf règle
  -- qui le vise nommément (N7), sous le plancher
  if v_kind = 'team'
     and exists (select 1 from platform.team_members tm
                  where tm.team_id = v_team and tm.user_id = v_uid and tm.role = 'lead')
     and not exists (select 1 from platform.nodes a join platform.access_rules r on r.node_id = a.id
                      where a.org_id = p_org and a.lpath operator(extensions.@>) p_lpath
                        and extensions.nlevel(a.lpath) >= v_floor
                        and r.subject_user_id = v_uid) then
    return 3;
  end if;
  -- (2) le nœud le plus proche (lui compris, sous le plancher) qui porte une règle visant la
  -- personne, ses équipes ou toute l'organisation
  select max(extensions.nlevel(a.lpath)) into v_depth
    from platform.nodes a join platform.access_rules r on r.node_id = a.id
   where a.org_id = p_org and a.lpath operator(extensions.@>) p_lpath
     and extensions.nlevel(a.lpath) >= v_floor
     and (r.subject_user_id = v_uid
          or r.subject_team_id in (select tm.team_id from platform.team_members tm where tm.user_id = v_uid)
          or (r.subject_org and v_org_counts));
  if v_depth is not null then
    -- la règle de la personne l'emporte ; à défaut, le plus haut niveau de ses équipes ; à défaut,
    -- celui de l'organisation, gardé pour l'étape (3)
    select max(platform.level_rank(r.level)) filter (where r.subject_user_id = v_uid),
           max(platform.level_rank(r.level)) filter (where r.subject_team_id in
             (select tm.team_id from platform.team_members tm where tm.user_id = v_uid)),
           max(platform.level_rank(r.level)) filter (where r.subject_org and v_org_counts)
      into v_level, v_team_level, v_org_level
      from platform.nodes a join platform.access_rules r on r.node_id = a.id
     where a.org_id = p_org and a.lpath operator(extensions.@>) p_lpath
       and extensions.nlevel(a.lpath) = v_depth;
    if v_level is not null then
      return v_level;
    end if;
    if v_team_level is not null then
      return v_team_level;
    end if;
  end if;
  -- (3) sans règle de la personne ni de ses équipes : le propriétaire effectif décide, et une règle
  -- d'organisation au plus proche ouvre au-delà ; un espace personnel ne s'ouvre à un autre que par une règle (sa
  -- personne a eu la gestion en (1 ter))
  v_level := case
    when v_kind = 'org' then 1
    when v_kind = 'team' and exists (select 1 from platform.team_members tm
                                      where tm.team_id = v_team and tm.user_id = v_uid and tm.role = 'lead') then 3
    when v_kind = 'team' and exists (select 1 from platform.team_members tm where tm.team_id = v_team and tm.user_id = v_uid) then 2
    else 0
  end;
  return greatest(v_level, coalesce(v_org_level, 0));
end;
$function$;
REVOKE ALL ON FUNCTION platform.node_level_of(uuid,uuid,extensions.ltree,text,uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION platform.account_level_of(p_user uuid, p_account uuid)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_org uuid;
  v_kind text;
  v_team uuid;
  v_owner uuid;
  v_connector text;
  v_level int;
  v_team_level int;
  v_org_level int;
begin
  select a.org_id, a.owner_kind, a.owner_team_id, a.owner_user_id, a.connector into v_org, v_kind, v_team, v_owner, v_connector
    from platform.accounts a
   where a.id = p_account;
  -- les organisations de la personne : `member_orgs()` pour elle ; un compte d'ailleurs, ou inconnu, vaut 0
  if p_user is null or v_org is null
     or not (exists (select 1 from platform.members m where m.org_id = v_org and m.user_id = p_user)
             or exists (select 1 from platform.platform_grants g
                          join platform.platform_staff s on s.user_id = g.user_id
                         where g.org_id = v_org and g.user_id = p_user and g.revoked_at is null and (g.expires_at is null or g.expires_at > now()))) then
    return 0;
  end if;
  -- la personne d'un compte personnel le gère avant toute règle (`ownsPersonalAccount`)
  if v_kind = 'user' and v_owner = p_user then
    return 4;
  end if;
  -- un compte du client d'un connecteur fermé à l'équipe plateforme : aucun niveau, avant tout rôle et toute règle
  if v_connector in (select c.connector from platform.closed_connectors_for(v_org, p_user) c(connector)) then
    return 0;
  end if;
  -- administrateur, ou équipe plateforme sous un accès en cours : gestion, sauf d'un compte personnel
  if v_kind <> 'user'
     and (exists (select 1 from platform.members m where m.org_id = v_org and m.user_id = p_user and m.role = 'admin')
          or exists (select 1 from platform.platform_grants g
                       join platform.platform_staff s on s.user_id = g.user_id
                      where g.org_id = v_org and g.user_id = p_user and g.revoked_at is null and (g.expires_at is null or g.expires_at > now()))) then
    return 4;
  end if;
  -- l'un des responsables de l'équipe propriétaire : gestion, sauf règle qui le nomme sur ce compte (`leadKeepsManage`)
  if v_kind = 'team'
     and exists (select 1 from platform.team_members tm
                  where tm.team_id = v_team and tm.user_id = p_user and tm.role = 'lead')
     and not exists (select 1 from platform.access_rules r
                      where r.account_id = p_account and r.org_id = v_org and r.subject_user_id = p_user) then
    return 4;
  end if;
  -- la règle de la personne l'emporte ; à défaut, le plus haut niveau de ses équipes ; celui de l'organisation, gardé
  -- pour le défaut du propriétaire
  select max(case r.level when 'read' then 1 when 'write' then 2 when 'sensitive' then 3 when 'manage' then 4 else 0 end)
           filter (where r.subject_user_id = p_user),
         max(case r.level when 'read' then 1 when 'write' then 2 when 'sensitive' then 3 when 'manage' then 4 else 0 end)
           filter (where r.subject_team_id in (select tm.team_id from platform.team_members tm where tm.user_id = p_user)),
         max(case r.level when 'read' then 1 when 'write' then 2 when 'sensitive' then 3 when 'manage' then 4 else 0 end)
           filter (where r.subject_org)
    into v_level, v_team_level, v_org_level
    from platform.access_rules r
   where r.account_id = p_account and r.org_id = v_org;
  if v_level is not null then
    return v_level;
  end if;
  if v_team_level is not null then
    return v_team_level;
  end if;
  -- sans règle de la personne ni de ses équipes : le propriétaire décide (`accountOwnerDefault`), et une règle
  -- d'organisation ouvre au-delà
  return greatest(case
    when v_kind = 'org' then 1
    when v_kind = 'team' and exists (select 1 from platform.team_members tm
                                      where tm.team_id = v_team and tm.user_id = p_user and tm.role = 'lead') then 4
    when v_kind = 'team' and exists (select 1 from platform.team_members tm where tm.team_id = v_team and tm.user_id = p_user) then 3
    else 0
  end, coalesce(v_org_level, 0));
end;
$function$;
REVOKE ALL ON FUNCTION platform.account_level_of(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION platform.open_entry_gate(p_org uuid, p_user uuid, p_email text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select p_email is not null
     and position('@' in p_email) > 1
     and exists (
       select 1 from platform.orgs o
        where o.id = p_org
          and (o.settings -> 'open_entry' ->> 'enabled') = 'true'
          and jsonb_typeof(o.settings -> 'open_entry' -> 'email_domains') = 'array'
          and (o.settings -> 'open_entry' -> 'email_domains') ? split_part(p_email, '@', 2))
     and not exists (select 1 from platform.platform_staff s
                      where (s.user_id = p_user or s.email = p_email) and not platform.is_platform_org(p_org))
     and (p_user is null or (
           not exists (select 1 from platform.members m where m.org_id = p_org and m.user_id = p_user)
       and not exists (select 1 from platform.member_exclusions x where x.org_id = p_org and x.user_id = p_user)
       and not exists (select 1 from platform.platform_grants g
                         join platform.platform_staff s on s.user_id = g.user_id
                        where g.org_id = p_org and g.user_id = p_user and g.revoked_at is null and (g.expires_at is null or g.expires_at > now()))))
$function$;
REVOKE ALL ON FUNCTION platform.open_entry_gate(uuid,uuid,text) FROM PUBLIC;

-- 6. Accorder ou renouveler un accès, en un geste : l'accès en cours ou échu est clos à la date du jour, un neuf est
--    ouvert pour 7 jours avec son motif. Le droit se juge avant la clôture : on renouvelle ainsi le sien. Réservé à
--    l'équipe plateforme qui administre l'organisation, comme la policy d'insertion.
CREATE FUNCTION platform.open_platform_access(p_org uuid, p_user uuid, p_reason text) RETURNS TABLE(id uuid, granted_at timestamp with time zone, expires_at timestamp with time zone, renewed boolean)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_caller uuid := (select auth.uid());
  v_closed integer;
begin
  if v_caller is null or not platform.is_staff() or not platform.is_org_admin(p_org) then
    raise exception 'open_platform_access is reserved to platform team members who administer this organisation' using errcode = '42501';
  end if;
  if not exists (select 1 from platform.platform_staff s where s.user_id = p_user) then
    raise exception 'the access goes to a member of the platform team' using errcode = '42501';
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'a platform access needs a reason' using errcode = '22023';
  end if;
  update platform.platform_grants g set revoked_at = now(), revoked_by = v_caller
   where g.org_id = p_org and g.user_id = p_user and g.revoked_at is null;
  get diagnostics v_closed = row_count;
  return query
    insert into platform.platform_grants as n (org_id, user_id, granted_by, reason)
    values (p_org, p_user, v_caller, btrim(p_reason))
    returning n.id, n.granted_at, n.expires_at, v_closed > 0;
end;
$$;
REVOKE ALL ON FUNCTION platform.open_platform_access(p_org uuid, p_user uuid, p_reason text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.open_platform_access(p_org uuid, p_user uuid, p_reason text) TO authenticated;

-- La création avec le motif de l'accès qu'elle ouvre. `p_reason` n'a pas de défaut : un appel à quatre arguments reste
-- celui de la fonction d'avant, que le paquet précédent appelle encore.
CREATE FUNCTION platform.create_org(p_name text, p_slug text, p_prefix text, p_hosts text[], p_reason text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_org uuid;
begin
  if nullif(btrim(p_reason), '') is null then
    raise exception 'a platform access needs a reason' using errcode = '22023';
  end if;
  v_org := platform.create_org(p_name, p_slug, p_prefix, p_hosts);
  update platform.platform_grants g set reason = btrim(p_reason)
   where g.org_id = v_org and g.user_id = (select auth.uid());
  return v_org;
end;
$$;
REVOKE ALL ON FUNCTION platform.create_org(p_name text, p_slug text, p_prefix text, p_hosts text[], p_reason text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.create_org(p_name text, p_slug text, p_prefix text, p_hosts text[], p_reason text) TO authenticated;

-- 7. Une place chez un client ne se prend plus : l'appelant de l'équipe plateforme, ou un collègue (par son identifiant
--    ou son email), dans une organisation qui n'est pas celle de l'équipe.
CREATE FUNCTION platform.staff_seat_refused(p_org uuid, p_user uuid, p_email text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select platform.is_staff() and not platform.is_platform_org(p_org)
     and exists (select 1 from platform.platform_staff s where s.user_id = p_user or s.email = lower(btrim(p_email)))
$$;
REVOKE ALL ON FUNCTION platform.staff_seat_refused(p_org uuid, p_user uuid, p_email text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.staff_seat_refused(p_org uuid, p_user uuid, p_email text) TO authenticated;

-- 4. Quelqu'un du client : l'équipe plateforme n'invite et ne promeut que son premier administrateur, un seul à la fois. Dès
--    qu'un administrateur est en place (hors équipe, présente ou passée) ou invité, le reste se demande à lui.
CREATE FUNCTION platform.staff_invite_refused(p_org uuid, p_email text, p_role text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select platform.is_staff() and not platform.is_platform_org(p_org)
     and (p_role is distinct from 'admin'
          or exists (select 1 from platform.members m
                      where m.org_id = p_org and m.role = 'admin' and not platform.was_or_is_staff(m.user_id))
          or exists (select 1 from platform.invitations i
                      where i.org_id = p_org and i.role = 'admin' and i.email is distinct from lower(btrim(p_email))
                        and i.accepted_at is null and i.declined_at is null and i.revoked_at is null
                        and (i.expires_at is null or i.expires_at > now())))
$$;
REVOKE ALL ON FUNCTION platform.staff_invite_refused(p_org uuid, p_email text, p_role text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.staff_invite_refused(p_org uuid, p_email text, p_role text) TO authenticated;

-- Le dernier administrateur du client, collègues présents ou passés non comptés : l'équipe plateforme ne le retire ni ne le
-- rétrograde, sans quoi elle en nommerait un autre à sa place.
CREATE FUNCTION platform.staff_last_admin_refused(p_org uuid, p_user uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select platform.is_staff() and not platform.is_platform_org(p_org) and not platform.was_or_is_staff(p_user)
     and exists (select 1 from platform.members m where m.org_id = p_org and m.user_id = p_user and m.role = 'admin')
     and not exists (select 1 from platform.members m
                      where m.org_id = p_org and m.user_id <> p_user and m.role = 'admin' and not platform.was_or_is_staff(m.user_id))
$$;
REVOKE ALL ON FUNCTION platform.staff_last_admin_refused(p_org uuid, p_user uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.staff_last_admin_refused(p_org uuid, p_user uuid) TO authenticated;

CREATE FUNCTION platform.invitations_staff() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if platform.staff_seat_refused(new.org_id, null, new.email) then
    raise exception 'staff_seat: only an administrator of the client invites a member of the platform team' using errcode = '42501';
  end if;
  if platform.staff_invite_refused(new.org_id, new.email, new.role) then
    raise exception 'staff_invite: the platform team only invites the first administrator of a client' using errcode = '42501';
  end if;
  return new;
end;
$$;
REVOKE ALL ON FUNCTION platform.invitations_staff() FROM PUBLIC;
CREATE TRIGGER invitations_staff BEFORE INSERT ON platform.invitations FOR EACH ROW EXECUTE FUNCTION platform.invitations_staff();

CREATE OR REPLACE FUNCTION platform.claim_org_admin(p_org uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  v_claims jsonb := coalesce((select auth.jwt()), '{}'::jsonb);
  v_email text := lower(nullif(btrim(v_claims ->> 'email'), ''));
  v_name text := nullif(btrim(coalesce(v_claims -> 'user_metadata' ->> 'full_name',
                                       v_claims -> 'user_metadata' ->> 'name',
                                       v_claims ->> 'name')), '');
  v_user uuid := (select auth.uid());
begin
  if v_user is null or v_email is null or p_org is null or not platform.is_staff() or not platform.is_org_admin(p_org) then
    raise exception 'claim_org_admin is reserved to platform team members who administer this organisation' using errcode = '42501';
  end if;
  if not platform.is_platform_org(p_org) then
    raise exception 'staff_seat: a platform team member takes no seat in the organisation of a client' using errcode = '42501';
  end if;
  return platform.seat_org_admin(p_org, v_user, v_email, v_name);
end;
$_$;
REVOKE ALL ON FUNCTION platform.claim_org_admin(p_org uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION platform.claim_org_admin(p_org uuid) TO authenticated;

-- La même règle pour une écriture directe dans `members` sous la session d'un collègue, qu'aucun service ne fait : la
-- policy juge l'ajout ; le déclencheur, qui voit la ligne d'avant, juge la promotion et le changement de personne ou
-- d'organisation, laisse retirer le rôle `admin` à un collègue, et protège le dernier administrateur du client, retrait compris.
DROP POLICY IF EXISTS members_insert_admin ON platform.members;
CREATE POLICY members_insert_admin ON platform.members FOR INSERT TO authenticated WITH CHECK (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.is_org_admin(org_id) AND (NOT platform.staff_seat_refused(org_id, user_id, email)) AND (NOT platform.staff_invite_refused(org_id, email, role))));

CREATE FUNCTION platform.members_staff_seat() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if (tg_op = 'DELETE' or new.user_id is distinct from old.user_id or new.org_id is distinct from old.org_id or new.role is distinct from 'admin')
     and platform.staff_last_admin_refused(old.org_id, old.user_id) then
    raise exception 'staff_last_admin: the platform team neither removes nor demotes the last administrator of a client' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if new.user_id is distinct from old.user_id or new.org_id is distinct from old.org_id
     or (new.role = 'admin' and old.role is distinct from 'admin') then
    if platform.staff_seat_refused(new.org_id, new.user_id, new.email) then
      raise exception 'staff_seat: a platform team member takes no seat in the organisation of a client' using errcode = '42501';
    end if;
    if platform.staff_invite_refused(new.org_id, new.email, new.role) then
      raise exception 'staff_invite: the platform team only names the first administrator of a client' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
REVOKE ALL ON FUNCTION platform.members_staff_seat() FROM PUBLIC;
CREATE TRIGGER members_staff_seat BEFORE UPDATE OR DELETE ON platform.members FOR EACH ROW EXECUTE FUNCTION platform.members_staff_seat();

-- Oublier une personne efface aussi la trace de son départ de l'équipe.
CREATE OR REPLACE FUNCTION platform.forget_user(p_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_others text;
  -- les organisations où partent des nœuds de la personne : leur lexique se reconstruit (E01-S13)
  v_orgs uuid[];
begin
  if p_user is null then
    raise exception 'forget_user needs the id of a person' using errcode = '22023';
  end if;
  -- Le verrou d'abord : les nœuds que la personne possède ne changent ni de propriétaire ni de place
  -- avant la fin de la transaction. Un nœud rangé dessous entre-temps reste possible : la suppression
  -- l'épargne, et la clé refuse.
  perform 1 from platform.nodes s where s.owner_user_id = p_user order by s.id for no key update;
  -- Fiche D19, option A : le privé part avec la personne, pas ce que d'autres possèdent dessous. Un
  -- nœud d'équipe déplacé dans un espace personnel garde son propriétaire (H71) : il le reste ici.
  -- Cette lecture ne sert qu'à nommer les chemins : le refus tient à la clé.
  select string_agg(distinct o.slug || ':' || n.path, ', ' order by o.slug || ':' || n.path)
    into v_others
    from platform.nodes s
    join platform.nodes n on n.org_id = s.org_id and n.lpath operator(extensions.<@) s.lpath
    join platform.orgs o on o.id = n.org_id
   where s.owner_user_id = p_user
     and n.owner_kind is not null
     and n.owner_user_id is distinct from p_user;
  if v_others is not null then
    raise exception 'forget_user: nodes of other owners lie under the nodes of this person, move them first: %', v_others
      using errcode = '23503';
  end if;
  -- Ne partent que les nœuds dont la personne est la propriétaire effective : ni un nœud d'un autre
  -- propriétaire explicite, ni ce qui est dessous. Un tel nœud présent à la fin de l'instruction, même
  -- rangé après la lecture, garde son parent : `nodes_parent_id_fkey` refuse (23503). La condition sur
  -- `n` lui-même se relit sur sa dernière version quand une autre transaction l'a changé entre-temps.
  -- Les organisations des nœuds supprimés, rendues par la suppression même (E01-S13).
  with gone as (
    delete from platform.nodes n
     using platform.nodes s
     where s.owner_user_id = p_user
       and n.org_id = s.org_id
       and n.lpath operator(extensions.<@) s.lpath
       and (n.owner_kind is null or n.owner_user_id is not distinct from p_user)
       and not exists (select 1 from platform.nodes x
                        where x.org_id = s.org_id
                          and x.lpath operator(extensions.<@) s.lpath
                          and n.lpath operator(extensions.<@) x.lpath
                          and x.owner_kind is not null
                          and x.owner_user_id is distinct from p_user)
    returning n.org_id
  )
  select array_agg(distinct gone.org_id) into v_orgs from gone;
  -- ses mots aussi : le lexique de ces organisations, reconstruit depuis ce qui reste (E01-S13)
  perform platform.lexicon_rebuild(o.id) from unnest(v_orgs) as o(id);
  -- autrefois en cascade
  delete from platform.members where user_id = p_user;
  delete from platform.team_members where user_id = p_user;
  delete from platform.access_rules where subject_user_id = p_user;
  delete from platform.accounts where owner_user_id = p_user;
  delete from platform.ctx where user_id = p_user;
  delete from platform.platform_grants where user_id = p_user;
  delete from platform.platform_staff where user_id = p_user;
  -- la trace de son passage dans l'équipe plateforme, que le déclencheur vient d'écrire
  delete from platform.former_platform_staff where user_id = p_user;
  -- ses correspondances chez les émetteurs (E01-S11)
  delete from platform.identities where user_id = p_user;
  -- autrefois `set null`
  update platform.teams set lead_user_id = null where lead_user_id = p_user;
  update platform.journal set user_id = null where user_id = p_user;
  update platform.invitations set invited_by = null where invited_by = p_user;
  update platform.invitations set accepted_by = null where accepted_by = p_user;
  update platform.nodes set created_by = null where created_by = p_user;
  update platform.nodes set updated_by = null where updated_by = p_user;
  update platform.access_rules set created_by = null where created_by = p_user;
  update platform.platform_staff set added_by = null where added_by = p_user;
  update platform.platform_grants set granted_by = null where granted_by = p_user;
  update platform.platform_grants set revoked_by = null where revoked_by = p_user;
  update platform.admin_journal set user_id = null where user_id = p_user;
  update platform.node_drafts set created_by = null where created_by = p_user;
  update platform.node_drafts set updated_by = null where updated_by = p_user;
  update platform.blocks set claimed_by_user = null where claimed_by_user = p_user;
  update platform.blocks set created_by = null where created_by = p_user;
  update platform.blocks set updated_by = null where updated_by = p_user;
  update platform.node_versions set author = null where author = p_user;
  update platform.node_aliases set created_by = null where created_by = p_user;
  update platform.feedback set user_id = null where user_id = p_user;
  update platform.feedback set handled_by = null where handled_by = p_user;
  update platform.connector_activations set activated_by = null where activated_by = p_user;
  -- qui a fermé un connecteur (écran Connecteurs, lot 2)
  update platform.connector_activations set closed_by = null where closed_by = p_user;
  update platform.sim_outbox set created_by = null where created_by = p_user;
  update platform.sim_outbox set sent_by = null where sent_by = p_user;
  -- l'auteur d'un lien public (E05-S10, ADR-013)
  update platform.node_shares set created_by = null where created_by = p_user;
  -- l'auteur d'un fichier joint (E10-S02)
  update platform.files set created_by = null where created_by = p_user;
  -- ses tickets de dépôt par lien (E10-S02 lot f, ADR-018)
  delete from platform.upload_tickets where user_id = p_user;
  -- ses exclusions (entrée sans invitation) : aucune ligne nominative ne reste ; l'auteur d'une exclusion s'efface
  delete from platform.member_exclusions where user_id = p_user;
  update platform.member_exclusions set excluded_by = null where excluded_by = p_user;
  -- ses commentaires et ses fils (commentaires d'une page) restent, sans elle ; elle sort des mentions
  update platform.comments set author = null where author = p_user;
  update platform.comments set mentions = array_remove(mentions, p_user) where p_user = any(mentions);
  update platform.comment_threads set created_by = null where created_by = p_user;
  update platform.comment_threads set resolved_by = null where resolved_by = p_user;
  -- le journal des partages (partage des comptes) : en dernier, après les règles retirées plus haut, que le
  -- déclencheur y a écrites ; la personne n'y reste ni comme auteur ni comme sujet, la ligne garde le geste
  update platform.account_share_events set actor_user_id = null where actor_user_id = p_user;
  update platform.account_share_events set subject_id = null where subject_kind = 'user' and subject_id = p_user;
  -- ses sièges désignés sur un connecteur (sièges des connecteurs), partis déjà avec ses lignes `members` ; qui a désigné
  -- une personne s'efface
  delete from platform.connector_seats where user_id = p_user;
  update platform.connector_seats set assigned_by = null where assigned_by = p_user;
  -- le grand livre de la clé de l'hôte : les quantités restent, sans la personne
  update platform.usage_ledger set user_id = null where user_id = p_user;
  -- qui a ajouté un compte de connecteur : le compte reste, sans elle
  update platform.accounts set created_by = null where created_by = p_user;
end;
$function$;
REVOKE ALL ON FUNCTION platform.forget_user(uuid) FROM PUBLIC;

-- 8. Le journal d'administration porte les motifs et les arguments de l'équipe plateforme : il
--    ne se lit que d'elle, en base comme dans les outils.
DROP POLICY IF EXISTS admin_journal_select_staff_admin ON platform.admin_journal;
CREATE POLICY admin_journal_select_staff_admin ON platform.admin_journal FOR SELECT TO authenticated USING (platform.is_staff());

-- Le second facteur exigé (`20261228203000`) : l'équipe plateforme, présente ou passée, ne le change pas chez un client ; dans ses
-- propres organisations, si. Même corps par ailleurs.
CREATE OR REPLACE FUNCTION platform.set_second_factor(p_org uuid, p_required boolean) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_caller uuid := (select auth.uid());
begin
  if p_required is null or v_caller is null
     or not exists (select 1 from platform.members m where m.org_id = p_org and m.user_id = v_caller and m.role = 'admin')
     or (platform.was_or_is_staff(v_caller) and not platform.is_platform_org(p_org)) then
    raise exception 'set_second_factor is reserved to an administrator who is a member of the organisation, not of the platform team' using errcode = '42501';
  end if;
  if p_required then
    insert into platform.second_factor_orgs (org_id) values (p_org) on conflict do nothing;
  else
    delete from platform.second_factor_orgs s where s.org_id = p_org;
  end if;
  if not found then
    return false;
  end if;
  insert into platform.journal (org_id, user_id, method, tool)
  values (p_org, v_caller, 'api', case when p_required then 'second factor required' else 'second factor lifted' end);
  return true;
end;
$$;
REVOKE ALL ON FUNCTION platform.set_second_factor(p_org uuid, p_required boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.set_second_factor(p_org uuid, p_required boolean) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   set_second_factor : le corps de 20261228203000, avant de retirer was_or_is_staff et is_platform_org ;
--   policy admin_journal_select_staff_admin : celle de 20260928100000_platform_base_v1.sql ;
--   claim_org_admin : le corps de 20261014090000 ; open_entry_gate : 20261003090000 ; account_level_of : 20261218100938 ;
--   node_level_of : 20261028090000 ; is_org_admin, member_orgs : 20260928100000 ;
--   members_insert_admin : celle de 20261020190000 ; forget_user : 20261217105132 ;
--   drop trigger members_staff_seat on platform.members ; drop function platform.members_staff_seat() ;
--   drop trigger platform_staff_departure on platform.platform_staff ; drop function platform.platform_staff_departure() ;
--   drop function platform.staff_seat_refused(uuid, uuid, text), platform.create_org(text, text, text, text[], text),
--     platform.open_platform_access(uuid, uuid, text), platform.my_closed_connectors(uuid),
--     platform.closed_connectors_for(uuid, uuid), platform.reaches_google(text), platform.staff_last_admin_refused(uuid, uuid) ;
--   drop trigger invitations_staff on platform.invitations ;
--   drop function platform.invitations_staff(), platform.staff_invite_refused(uuid, text, text) ;
--   drop function platform.was_or_is_staff(uuid) ; drop table platform.former_platform_staff ;
--   drop table platform.staff_closed_connectors ;
--   drop function platform.is_platform_org(uuid) ; drop table platform.platform_orgs ;
--   alter table platform.platform_grants drop column expires_at.
