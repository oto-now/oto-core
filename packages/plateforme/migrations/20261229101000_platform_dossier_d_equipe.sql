-- Migration : platform_dossier_d_equipe
-- Description : une équipe désigne son dossier par son identifiant (`teams.root_node_id`), au lieu d'être retrouvée par
-- l'adresse `<slug>` (`noeuds-et-arbre.md`, #445). Aucune adresse, aucun droit ne change : le dossier de chaque équipe est
-- celui d'aujourd'hui. Seule la base écrit la colonne, à la naissance du dossier ; une session la lit.
-- Quatre fonctions re-versionnées (mêmes signatures, mêmes privilèges) lisent le dossier par cette colonne : `is_context_path`,
-- `nodes_gesture_guard`, `teams_tree_cleanup`, `erase_team_trash` ; `nodes_guard` reconnaît un Contexte à son genre.
-- S'arrête sans rien écrire si une équipe n'a pas son dossier à son adresse.
-- Additive au sens de FR-INST-04 : une colonne, sa clé et un déclencheur neufs, tout dans `platform` ; le paquet précédent
-- marche avec. Portable : Supabase comme Postgres nu.

-- 1. La colonne. La clé est différée, comme `nodes.owner_team_id` : une équipe et son dossier partent dans la même
--    transaction, et le dossier d'une équipe vivante ne se supprime pas.
alter table platform.teams add column root_node_id uuid;

update platform.teams t set root_node_id = n.id
  from platform.nodes n
 where n.org_id = t.org_id and n.path = t.slug and n.owner_kind = 'team' and n.owner_team_id = t.id;

do $$
declare
  v_missing int;
begin
  select count(*) into v_missing from platform.teams where root_node_id is null;
  if v_missing > 0 then
    raise exception '% team(s) without their own folder at the path of their slug: repair them before this migration', v_missing;
  end if;
end;
$$;

alter table platform.teams
  add constraint teams_root_node_id_key unique (root_node_id),
  add constraint teams_root_node_id_fkey foreign key (root_node_id) references platform.nodes(id) deferrable initially deferred;

comment on column platform.teams.root_node_id is 'Le dossier de l''équipe ; nul seulement tant que ce dossier n''est pas né (`teams_root_sync`).';

