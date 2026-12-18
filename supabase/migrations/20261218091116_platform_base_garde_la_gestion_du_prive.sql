-- La base dit la même chose que le service sur la règle du 18/12/2026 (droits d'accès, § Niveaux et calcul ; décidé par
-- Alexis le 18/12/2026, migration 20261218010758) : la personne d'un espace personnel garde la gestion de ses nœuds
-- avant toute règle. Le service refuse une règle qui la nomme sur son propre Privé (`owner_subject`) et réserve à cette
-- personne le changement d'espace de ses nœuds (`refuseOthersPrivateSpace`, `transferOwner`) ; la base dit de même.
--
-- 1. `nodes_gesture_guard`, sur le corps de 20261202185231 : le propriétaire d'un nœud qui porte une personne
--    (`owner_kind` `user`) ne change que sous la session de cette personne (`auth.uid()` = `owner_user_id` d'avant).
--    Une connexion privilégiée (ni `authenticated` ni `platform_server`) n'est pas jugée, comme pour les autres gestes
--    de cette garde. Le reste à l'identique.
-- 2. `access_rules_insert_manager` et `access_rules_update_manager`, sur leur forme de 20261020190000 : une règle dont
--    `subject_user_id` est la personne qui porte le nœud visé (`owner_kind` `user`, `owner_user_id`) ne s'écrit pas sous
--    une session, ni à l'ajout ni au changement de niveau (`UPDATE` n'est accordé que sur `level`). La lecture et le
--    retrait ne changent pas. Les règles d'un compte n'y gagnent rien : leur gestion n'a pas de pendant en base
--    (20261020190000, § 12), le service décide (`setAccountRule`, `owner_subject`, `owner_left`).
-- 3. `duplicate_subtree`, sur le corps de 20261210074618 : la copie d'un nœud d'un espace personnel, qui appartient à qui
--    copie, ne reprend aucune règle `none` qui nomme cette personne.
--
-- Les règles déjà en base qui nomment la personne de son propre Privé restent : elles ne comptent pas pour elle depuis
-- 20261218010758, se lisent et se retirent comme avant. Aucune table, colonne ni index ; mêmes signatures, privilèges
-- redits à l'identique. Rien à relancer avant. Un seul bloc ROLLBACK en fin de fichier.

-- 1. La garde des gestes d'un nœud : le changement de propriétaire d'un nœud d'un espace personnel, sous la session de sa
--    personne seule.
CREATE OR REPLACE FUNCTION platform.nodes_gesture_guard() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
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
            where p.org_id = old.org_id and p.path = t.slug and p.owner_kind = 'team' and p.owner_team_id = t.id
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
    return new;
  end if;
  for v_row in
    select n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id, n.path,
           case when exists (select 1 from old_rows po join new_rows pn on pn.id = po.id
                              where po.id = o.parent_id and (pn.deleted_at is null) <> (po.deleted_at is null))
                then case when n.deleted_at is not null then 1 else 0 end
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

REVOKE ALL ON FUNCTION platform.nodes_gesture_guard() FROM PUBLIC;

-- 2. `access_rules`, ajout et changement de niveau : jamais une règle qui nomme la personne de l'espace personnel qui
--    porte le nœud (`refusePrivateOwnerRule`, `server/access.ts`). Le reste de chaque policy à l'identique.
DROP POLICY IF EXISTS access_rules_insert_manager ON platform.access_rules;
CREATE POLICY access_rules_insert_manager ON platform.access_rules FOR INSERT TO authenticated WITH CHECK (((created_by = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND (((node_id IS NOT NULL) AND (org_id = ( SELECT n.org_id
   FROM platform.nodes n
  WHERE (n.id = access_rules.node_id)))) OR ((account_id IS NOT NULL) AND (org_id = ( SELECT a.org_id
   FROM platform.accounts a
  WHERE (a.id = access_rules.account_id))))) AND (((subject_team_id IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM platform.teams t
  WHERE ((t.id = access_rules.subject_team_id) AND (t.org_id = access_rules.org_id))))) OR ((subject_user_id IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM platform.members m
  WHERE ((m.user_id = access_rules.subject_user_id) AND (m.org_id = access_rules.org_id))))) OR subject_org) AND ((level <> 'manage'::text) OR platform.is_org_admin(org_id)) AND ((node_id IS NULL) OR (EXISTS ( SELECT 1
   FROM platform.nodes n
  WHERE ((n.id = access_rules.node_id) AND (platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 3))))) AND ((subject_user_id IS NULL) OR (NOT (EXISTS ( SELECT 1
   FROM platform.nodes n
  WHERE ((n.id = access_rules.node_id) AND (n.owner_kind = 'user'::text) AND (n.owner_user_id = access_rules.subject_user_id))))))));

