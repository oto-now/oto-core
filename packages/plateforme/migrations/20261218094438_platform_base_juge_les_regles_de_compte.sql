-- La base dit la même chose que le service sur l'auteur d'une règle de compte (droits d'accès, § Partage d'un compte de
-- connecteur, § Sécurité et confidentialité) : une règle d'un compte ne se pose, ne change de niveau ni ne se retire sous
-- une session que par qui gère le compte, comme `setAccountRule` et `removeAccountRule` (`server/rules.ts`, `readAccount`
-- au niveau `ACCOUNT_LEVELS.manage`). Jusqu'ici la base n'en jugeait que l'appartenance à l'organisation (20261020190000,
-- § 12) : la gestion d'un compte n'y était pas calculée.
--
-- 1. `account_level_of(personne, compte)` : le seul corps SQL du niveau d'un compte pour une personne, sur l'échelle des
--    comptes (0 aucun, 1 lecture, 2 écriture, 3 sensible, 4 gestion), étape par étape et dans le même ordre que
--    `accountLevelOf` (`server/access-levels.ts`) : hors de l'organisation du compte (ni membre, ni équipe plateforme sous
--    un accès en cours), 0 ; la personne d'un compte personnel, la gestion ; l'administrateur ou l'équipe plateforme sous
--    un accès en cours, la gestion d'un compte d'organisation ou d'équipe ; l'un des responsables de l'équipe
--    propriétaire, la gestion, sauf règle qui le nomme sur ce compte ; puis la règle qui nomme la personne, à défaut le
--    plus haut niveau des règles de ses équipes ; sans elles, le défaut du propriétaire (lecture pour l'organisation,
--    sensible pour un membre de l'équipe propriétaire, gestion pour son responsable, rien sur un compte personnel), qu'une
--    règle d'organisation ouvre au-delà sans rien retirer. Exécutable par aucun rôle, comme `node_level_of`.
-- 2. `manages_account(compte)` : l'appelant (`auth.uid()`) gère le compte (`account_level_of` = 4), comme `leads_team`
--    pour une équipe ; pour les policies d'`access_rules`. Le nom `account_level_for`, retiré avec le niveau d'un compte
--    en base de la V1, n'est pas repris : aucune session ne lit le niveau, seulement la gestion.
-- 3. `may_clean_departed_account(compte)` : le droit à part du niveau de `mayCleanDepartedAccount`
--    (`server/access-levels.ts`, `readAccount` en `cleanup`) : l'administrateur de l'organisation, ou l'équipe plateforme
--    sous un accès en cours (`is_org_admin`), sur le compte personnel d'une personne qui n'est plus membre ; il en retire
--    les partages.
-- 4. `access_rules_insert_manager` et `access_rules_update_manager`, sur leur forme de 20261218091116, et
--    `access_rules_delete_manager`, sur sa forme de 20261020190000 : une règle d'un compte (`account_id` non nul) exige la
--    gestion du compte (`manages_account`), à l'ajout, avant et après le changement de niveau, et au retrait, où le droit
--    de `may_clean_departed_account` suffit aussi. Le reste de chaque policy à l'identique ; `manage` reste réservé à
--    l'administrateur. Une règle sur le compte personnel d'une personne partie, que le service refuse à tous
--    (`owner_left`), n'est pas jugée ici : la base admet qui gère le compte.
--
-- Aucune table, colonne ni index ; les policies gardent leur nom ; les règles déjà posées restent. Le paquet sans elle :
-- le service refuse ces gestes, la base les admet sous une session à tout membre. Rien à relancer avant. Un seul bloc
-- ROLLBACK en fin de fichier.

-- 1. Le niveau d'un compte pour une personne, comme `accountLevelOf`.
CREATE FUNCTION platform.account_level_of(p_user uuid, p_account uuid) RETURNS integer
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_org uuid;
  v_kind text;
  v_team uuid;
  v_owner uuid;
  v_level int;
  v_team_level int;
  v_org_level int;
begin
  select a.org_id, a.owner_kind, a.owner_team_id, a.owner_user_id into v_org, v_kind, v_team, v_owner
    from platform.accounts a
   where a.id = p_account;
  -- les organisations de la personne : `member_orgs()` pour elle ; un compte d'ailleurs, ou inconnu, vaut 0
  if p_user is null or v_org is null
     or not (exists (select 1 from platform.members m where m.org_id = v_org and m.user_id = p_user)
             or exists (select 1 from platform.platform_grants g
                          join platform.platform_staff s on s.user_id = g.user_id
                         where g.org_id = v_org and g.user_id = p_user and g.revoked_at is null)) then
    return 0;
  end if;
  -- la personne d'un compte personnel le gère avant toute règle (`ownsPersonalAccount`)
  if v_kind = 'user' and v_owner = p_user then
    return 4;
  end if;
  -- administrateur, ou équipe plateforme sous un accès en cours : gestion, sauf d'un compte personnel
  if v_kind <> 'user'
     and (exists (select 1 from platform.members m where m.org_id = v_org and m.user_id = p_user and m.role = 'admin')
          or exists (select 1 from platform.platform_grants g
                       join platform.platform_staff s on s.user_id = g.user_id
                      where g.org_id = v_org and g.user_id = p_user and g.revoked_at is null)) then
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
$$;

REVOKE ALL ON FUNCTION platform.account_level_of(p_user uuid, p_account uuid) FROM PUBLIC;

-- 2. L'appelant gère le compte.
CREATE FUNCTION platform.manages_account(p_account uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select platform.account_level_of((select auth.uid()), p_account) = 4
$$;

REVOKE ALL ON FUNCTION platform.manages_account(p_account uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.manages_account(p_account uuid) TO authenticated;

-- 3. Le compte personnel d'une personne partie, pour l'administrateur de son organisation (`mayCleanDepartedAccount`).
CREATE FUNCTION platform.may_clean_departed_account(p_account uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (select 1 from platform.accounts a
                  where a.id = p_account and a.owner_kind = 'user' and platform.is_org_admin(a.org_id)
                    and not exists (select 1 from platform.members m where m.org_id = a.org_id and m.user_id = a.owner_user_id))
$$;

REVOKE ALL ON FUNCTION platform.may_clean_departed_account(p_account uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.may_clean_departed_account(p_account uuid) TO authenticated;

-- 4. `access_rules` : la règle d'un compte, à la gestion du compte. Le reste de chaque policy à l'identique.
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
  WHERE ((n.id = access_rules.node_id) AND (n.owner_kind = 'user'::text) AND (n.owner_user_id = access_rules.subject_user_id)))))) AND ((account_id IS NULL) OR platform.manages_account(account_id))));