-- Une session lit la colonne avec la table et ne l'écrit jamais : l'insertion, ouverte à toute la table, se fait colonne par
-- colonne, sans elle (la modification l'était déjà).
revoke insert on platform.teams from authenticated;
grant insert (id, org_id, slug, name, lead_user_id, created_at) on platform.teams to authenticated;

-- 2. Le dossier né, son équipe le désigne : à la création d'une équipe (`teams_tree_sync`) comme à l'import d'une
--    organisation, qui insère les équipes avant l'arbre. Avant l'insertion, pour que le Contexte inséré ensuite, dans la
--    même instruction au besoin, soit reconnu (`is_context_path`) ; la clé différée attend le nœud.
create function platform.teams_root_sync() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  update platform.teams t set root_node_id = new.id
   where t.id = new.owner_team_id and t.org_id = new.org_id and t.slug = new.path and t.root_node_id is null;
  return new;
end;
$$;

revoke all on function platform.teams_root_sync() from public;

create trigger teams_root_sync before insert on platform.nodes
  for each row when (new.owner_kind = 'team') execute function platform.teams_root_sync();

-- 3. Le chemin d'un Contexte d'équipe : sous le dossier de l'équipe.
create or replace function platform.is_context_path(p_org uuid, p_path text) returns boolean
    language sql stable
    set search_path to ''
    as $$
  select p_path = 'contexte'
      or p_path ~ '^private/[a-z0-9_]+/contexte$'
      or exists (select 1 from platform.teams t join platform.nodes f on f.id = t.root_node_id
                  where t.org_id = p_org and p_path = f.path || '/contexte')
$$;

revoke all on function platform.is_context_path(uuid, text) from public;
grant execute on function platform.is_context_path(uuid, text) to authenticated;

-- 4. Un Contexte ne bouge pas, ni donc le dossier qui le porte. Corps de `20260928120000` ; reconnu par son genre : pendant le
--    déplacement de son dossier, l'adresse du dossier est déjà la nouvelle, et la sienne ne serait plus celle d'un Contexte.
create or replace function platform.nodes_guard() returns trigger
    language plpgsql
    set search_path to ''
    as $$
declare
  v_api boolean := current_user = 'authenticated';
  v_parent_id uuid;
  v_parent_org uuid;
  v_parent_path text;
  v_parent_parent uuid;
  v_segment text;
  v_expected text;
begin
  if not coalesce(new.path ~ '^[a-z0-9_]+(/[a-z0-9_]+)*$', false) then
    raise exception 'path segments must match [a-z0-9_]' using errcode = '23514';
  end if;
  if char_length(new.path) > 1000 then
    raise exception 'path must hold at most 1000 characters' using errcode = '23514';
  end if;

  if v_api and (tg_op = 'INSERT' or new.parent_id is distinct from old.parent_id
                or new.path <> old.path) then
    perform pg_catalog.pg_advisory_xact_lock(7301, pg_catalog.hashtext(new.org_id::text));
  end if;

  if tg_op = 'UPDATE' then
    if new.org_id <> old.org_id then
      raise exception 'org_id is immutable' using errcode = '23514';
    end if;
    if new.kind <> old.kind and (old.kind = 'table' or new.kind = 'table') then
      raise exception 'a table does not change kind' using errcode = '23514';
    end if;
    if old.path = 'private' and (new.parent_id is distinct from old.parent_id or new.path <> old.path) then
      raise exception 'the private folder does not move' using errcode = '23514';
    end if;
    if new.path <> old.path and old.kind = 'context' then
      raise exception 'a Contexte node does not move' using errcode = '23514';
    end if;
    if v_api and new.created_by is distinct from old.created_by then
      raise exception 'created_by is immutable' using errcode = '42501';
    end if;
  end if;

  -- ADR-011 § 1 : `context` est le genre des nœuds Contexte, et d'eux seuls. Une page créée au
  -- chemin d'un Contexte le devient.
  if tg_op = 'INSERT' and new.kind = 'page' and platform.is_context_path(new.org_id, new.path) then
    new.kind := 'context';
  end if;
  if (tg_op = 'INSERT' or new.kind <> old.kind or new.path <> old.path)
     and (new.kind = 'context') <> platform.is_context_path(new.org_id, new.path) then
    raise exception 'kind context is the kind of Contexte nodes, and of them only' using errcode = '23514';
  end if;

  if new.parent_id is not null and (tg_op = 'INSERT' or new.parent_id is distinct from old.parent_id
                                    or (v_api and new.path <> old.path)) then
    select p.id, p.org_id, p.path, p.parent_id
      into v_parent_id, v_parent_org, v_parent_path, v_parent_parent
      from platform.nodes p where p.id = new.parent_id;
    if v_parent_id is null or v_parent_org <> new.org_id then
      raise exception 'parent not found in this organization' using errcode = '23503';
    end if;
    v_segment := regexp_replace(new.path, '^.*/', '');
    v_expected := case when v_parent_parent is null then v_segment
                       else v_parent_path || '/' || v_segment end;
    if new.path <> v_expected then
      raise exception 'path must be % under its parent', v_expected using errcode = '23514';
    end if;
    if tg_op = 'UPDATE' and exists (select 1 from platform.nodes d
                                     where d.id = new.parent_id
                                       and d.lpath operator(extensions.<@) old.lpath) then
      raise exception 'a node cannot move under itself' using errcode = '23514';
    end if;
    if v_parent_path = 'private' and not coalesce(
         new.owner_kind = 'user'
         and v_segment = (select m.profile ->> 'handle' from platform.members m
                           where m.org_id = new.org_id and m.user_id = new.owner_user_id), false) then
      raise exception 'private/<handle> is the personal space of the member with that handle'
        using errcode = '23514';
    end if;
  end if;

  if tg_op = 'INSERT' or (new.owner_kind, new.owner_team_id, new.owner_user_id)
                         is distinct from (old.owner_kind, old.owner_team_id, old.owner_user_id) then
    if new.owner_kind = 'team' and not exists (
         select 1 from platform.teams t where t.id = new.owner_team_id and t.org_id = new.org_id) then
      raise exception 'owner team must belong to the organization' using errcode = '23503';
    end if;
    if new.owner_kind = 'user' and not exists (
         select 1 from platform.members m where m.user_id = new.owner_user_id and m.org_id = new.org_id) then
      raise exception 'owner must be a member of the organization' using errcode = '23503';
    end if;
  end if;

  -- Tâche M18b (HN-E08S06-17) : le propriétaire d'un espace personnel ne change que pour la personne
  -- du handle, même message qu'à l'insertion et au déplacement, pour tout rôle. L'espace est le nœud
  -- dont le parent est `private` ; un nœud plus bas n'est pas visé (H71).
  if tg_op = 'UPDATE' and (new.owner_kind, new.owner_team_id, new.owner_user_id)
                          is distinct from (old.owner_kind, old.owner_team_id, old.owner_user_id)
     and exists (select 1 from platform.nodes p where p.id = new.parent_id and p.path = 'private')
     and not coalesce(
       new.owner_kind = 'user'
       and regexp_replace(new.path, '^.*/', '') = (select m.profile ->> 'handle' from platform.members m
                                                   where m.org_id = new.org_id and m.user_id = new.owner_user_id), false) then
    raise exception 'private/<handle> is the personal space of the member with that handle'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function platform.nodes_guard() from public;

-- 5. Donner un contenu à une équipe : l'écriture sur son dossier. Corps de `20261222080758`, le dossier par sa clé.
create or replace function platform.nodes_gesture_guard() returns trigger
    language plpgsql
    set search_path to ''
    as $$
declare
  v_needed int := 0;
  v_row record;
begin
  if current_user not in ('authenticated', 'platform_server') then
    return case when tg_level = 'ROW' then new end;
  end if;
  if tg_level = 'ROW' and tg_op = 'INSERT' then
    if new.updated_by is not null and new.updated_by is distinct from (select auth.uid()) then
      raise exception 'platform.nodes: the last author of % is the caller, auth.uid()', new.path
        using errcode = '42501';
    end if;
    if not exists (
         select 1 from platform.nodes p
          where p.id = new.parent_id
            and platform.node_level_for(p.org_id, p.lpath, p.owner_kind, p.owner_team_id, p.owner_user_id) >= 2) then
      raise exception 'platform.nodes: creating % needs the level 2 on its parent', new.path
        using errcode = '42501';
    end if;
    return new;
  end if;
  if tg_level = 'ROW' then
    if new.updated_by is distinct from old.updated_by and new.updated_by is distinct from (select auth.uid()) then
      raise exception 'platform.nodes: the last author of % is the caller, auth.uid()', old.path
        using errcode = '42501';
    end if;
    if new.deleted_at is distinct from old.deleted_at and new.deleted_at <> now() then
      raise exception 'platform.nodes: the trash date of % is the clock of the database, now()', old.path
        using errcode = '42501';
    end if;
    if new.parent_id is distinct from old.parent_id
       or (new.owner_kind, new.owner_team_id, new.owner_user_id) is distinct from (old.owner_kind, old.owner_team_id, old.owner_user_id) then
      v_needed := 3;
    elsif new.path <> old.path or new.updated_by is distinct from old.updated_by then
      v_needed := 2;
    end if;
    if v_needed > 0
       and platform.node_level_for(old.org_id, old.lpath, old.owner_kind, old.owner_team_id, old.owner_user_id) < v_needed then
      raise exception 'platform.nodes: this change of % needs the level % on it', old.path, v_needed
        using errcode = '42501';
    end if;
    -- (18/12/2026) un nœud d'un espace personnel ne change de propriétaire que sous la session de sa personne, qui le
    -- gère avant toute règle ; une règle de gestion ne suffit pas.
    if old.owner_kind = 'user'
       and (new.owner_kind, new.owner_team_id, new.owner_user_id) is distinct from (old.owner_kind, old.owner_team_id, old.owner_user_id)
       and old.owner_user_id is distinct from (select auth.uid()) then
      raise exception 'platform.nodes: the owner of % changes only under the session of the person of its private space', old.path
        using errcode = '42501';
    end if;
    -- (18/12/2026, décidé par JB, issue #415 ; remplace la règle provisoire d'Alexis du même jour) le Privé d'une autre
    -- personne : un nœud rangé dans le Privé de sa personne (le haut de son espace, `node_owner`, est `private/<handle>`)
    -- n'en sort que sous la session de cette personne ; une autre personne ne l'y déplace que vers un nœud du même Privé,
    -- de la même personne, et en gérant l'ancien et le nouveau parent. Rangé hors de ce Privé, le lieu décide : rien de
    -- plus que les autres gestes de cette garde.
    if old.owner_kind = 'user'
       and new.parent_id is distinct from old.parent_id
       and old.owner_user_id is distinct from (select auth.uid())
       and exists (select 1 from platform.node_owner(old.id) o join platform.nodes t on t.id = o.owner_node_id
                    where t.path ~ '^private/[^/]+$') then
      if not exists (
           select 1 from platform.nodes np join platform.nodes op on op.id = old.parent_id
            where np.id = new.parent_id
              and np.owner_kind = 'user' and np.owner_user_id = old.owner_user_id
              and exists (select 1 from platform.node_owner(np.id) o join platform.nodes t on t.id = o.owner_node_id
                           where t.path ~ '^private/[^/]+$')
              and platform.node_level_for(op.org_id, op.lpath, op.owner_kind, op.owner_team_id, op.owner_user_id) >= 3
              and platform.node_level_for(np.org_id, np.lpath, np.owner_kind, np.owner_team_id, np.owner_user_id) >= 3) then
        raise exception 'platform.nodes: % leaves the private space of its person only under her session, and moves inside it only by who manages both folders', old.path
          using errcode = '42501';
      end if;
    end if;
    if (new.owner_kind, new.owner_team_id, new.owner_user_id) is distinct from (old.owner_kind, old.owner_team_id, old.owner_user_id)
       and not coalesce(case
         when new.owner_kind = 'user' then new.owner_user_id = (select auth.uid())
         when new.owner_kind = 'org' then exists (
           select 1 from platform.nodes p
            where p.org_id = old.org_id and p.parent_id is null
              and platform.node_level_for(p.org_id, p.lpath, p.owner_kind, p.owner_team_id, p.owner_user_id) >= 2)
         when new.owner_kind = 'team' then exists (
           select 1 from platform.nodes p
             join platform.teams t on t.id = new.owner_team_id and t.org_id = p.org_id
            where p.org_id = old.org_id and p.id = t.root_node_id and p.owner_kind = 'team' and p.owner_team_id = t.id
              and platform.node_level_for(p.org_id, p.lpath, p.owner_kind, p.owner_team_id, p.owner_user_id) >= 2)
         when new.owner_kind is null then exists (
           select 1 from platform.nodes p
            where p.id = new.parent_id
              and platform.node_level_for(p.org_id, p.lpath, p.owner_kind, p.owner_team_id, p.owner_user_id) >= 2)
       end, false) then
      raise exception 'platform.nodes: giving % to this space needs the level 2 there', old.path
        using errcode = '42501';
    end if;
    if (new.parent_id is distinct from old.parent_id or new.path <> old.path) and not exists (
         select 1 from platform.nodes p
          where p.id = new.parent_id
            and platform.node_level_for(p.org_id, p.lpath, p.owner_kind, p.owner_team_id, p.owner_user_id) >= 2) then
      raise exception 'platform.nodes: placing % needs the level 2 on its parent', new.path
        using errcode = '42501';
    end if;
    -- (18/12/2026, décision d'Alexis) ranger parmi ses frères, c'est changer l'ordre du dossier : la position change par
    -- qui écrit le parent, pour le nœud rangé comme pour chaque frère renuméroté ; la gestion du nœud n'y suffit pas. Un
    -- nœud sans parent n'a pas de frères et ne se range pas (`placeNode` le refuse).
    if new.position is distinct from old.position
       and not exists (select 1 from platform.nodes p
                        where p.id = new.parent_id
                          and platform.node_level_for(p.org_id, p.lpath, p.owner_kind, p.owner_team_id, p.owner_user_id) >= 2) then
      raise exception 'platform.nodes: placing % among its siblings needs the level 2 on its parent', old.path
        using errcode = '42501';
    end if;
    return new;
  end if;
  for v_row in
    select n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id, n.path,
           case when exists (select 1 from old_rows po join new_rows pn on pn.id = po.id
                              where po.id = o.parent_id and (pn.deleted_at is null) <> (po.deleted_at is null))
                -- (19/12/2026, décidé par JB) un contenu Privé d'une autre personne rangé hors de son Privé part avec
                -- son dossier sans être lu : sa personne le retrouve dans sa corbeille.
                then case when n.deleted_at is not null
                           and not (n.owner_kind = 'user' and n.owner_user_id is distinct from (select auth.uid())
                                    and not exists (select 1 from platform.node_owner(n.id) w join platform.nodes t on t.id = w.owner_node_id
                                                     where t.path ~ '^private/[^/]+$'))
                          then 1 else 0 end
                else 3 end as needed
      from old_rows o join new_rows n on n.id = o.id
     where (n.deleted_at is null) <> (o.deleted_at is null)
  loop
    if v_row.needed > 0
       and platform.node_level_for(v_row.org_id, v_row.lpath, v_row.owner_kind, v_row.owner_team_id, v_row.owner_user_id) < v_row.needed then
      raise exception 'platform.nodes: this change of % needs the level % on it', v_row.path, v_row.needed
        using errcode = '42501';
    end if;
  end loop;
  return null;
end;
$$;

revoke all on function platform.nodes_gesture_guard() from public;

-- 6. L'équipe supprimée emporte son dossier et son Contexte, quand il n'y a rien d'autre.
create or replace function platform.teams_tree_cleanup() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_folder uuid;
  v_lpath extensions.ltree;
begin
  if not exists (select 1 from platform.orgs o where o.id = old.org_id) then
    return old;
  end if;
  select n.id, n.lpath into v_folder, v_lpath from platform.nodes n
   where n.id = old.root_node_id and n.org_id = old.org_id and n.owner_team_id = old.id;
  if v_folder is null then
    return old;
  end if;
  if (select count(*) from platform.nodes d
       where d.org_id = old.org_id and d.lpath operator(extensions.<@) v_lpath) = 2
     and exists (select 1 from platform.nodes c
                  where c.parent_id = v_folder and c.kind = 'context') then
    -- le Contexte seul, puis le dossier
    delete from platform.nodes where parent_id = v_folder;
    delete from platform.nodes where id = v_folder;
  end if;
  return old;
end;
$$;

revoke all on function platform.teams_tree_cleanup() from public;

-- 7. Les pages d'une équipe à la corbeille. Corps de `20261225084500`, le dossier par sa clé.
create or replace function platform.erase_team_trash(p_org uuid, p_team uuid) returns uuid[]
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_folder text;
  v_scope uuid[];
  v_gone uuid[];
  v_page record;
  v_space record;
  v_base text;
  v_path text;
  v_rank int;
  v_files uuid[];
begin
  if not platform.is_org_admin(p_org) then
    raise exception 'the trashed pages of a team are erased by an administrator of its organisation' using errcode = '42501';
  end if;
  select f.path into v_folder
    from platform.teams t left join platform.nodes f on f.id = t.root_node_id
   where t.id = p_team and t.org_id = p_org;
  if not found then
    raise exception 'no team % in this organisation', p_team using errcode = 'P0002';
  end if;
  -- Le verrou de l'arbre, comme une création, un déplacement ou une mise à la corbeille.
  perform pg_catalog.pg_advisory_xact_lock(7301, pg_catalog.hashtext(p_org::text));

  with roots as (
    select r.path from platform.nodes r
     where r.org_id = p_org and r.deleted_at is not null
       and (r.owner_team_id = p_team or starts_with(r.path, v_folder || '/'))
  )
  select coalesce(array_agg(n.id), '{}'::uuid[]),
         coalesce(array_agg(n.id) filter (where n.owner_kind <> 'user'), '{}'::uuid[])
    into v_scope, v_gone
    from platform.nodes n
   where n.org_id = p_org and n.deleted_at is not null
     and n.parent_id is not null and n.path <> 'private' and not platform.is_context_path(n.org_id, n.path)
     and exists (select 1 from roots where n.path = roots.path or starts_with(n.path, roots.path || '/'));

  -- Les pages Privées quittent l'équipe avant l'effacement, la plus profonde d'abord : une page rangée sous celle d'une
  -- autre personne en est sortie avant que celle-ci bouge. Une sous-page de la même personne suit sa page.
  for v_page in
    select n.id, n.owner_user_id, regexp_replace(n.path, '^.*/', '') as segment
      from platform.nodes n join platform.nodes p on p.id = n.parent_id
     where n.id = any (v_scope) and n.owner_kind = 'user'
       and not (p.id = any (v_scope) and p.owner_kind = 'user' and p.owner_user_id = n.owner_user_id)
     order by extensions.nlevel(n.lpath) desc, n.path
  loop
    select s.id, s.path into v_space
      from platform.nodes s join platform.nodes f on f.id = s.parent_id
     where s.org_id = p_org and f.path = 'private' and s.deleted_at is null
       and s.owner_kind = 'user' and s.owner_user_id = v_page.owner_user_id
     order by s.created_at desc, s.path limit 1;
    if v_space.id is null then
      raise exception 'the owner of a trashed private page has no personal space in this organisation' using errcode = 'P0002';
    end if;
    -- Le premier chemin libre, comme `freePath` (`server/nodes/segments.ts`) : ni un nœud, ni l'ancien chemin d'un autre.
    v_base := v_space.path || '/' || v_page.segment;
    v_path := v_base;
    v_rank := 1;
    while exists (select 1 from platform.nodes o where o.org_id = p_org and o.path = v_path and o.id <> v_page.id)
       or exists (select 1 from platform.node_aliases a where a.org_id = p_org and a.old_path = v_path and a.node_id <> v_page.id)
    loop
      v_rank := v_rank + 1;
      v_path := v_base || '_' || v_rank;
    end loop;
    update platform.nodes set parent_id = v_space.id, path = v_path where id = v_page.id;
  end loop;

  with gone as (
    delete from platform.nodes n where n.id = any (v_gone) returning n.id
  ), gone_files as (
    delete from platform.files f where f.org_id = p_org and f.node_id in (select gone.id from gone)
    returning f.id
  )
  select coalesce(array_agg(gone_files.id), '{}'::uuid[]) into v_files from gone_files;
  return v_files;
end;
$$;

revoke all on function platform.erase_team_trash(uuid, uuid) from public;
grant execute on function platform.erase_team_trash(uuid, uuid) to authenticated;

-- Rollback : rejouer `is_context_path` (`20260928120000`), `nodes_guard` (`20260928120000`), `nodes_gesture_guard` (`20261222080758`), `teams_tree_cleanup`
-- (ligne de base) et `erase_team_trash` (`20261225084500`), puis
--   drop trigger teams_root_sync on platform.nodes;
--   drop function platform.teams_root_sync();
--   grant insert on platform.teams to authenticated;
--   alter table platform.teams drop column root_node_id;
