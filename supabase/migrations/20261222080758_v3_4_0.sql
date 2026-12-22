-- Version 3.4.0 du paquet (un seul fichier de migration par version publiée, database-patterns.md § Règles) :
-- les 2 migrations ajoutées depuis la version précédente, réunies au contenu identique, dans l'ordre
-- de leurs horodatages, chacune précédée d'une bannière qui nomme son fichier d'origine. Aucune ligne n'est changée.
-- Les mentions de retrait des parties, recopiées : le contrôle ne lit une mention que dans l'en-tête du fichier
-- (database-patterns.md § Expand/contract sur base partagée).
-- retrait: platform.nodes.position ; plus lu depuis v3.2.0

-- ====================================================================================================
-- Partie 1 sur 2 : écrite en 20261219133627_platform_prive_partage.sql.
-- ====================================================================================================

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

-- ====================================================================================================
-- Partie 2 sur 2 : écrite en 20261219173721_platform_ordre_des_pages.sql.
-- ====================================================================================================

-- retrait: platform.nodes.position ; plus lu depuis v3.2.0
--
-- L'ordre des pages d'un dossier (nœuds et arbre, § Ordre des frères ; E05-S10, AC-b9) : toute page a une position, dès sa
-- création (refonte demandée par Alexis le 18/12/2026). Avant, une page naissait sans position et se rangeait par son
-- chemin après les pages placées ; le premier rangement d'un dossier, puis le premier après chaque création, renumérotait
-- toutes ses pages pour figer l'ordre servi (`positionAfter`).
--
-- 1. `nodes_position_at_end`, déclencheur avant chaque ligne : une page ajoutée sans position, ou dont le parent change
--    sans que l'écriture pose sa position, prend la fin de la liste de son dossier, 1 024 après la plus grande position de
--    ses frères, ceux de la corbeille compris : une page restaurée à sa place n'en retrouve aucune à la sienne (1 024 dans
--    un dossier vide). Une position écrite est gardée (la copie rangée juste après son
--    original, `duplicateNode`). Les descendants d'une page déplacée gardent la leur : leur parent ne change pas. Il couvre
--    toutes les créations, celles du service (`insertNode` : `write`, `node.write_many`, l'import d'une arborescence) comme
--    celles de la base (dossiers d'équipe, espaces personnels, Contextes, `duplicate_subtree`), et tous les changements de
--    parent (`node.move`, la restauration sous un autre parent, le passage dans un autre espace par un déplacement). Il lit
--    les frères sous l'appelant : la RLS de `nodes` n'isole que l'organisation, il les voit tous. `security invoker` ;
--    aucun droit, aucune garde : il ne juge rien et ne touche que la position de la ligne écrite.
-- 2. Rattrapage, sous la connexion qui applique la migration (aucune garde de session ne la juge) : chaque page sans
--    position en reçoit une, dans l'ordre servi jusqu'ici (`compareSiblings` : les positions, puis les pages sans
--    position par chemin, en unités de code, soit l'ordre binaire `collate "C"` des chemins ASCII), à la suite de la plus
--    grande position de son dossier, pages à la corbeille comprises : 1 024 × rang de plus. Les positions posées ne
--    bougent pas ; l'ordre servi ne change pas. Corbeille et racine comprises. `updated_at` ne bouge pas
--    (`set_updated_at_position`).
-- 3. `nodes.position` obligatoire. Les paquets 3.2.0 et 3.3.0 n'écrivent jamais une position nulle que ce déclencheur ne
--    remplace : une page créée sans position, ou une copie passée à `duplicate_subtree` avec `p_position` nul, reçoit la
--    fin de la liste. D'où la mention de retrait depuis v3.2.0, en un temps. `set not null` prend un verrou exclusif sur
--    `nodes` et parcourt la table, comme le rattrapage : `lock_timeout` (5 s, pour cette transaction seule, la CLI
--    appliquant chaque fichier dans la sienne) fait échouer la migration, sans rien écrire, plutôt qu'attendre derrière
--    une longue transaction en bloquant toute lecture de l'arbre ; elle se relance à un moment calme.
--
-- `nodes_gesture_guard` ne change pas : il juge la position comme l'écrit 20261219033238, partie 3 (l'écriture du parent), et
-- passe avant ce déclencheur (`nodes_guard_gesture` < `nodes_position_at_end`) : la position posée au changement de
-- parent ne lui est pas soumise, le changement de parent exigeant déjà l'écriture du parent d'arrivée. Aucune autre
-- table, colonne ni fonction re-versionnée. Le paquet sans elle : une page créée sans position se range après les autres par chemin, et ranger
-- n'écrit plus que la page rangée (l'ordre d'avant ne se fige plus). Un seul bloc ROLLBACK en fin de fichier.

SET LOCAL lock_timeout = '5s';

-- 1. La fin de la liste de son dossier, pour une page ajoutée sans position ou qui change de parent.
-- Sa sûreté tient à `nodes_gesture_guard` (déclencheur `nodes_guard_gesture`), qui passe avant lui : les déclencheurs
-- `before` d'une même ligne partent dans l'ordre alphabétique de leur nom (`nodes_guard_gesture` < `nodes_position_at_end`).
-- La position qu'il pose n'est donc pas jugée par la garde ; elle n'a pas à l'être : il ne la pose qu'à une création, que
-- la garde soumet au niveau 2 sur le parent, ou à un changement de parent, qu'elle soumet déjà au niveau 2 sur le parent
-- d'arrivée. Une position fournie par l'appelant n'est jamais écrasée : la garde l'a jugée (l'écriture du parent,
-- 20261219033238, partie 3), elle reste telle quelle. Renommer l'un des deux déclencheurs peut changer cet ordre : à relire alors.
CREATE FUNCTION platform.nodes_position_at_end() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if tg_op = 'INSERT' and new.position is not null then
    return new;
  end if;
  if tg_op = 'UPDATE' and (new.parent_id is not distinct from old.parent_id or new.position is distinct from old.position) then
    return new;
  end if;
  -- La racine n'a pas de frère : `parent_id = null` ne trouve rien, elle prend 1 024.
  new.position := 1024 + coalesce((select max(n.position) from platform.nodes n
                                     where n.org_id = new.org_id and n.parent_id = new.parent_id and n.id <> new.id), 0);
  return new;
end;
$$;

REVOKE ALL ON FUNCTION platform.nodes_position_at_end() FROM PUBLIC;

CREATE TRIGGER nodes_position_at_end BEFORE INSERT OR UPDATE OF parent_id ON platform.nodes FOR EACH ROW EXECUTE FUNCTION platform.nodes_position_at_end();

-- 2. Rattrapage : une position à chaque page qui n'en a pas, dans l'ordre servi, à la suite de son dossier.
-- >>> rattrapage des positions (relu par tests/integration/ordre-des-pages.test.ts)
UPDATE platform.nodes AS n
   SET position = r.position
  FROM (SELECT c.id,
               coalesce(m.last, 0) + 1024 * row_number() OVER (PARTITION BY c.org_id, c.parent_id ORDER BY c.path COLLATE "C") AS position
          FROM platform.nodes c
          LEFT JOIN (SELECT p.org_id, p.parent_id, max(p.position) AS last
                       FROM platform.nodes p
                      WHERE p.position IS NOT NULL
                      GROUP BY p.org_id, p.parent_id) m
            ON m.org_id = c.org_id AND m.parent_id IS NOT DISTINCT FROM c.parent_id
         WHERE c.position IS NULL) r
 WHERE n.id = r.id;
-- <<< fin du rattrapage des positions

-- 3. Une position, toujours.
ALTER TABLE platform.nodes ALTER COLUMN position SET NOT NULL;


-- ROLLBACK: (jamais exécuté depuis le paquet)
--   alter table platform.nodes alter column position drop not null ;
--   drop trigger nodes_position_at_end on platform.nodes ; drop function platform.nodes_position_at_end() ;
--   les positions posées par le rattrapage restent écrites (elles rendent l'ordre servi avant elle) ; et `positionAfter`
--   du paquet précédent, qui renumérote un dossier dont une page n'a pas de position.
