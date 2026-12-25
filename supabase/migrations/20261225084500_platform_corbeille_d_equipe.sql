-- Migration : platform_corbeille_d_equipe
-- Description : supprimer une équipe n'efface plus les pages Privées de personnes parties à la corbeille avec un dossier
-- de cette équipe. Chacune passe à la racine de l'espace personnel de sa propriétaire (`private/<handle>`, à un chemin
-- libre), toujours à la corbeille et à sa date d'entrée : elle y garde ce qui reste de ses 30 jours, puis `purge_trash`
-- l'efface comme une autre. Les pages de l'équipe, elles, partent toujours avec elle.
-- `erase_team_trash` est re-versionnée avec sa signature et son résultat (les identifiants des fichiers effacés) ; mêmes
-- refus (`42501` hors administrateur, `P0002` pour une équipe inconnue de l'organisation).
-- Additive au sens de FR-INST-04 : une fonction re-versionnée (ses privilèges restent, redits ci-dessous), aucune table
-- ni colonne, aucune ligne réécrite à l'application, tout dans `platform`. Portable : Supabase comme Postgres nu.

create or replace function platform.erase_team_trash(p_org uuid, p_team uuid) returns uuid[]
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_slug text;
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
  select t.slug into v_slug from platform.teams t where t.id = p_team and t.org_id = p_org;
  if v_slug is null then
    raise exception 'no team % in this organisation', p_team using errcode = 'P0002';
  end if;
  -- Le verrou de l'arbre, comme une création, un déplacement ou une mise à la corbeille.
  perform pg_catalog.pg_advisory_xact_lock(7301, pg_catalog.hashtext(p_org::text));

  with roots as (
    select r.path from platform.nodes r
     where r.org_id = p_org and r.deleted_at is not null
       and (r.owner_team_id = p_team or starts_with(r.path, v_slug || '/'))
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

REVOKE ALL ON FUNCTION platform.erase_team_trash(p_org uuid, p_team uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.erase_team_trash(p_org uuid, p_team uuid) TO authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet ; la fonction reprend sa définition précédente, avec sa signature)
--   erase_team_trash(uuid, uuid) : la définition de 20261021140000.