DROP POLICY IF EXISTS access_rules_update_manager ON platform.access_rules;
CREATE POLICY access_rules_update_manager ON platform.access_rules FOR UPDATE TO authenticated USING (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND ((node_id IS NULL) OR (EXISTS ( SELECT 1
   FROM platform.nodes n
  WHERE ((n.id = access_rules.node_id) AND (platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 3))))))) WITH CHECK (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND ((level <> 'manage'::text) OR platform.is_org_admin(org_id)) AND ((node_id IS NULL) OR (EXISTS ( SELECT 1
   FROM platform.nodes n
  WHERE ((n.id = access_rules.node_id) AND (platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 3))))) AND ((subject_user_id IS NULL) OR (NOT (EXISTS ( SELECT 1
   FROM platform.nodes n
  WHERE ((n.id = access_rules.node_id) AND (n.owner_kind = 'user'::text) AND (n.owner_user_id = access_rules.subject_user_id))))))));


-- 3. La copie d'un nœud : sans règle qui nomme la personne de la copie quand celle-ci est dans un espace personnel.
CREATE OR REPLACE FUNCTION platform.duplicate_subtree(p_source uuid, p_nodes uuid[], p_segment text, p_title text, p_position double precision) RETURNS TABLE(source_id uuid, copy_id uuid, copy_path text, copied_files jsonb)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  v_uid uuid := (select auth.uid());
  v_source platform.nodes%rowtype;
  v_parent platform.nodes%rowtype;
  v_ids uuid[];
  v_path text;
  v_map jsonb := '{}'::jsonb;
  -- E10-S02 (AC-e3) : ancien identifiant de fichier → nouveau
  v_files jsonb;
  v_new uuid;
  r record;
  -- 27/11 : la copie d'un nœud, relue pour le niveau de l'appelant, et le nombre de règles `none` reprises
  v_copy platform.nodes%rowtype;
  v_rules int;
