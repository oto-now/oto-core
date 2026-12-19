-- La base juge aussi le rangement d'un nœud parmi ses frères (droits d'accès, § Propriétaires, déplacements, personnel,
-- et § Sécurité et confidentialité ; décision d'Alexis du 18/12/2026) : changer l'ordre d'un dossier exige d'y écrire,
-- comme y ajouter une page ; gérer la page ne suffit pas, l'ordre appartient à son dossier. Le service l'exige avant
-- toute écriture (`placeNode`, `POST nodes/position` ; `duplicateNode` de même), avant la renumérotation des frères
-- qu'ils entraînent (`positionAfter`, `server/nodes/order.ts`, sous l'appelant). Jusqu'ici `nodes_gesture_guard`
-- laissait `position` libre : sous une session, toute personne de l'organisation l'écrivait sur tout nœud.
--
-- `nodes_gesture_guard`, sur le corps de 20261218125549 (partie 1), seule fonction recréée : sous une session
-- (`authenticated` ou `platform_server`, comme les autres gestes de cette garde), une ligne dont `position` change exige
-- de l'appelant l'écriture du parent (`node_level_for` >= 2 sur le parent écrit), et rien d'autre : la gestion du nœud
-- n'y suffit pas. L'écriture du parent vaut pour chaque frère renuméroté, quel que soit son espace : une page Privée
-- d'une autre personne rangée dans le même dossier comprise. Un nœud sans parent (la racine) ne se range pas :
-- `placeNode` le refuse (« it has no siblings »), la base de même. Le jugement vaut dès que `position` change, quelles
-- que soient les autres colonnes : un changement de parent ou de chemin exige déjà l'écriture du parent d'arrivée, aucun
-- geste du service n'écrit la position avec une autre colonne. Une connexion privilégiée (ni `authenticated` ni
-- `platform_server`) n'est pas jugée. Le reste à l'identique, le bloc de la règle provisoire du 18/12/2026 compris.
--
-- Aucune table, colonne, policy ni index ; même signature, privilèges redits. Le paquet sans elle : le service refuse le
-- rangement, la base l'admet sous une session. Rien à relancer avant. Un seul bloc ROLLBACK en fin de fichier.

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
    -- >>> Règle provisoire du 18/12/2026 (décidée par Alexis ; fond à discuter avec JB, issue #415) : un nœud d'un espace
    -- personnel ne change de parent que sous la session de sa personne, quel que soit le niveau de l'appelant. Pour la
    -- retirer, ôter ce bloc jusqu'à sa marque de fin.
    if old.owner_kind = 'user'
       and new.parent_id is distinct from old.parent_id
       and old.owner_user_id is distinct from (select auth.uid()) then
      raise exception 'platform.nodes: % moves only under the session of the person of its private space', old.path
        using errcode = '42501';
    end if;
    -- <<< fin de la règle provisoire du 18/12/2026.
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


-- ROLLBACK: (jamais exécuté depuis le paquet)
--   create or replace function platform.nodes_gesture_guard() … : le corps de
--     20261218125549_platform_prive_deplace_par_sa_personne.sql (partie 1), même `search_path`, propriétaire et droits.
