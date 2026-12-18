-- Seule la personne d'un espace personnel déplace un nœud de son Privé (droits d'accès, § Propriétaires, déplacements,
-- personnel ; décidé par Alexis le 18/12/2026). RÈGLE PROVISOIRE : le fond (qui déplace et réorganise les pages d'un
-- Privé partagé, et la place du Privé dans le modèle des espaces) est à discuter avec JB dans l'issue #415 ; chaque
-- partie se retire seule.
--
-- 1. `nodes_gesture_guard`, sur le corps de 20261218100938 (partie 3) : sous une session, le changement de `parent_id`
--    d'un nœud qui porte une personne (`owner_kind` `user`) n'a lieu que sous la session de cette personne
--    (`auth.uid()` = `owner_user_id` d'avant), quel que soit le niveau de l'appelant : une règle de gestion, le
--    responsable d'une équipe, l'administrateur ou l'équipe plateforme n'y suffisent pas. Le service le décide d'abord
--    (`refuseOthersPrivateMove`, `server/nodes/view.ts`). Une connexion privilégiée (ni `authenticated` ni
--    `platform_server`) n'est pas jugée, comme pour les autres gestes de cette garde. Le chemin sous le même parent (le
--    chemin qui suit un titre) et les descendants qui suivent leur parent ne sont pas des déplacements : ils restent
--    jugés comme avant. La position reste libre en base : la renumérotation des frères (`positionAfter`) écrit celle de
--    chaque frère, Privé d'une autre personne compris, pour le geste d'un autre ; le service refuse seul le rangement
--    d'un tel nœud (`placeNode`). Bloc identifiable, entre ses deux marques. Le reste à l'identique.
-- 2. `account_owner_left(compte)`, nouvelle, `security definer`, à `authenticated` : vrai si le compte est le compte
--    personnel d'une personne qui n'est plus membre de son organisation (`owner_left` d'`accountRows`), pour les
--    policies d'`access_rules`.
-- 3. `access_rules_insert_manager` et `access_rules_update_manager`, sur leur forme de 20261218100938 (partie 4) : une
--    règle du compte personnel d'un membre parti ne s'ajoute ni ne change de niveau sous une session, comme
--    `setAccountRule` la refuse à tous (`owner_left`). `account_level_of` ne change pas, égal à `accountLevelOf` (test
--    de parité) : le service ne rend pas 0 sur ce compte, il refuse le geste. Le retrait (`access_rules_delete_manager`)
--    ne change pas : `removeAccountRule` l'admet par la gestion du compte ou par `may_clean_departed_account`.
--
-- Aucune table, colonne ni index ; mêmes signatures, privilèges redits. Le paquet sans elle : le service refuse ces
-- gestes, la base les admet sous une session. Rien à relancer avant. Un seul bloc ROLLBACK en fin de fichier.

-- 1. La garde des gestes d'un nœud : le changement de parent d'un nœud d'un espace personnel, sous la session de sa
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

-- 2. Le compte personnel d'une personne qui n'est plus membre de l'organisation du compte.
CREATE FUNCTION platform.account_owner_left(p_account uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (select 1 from platform.accounts a
                  where a.id = p_account and a.owner_kind = 'user'
                    and not exists (select 1 from platform.members m where m.org_id = a.org_id and m.user_id = a.owner_user_id))
$$;

REVOKE ALL ON FUNCTION platform.account_owner_left(p_account uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.account_owner_left(p_account uuid) TO authenticated;

-- 3. `access_rules`, ajout et changement de niveau : jamais une règle du compte personnel d'un membre parti. Le reste de
--    chaque policy à l'identique.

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
  WHERE ((n.id = access_rules.node_id) AND (n.owner_kind = 'user'::text) AND (n.owner_user_id = access_rules.subject_user_id)))))) AND ((account_id IS NULL) OR platform.manages_account(account_id)) AND ((account_id IS NULL) OR (NOT platform.account_owner_left(account_id)))));

DROP POLICY IF EXISTS access_rules_update_manager ON platform.access_rules;
CREATE POLICY access_rules_update_manager ON platform.access_rules FOR UPDATE TO authenticated USING (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND ((node_id IS NULL) OR (EXISTS ( SELECT 1
   FROM platform.nodes n
  WHERE ((n.id = access_rules.node_id) AND (platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 3))))) AND ((account_id IS NULL) OR platform.manages_account(account_id)))) WITH CHECK (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND ((level <> 'manage'::text) OR platform.is_org_admin(org_id)) AND ((node_id IS NULL) OR (EXISTS ( SELECT 1
   FROM platform.nodes n
  WHERE ((n.id = access_rules.node_id) AND (platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 3))))) AND ((subject_user_id IS NULL) OR (NOT (EXISTS ( SELECT 1
   FROM platform.nodes n
  WHERE ((n.id = access_rules.node_id) AND (n.owner_kind = 'user'::text) AND (n.owner_user_id = access_rules.subject_user_id)))))) AND ((account_id IS NULL) OR platform.manages_account(account_id)) AND ((account_id IS NULL) OR (NOT platform.account_owner_left(account_id)))));


-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop policy access_rules_update_manager on platform.access_rules, puis sa création telle que l'écrit
--     20261218100938_v3_2_0.sql (partie 4) ; de même pour access_rules_insert_manager ;
--   drop function platform.account_owner_left(uuid) ;
--   create or replace function platform.nodes_gesture_guard() … : le corps de 20261218100938_v3_2_0.sql (partie 3),
--     même `search_path`, propriétaire et droits ; ou ce corps sans le bloc de la règle provisoire.
