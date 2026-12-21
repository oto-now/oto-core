-- Le Privé partagé (droits d'accès, § Propriétaires, déplacements, personnel ; décidé par JB le 18/12/2026 dans l'issue
-- #415, qui remplace la règle provisoire d'Alexis du même jour, publiée par la 3.3.0 : 20261219033238_v3_3_0.sql,
-- partie 1) : qui déplace un nœud du Privé d'une autre personne.
--
-- `nodes_gesture_guard`, sur le corps de 20261219033238_v3_3_0.sql (partie 3, qui garde le bloc de la partie 1), seule
-- fonction recréée : le bloc de la règle provisoire (un nœud
-- d'un espace personnel ne change de parent que sous la session de sa personne, où qu'il soit rangé) est remplacé. Sous
-- une session (`authenticated` ou `platform_server`), le changement de `parent_id` d'un nœud qui porte une autre
-- personne n'est jugé de plus que s'il est rangé dans le Privé de cette personne : le haut de son espace (`node_owner`,
-- le moins profond des ancêtres contigus qui portent la même personne) est son espace `private/<handle>`. Il n'en sort
-- alors que sous la session de sa personne ; une autre personne ne l'y déplace que vers un nouveau parent du même Privé
-- (de la même personne, et dont le haut de l'espace est aussi `private/<handle>`), en gérant l'ancien et le nouveau
-- parent (`node_level_for` >= 3 sur l'un et l'autre), sinon `42501`. Le service le décide d'abord
-- (`refuseOthersPrivateMove`, `server/nodes/view.ts`, par la même lecture de `node_owner`). Rangé hors de ce Privé (sous
-- le dossier d'une équipe, par exemple), le nœud se déplace selon les droits du dossier où il est rangé, comme le service
-- le décide désormais : le lieu décide. Le changement de propriétaire d'un nœud d'un espace personnel reste réservé à la
-- session de sa personne, et la position reste jugée par l'écriture du parent seule, pour le nœud rangé comme pour chaque
-- frère renuméroté : la base ne distingue pas l'un des autres, le service refuse seul le rangement d'un nœud du Privé
-- d'une autre personne par qui n'en gère pas le dossier. Une connexion privilégiée n'est pas jugée. Le reste à
-- l'identique.
--
-- Corbeille (décidé par JB le 19/12/2026) : en fin d'instruction, un nœud qui part à la corbeille avec son parent exige
-- d'ordinaire d'être lu (`node_level_for` >= 1) ; un contenu Privé d'une autre personne rangé hors de son Privé (le haut
-- de son espace n'est pas `private/<handle>`) en est dispensé : il part avec le dossier sans être lu, et sa personne le
-- retrouve dans sa corbeille (`trashPlan`, `listTrash`). Tout autre contenu caché sous le nœud refuse toujours la
-- corbeille (`42501`), comme le service (« holds N pages you cannot see »).
--
-- Aucune table, colonne, policy ni index ; même signature, privilèges redits. Le paquet sans elle : la base refuse ce que
-- le service admet désormais (déplacer dans le Privé d'une autre personne en gérant les deux dossiers, déplacer un
-- contenu Privé rangé hors de son Privé, mettre à la corbeille un dossier qui en range un) ; rien de ce qu'elle admet n'est refusé par le service. Rien à relancer avant.
-- Un seul bloc ROLLBACK en fin de fichier.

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

REVOKE ALL ON FUNCTION platform.nodes_gesture_guard() FROM PUBLIC;


-- ROLLBACK: (jamais exécuté depuis le paquet)
--   create or replace function platform.nodes_gesture_guard() … : le corps de
--     20261219033238_v3_3_0.sql (partie 3), même `search_path`, propriétaire et droits.