DROP POLICY IF EXISTS access_rules_update_manager ON platform.access_rules;
CREATE POLICY access_rules_update_manager ON platform.access_rules FOR UPDATE TO authenticated USING (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND ((node_id IS NULL) OR (EXISTS ( SELECT 1
   FROM platform.nodes n
  WHERE ((n.id = access_rules.node_id) AND (platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 3))))) AND ((account_id IS NULL) OR platform.manages_account(account_id)))) WITH CHECK (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND ((level <> 'manage'::text) OR platform.is_org_admin(org_id)) AND ((node_id IS NULL) OR (EXISTS ( SELECT 1
   FROM platform.nodes n
  WHERE ((n.id = access_rules.node_id) AND (platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 3))))) AND ((subject_user_id IS NULL) OR (NOT (EXISTS ( SELECT 1
   FROM platform.nodes n
  WHERE ((n.id = access_rules.node_id) AND (n.owner_kind = 'user'::text) AND (n.owner_user_id = access_rules.subject_user_id)))))) AND ((account_id IS NULL) OR platform.manages_account(account_id))));

DROP POLICY IF EXISTS access_rules_delete_manager ON platform.access_rules;
CREATE POLICY access_rules_delete_manager ON platform.access_rules FOR DELETE TO authenticated USING (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND ((node_id IS NULL) OR (EXISTS ( SELECT 1
   FROM platform.nodes n
  WHERE ((n.id = access_rules.node_id) AND (platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 3))))) AND ((account_id IS NULL) OR platform.manages_account(account_id) OR platform.may_clean_departed_account(account_id))));

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop policy access_rules_delete_manager on platform.access_rules, puis sa création telle que l'écrit
--     20261020190000_platform_role_dans_les_ajouts_et_modifications.sql ;
--   drop policy access_rules_update_manager on platform.access_rules, puis sa création telle que l'écrit
--     20261218091116_platform_base_garde_la_gestion_du_prive.sql ; de même pour access_rules_insert_manager ;
--   drop function platform.may_clean_departed_account(uuid) ;
--   drop function platform.manages_account(uuid) ;
--   drop function platform.account_level_of(uuid, uuid).