begin
  if v_uid is null then
    raise exception 'duplicate_subtree needs a caller' using errcode = '42501';
  end if;
  select * into v_source from platform.nodes n where n.id = p_source and n.deleted_at is null;
  -- `duplicateNode` : le nœud lu (`findNode`), un nœud caché refusé comme un nœud inconnu (20261021100000).
  if v_source.id is null or v_source.parent_id is null
     or v_source.org_id not in (select platform.member_orgs())
     or platform.node_level_for(v_source.org_id, v_source.lpath, v_source.owner_kind, v_source.owner_team_id, v_source.owner_user_id) < 1 then
    raise exception 'node not found' using errcode = 'P0002';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(7301, pg_catalog.hashtext(v_source.org_id::text));
  -- `duplicateNode` : la page d'une autre personne se copie dans le Privé de qui la copie (`private/<handle>`).
  if v_source.owner_kind = 'user' and v_source.owner_user_id is distinct from v_uid then
    select n.* into v_parent
      from platform.nodes n join platform.members m on m.org_id = n.org_id and m.user_id = v_uid
     where n.org_id = v_source.org_id and n.deleted_at is null and n.path = 'private/' || (m.profile ->> 'handle');
    if v_parent.id is null then
      raise exception 'duplicating % needs a private space of the caller, where the copy goes', v_source.path using errcode = '42501';
    end if;
  else
    select * into v_parent from platform.nodes n where n.id = v_source.parent_id;
  end if;
  -- `duplicateNode` : l'écriture sous le parent, où la copie se pose et dont elle hérite (20261021100000).
  if platform.node_level_for(v_parent.org_id, v_parent.lpath, v_parent.owner_kind, v_parent.owner_team_id, v_parent.owner_user_id) < 2 then
    raise exception 'duplicating % needs the level 2 on its parent', v_source.path using errcode = '42501';
  end if;
  if p_title is null or char_length(btrim(p_title)) not between 1 and 200 then
    raise exception 'the title of the copy holds 1 to 200 characters' using errcode = '22023';
  end if;
  if p_segment is null or p_segment !~ '^[a-z0-9_]+$' then
    raise exception 'the segment of the copy is made of [a-z0-9_]' using errcode = '22023';
  end if;
  v_path := case when v_parent.parent_id is null then p_segment else v_parent.path || '/' || p_segment end;
  if exists (select 1 from platform.nodes n where n.org_id = v_source.org_id and n.path = v_path)
     or exists (select 1 from platform.node_aliases a where a.org_id = v_source.org_id and a.old_path = v_path) then
    raise exception 'path % is not available', v_path using errcode = '23505';
  end if;
  v_ids := array[p_source] || coalesce(p_nodes, '{}'::uuid[]);
  if exists (select 1 from unnest(coalesce(p_nodes, '{}'::uuid[])) as w(id)
               left join platform.nodes n on n.id = w.id
              where n.id is null or n.id = p_source or n.org_id <> v_source.org_id or n.deleted_at is not null
                 -- `copiedDescendants` : les seuls descendants que la personne lit (20261021100000)
                 or platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) < 1
                 or not (n.lpath operator(extensions.<@) v_source.lpath)
                 or not (n.parent_id = any (v_ids))) then
    raise exception 'each node to copy is a live descendant of the node, under a copied parent'
      using errcode = '22023';
  end if;

  -- E10-S02 (AC-e3) : un identifiant neuf pour chaque fichier d'un nœud copié qu'un bloc publié de ce nœud cite ;
  -- un fichier que seul un brouillon ou une version ancienne cite ne se lit pas dans la copie, il ne se copie pas.
  select coalesce(jsonb_object_agg(f.id::text, gen_random_uuid()), '{}'::jsonb) into v_files
    from platform.files f
   where f.org_id = v_source.org_id and f.node_id = any (v_ids)
     and exists (select 1 from platform.blocks b
                  where b.node_id = f.node_id and b.state = 'published' and b.type in ('file', 'image')
                    and b.data ->> 'file_id' = f.id::text);

  for r in select n.* from platform.nodes n where n.id = any (v_ids)
            order by extensions.nlevel(n.lpath), n.path loop
    v_new := gen_random_uuid();
    source_id := r.id;
    copy_id := v_new;
    copy_path := v_path || substr(r.path, char_length(v_source.path) + 1);
    -- E10-S02 (AC-e3) : les paires (ancien, nouveau) des fichiers de ce nœud
    copied_files := coalesce((select jsonb_object_agg(f.id::text, v_files -> f.id::text)
                                from platform.files f where f.node_id = r.id and v_files ? f.id::text), '{}'::jsonb);
    insert into platform.nodes (id, org_id, parent_id, path, kind, title, summary, status, revision, meta,
                                position, owner_kind, owner_team_id, owner_user_id, created_by, updated_by)
    values (v_new, r.org_id,
            case when r.id = p_source then v_parent.id else (v_map ->> r.parent_id::text)::uuid end,
            copy_path, r.kind, case when r.id = p_source then btrim(p_title) else r.title end, r.summary,
            case when r.revision > 0 then 'published' else 'draft' end,
            case when r.revision > 0 then 1 else 0 end,
            r.meta, case when r.id = p_source then p_position else r.position end,
            -- la copie du contenu d'une autre personne appartient à qui la copie
            r.owner_kind, r.owner_team_id,
            case when r.owner_kind = 'user' then v_uid else r.owner_user_id end, v_uid, v_uid);
    v_map := v_map || jsonb_build_object(r.id::text, v_new);
    -- La copie garde les masquages (27/11) : toutes les règles `none` de l'original, écrites sous l'appelant. Si elles
    -- cachent la copie à l'appelant, qui lit l'original (par une règle qui ouvre, non reprise), une règle à son seul nom
    -- lui rend sur la copie le niveau auquel il lit l'original : les règles déjà posées au-dessus lui laissent ses
    -- ancêtres, seules celles de la page peuvent la lui cacher.
    -- Jamais une règle qui nomme la personne de la copie, quand la copie est dans un espace personnel (18/12/2026) :
    -- elle la gère avant toute règle. La règle à son seul nom, plus bas, ne se pose pas sur une telle copie, que
    -- l'appelant gère.
    insert into platform.access_rules (org_id, node_id, subject_team_id, subject_user_id, subject_org, level, created_by)
    select a.org_id, v_new, a.subject_team_id, a.subject_user_id, a.subject_org, 'none', v_uid
      from platform.access_rules a
     where a.node_id = r.id and a.level = 'none'
       and (r.owner_kind is distinct from 'user' or a.subject_user_id is distinct from v_uid);
    get diagnostics v_rules = row_count;
    if v_rules > 0 then
      select * into v_copy from platform.nodes n where n.id = v_new;
      if platform.node_level_for(v_copy.org_id, v_copy.lpath, v_copy.owner_kind, v_copy.owner_team_id, v_copy.owner_user_id) < 1 then
        insert into platform.access_rules (org_id, node_id, subject_user_id, level, created_by)
        values (r.org_id, v_new, v_uid,
                case platform.node_level_for(r.org_id, r.lpath, r.owner_kind, r.owner_team_id, r.owner_user_id)
                  when 1 then 'read' when 2 then 'write' else 'manage' end,
                v_uid)
        on conflict on constraint access_rules_target_subject_key do update set level = excluded.level;
      end if;
    end if;
    return next;
  end loop;

  -- E10-S02 (AC-e3) : les fichiers copiés, `pending` sous la copie, jusqu'à la copie de leur objet par le service.
  -- Étape 4 du chantier « fichier » : la copie porte `copied_from`, et reprend l'origine de sa source (`files_origin`).
  insert into platform.files (id, org_id, node_id, name, mime, size, status, created_by, copied_from)
  select (v_files ->> f.id::text)::uuid, f.org_id, (v_map ->> f.node_id::text)::uuid, f.name, f.mime, f.size, 'pending', v_uid, f.id
    from platform.files f
   where f.org_id = v_source.org_id and v_files ? f.id::text;

  -- Blocs publiés et liens de ces blocs : un identifiant neuf par bloc, lu deux fois dans la même
  -- instruction (le `with` est calculé une fois ; l'insertion qu'il porte part même sans être lue).
  -- E10-S02 (AC-e3) : le `file_id` d'un bloc `file` ou d'une image jointe devient celui de la copie du fichier.
  with src as (
    select b.id, b.org_id, b.node_id, b.position, b.type, b.text,
           case when b.type in ('file', 'image') and v_files ? (b.data ->> 'file_id')
                then pg_catalog.jsonb_set(b.data, '{file_id}', v_files -> (b.data ->> 'file_id'))
                else b.data end as data,
           b.key, b.provenance, b.revision,
           gen_random_uuid() as new_id
      from platform.blocks b
     where b.node_id = any (v_ids) and b.state = 'published'
  ), copied as (
    insert into platform.blocks (id, state, org_id, node_id, position, type, text, data, key, provenance, revision,
                                 created_by, updated_by)
    select src.new_id, 'published', src.org_id, (v_map ->> src.node_id::text)::uuid, src.position, src.type, src.text,
           src.data, src.key, src.provenance, src.revision, v_uid, v_uid
      from src
  )
  insert into platform.links (org_id, source_node_id, source_block_id, target_path, target_key, target_node_id)
  select l.org_id, (v_map ->> l.source_node_id::text)::uuid, src.new_id, l.target_path, l.target_key, l.target_node_id
    from platform.links l
    join src on src.id = l.source_block_id
   where l.source_node_id = any (v_ids);

  -- L'instantané de la révision 1 d'une copie publiée, comme `publish_node` le prend.
  insert into platform.node_versions (node_id, revision, title, summary, kind, meta, blocks, author)
  select n.id, n.revision, n.title, n.summary, n.kind, n.meta,
         coalesce((select jsonb_agg(jsonb_build_object(
                             'id', b.id, 'type', b.type, 'position', b.position, 'key', b.key,
                             'text', b.text, 'data', b.data, 'provenance', b.provenance,
                             'revision', b.revision) order by b.position, b.id)
                     from platform.blocks b
                    where b.node_id = n.id and b.state = 'published' and b.type <> 'row'), '[]'::jsonb),
         v_uid
    from platform.nodes n
   where n.id in (select (e.value #>> '{}')::uuid from jsonb_each(v_map) e) and n.revision = 1;
end;
$_$;

REVOKE ALL ON FUNCTION platform.duplicate_subtree(p_source uuid, p_nodes uuid[], p_segment text, p_title text, p_position double precision) FROM PUBLIC;
GRANT ALL ON FUNCTION platform.duplicate_subtree(p_source uuid, p_nodes uuid[], p_segment text, p_title text, p_position double precision) TO authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   create or replace function platform.duplicate_subtree(…) … : le corps de 20261210074618_platform_espace_ecrit.sql,
--     même signature, retour et droits ;
--   drop policy access_rules_update_manager on platform.access_rules, puis sa création telle que l'écrit
--     20261020190000_platform_role_dans_les_ajouts_et_modifications.sql ; de même pour access_rules_insert_manager ;
--   create or replace function platform.nodes_gesture_guard() … : le corps de 20261202185231_v2_3_0.sql, même
--     `search_path`, propriétaire et droits.
