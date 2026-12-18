-- Version 3.2.0 du paquet (un seul fichier de migration par version publiée, database-patterns.md § Règles) :
-- les 4 migrations ajoutées depuis la version précédente, réunies au contenu identique, dans l'ordre
-- de leurs horodatages, chacune précédée d'une bannière qui nomme son fichier d'origine. Aucune ligne n'est changée.

-- ====================================================================================================
-- Partie 1 sur 4 : écrite en 20261218010758_platform_prive_garde_la_gestion.sql.
-- ====================================================================================================

-- La propriétaire d'un Privé garde la gestion (droits d'accès, § Niveaux et calcul ; décidé par Alexis le 18/12/2026) :
-- la personne d'un espace personnel gère ses nœuds avant toute règle, de personne, d'équipe ou d'organisation, comme ses
-- comptes de connecteur (décidé le 19/10). Avant, la règle la plus proche qui visait la personne ou ses équipes
-- l'emportait sur son défaut de propriétaire : une membre qui partageait un dossier de son Privé en lecture avec une
-- équipe dont elle fait partie tombait en lecture sur son propre dossier, et ne pouvait plus retirer ce partage.
--
-- `node_level_of`, le seul corps SQL du niveau d'un nœud, est re-versionné à signature identique, sur le corps de
-- 20261210074618 : une étape (1 ter), juste après le contrôle d'appartenance, rend la gestion (3) à la personne qui
-- porte le nœud (`owner_kind` `user`, `owner_user_id`), où qu'il soit rangé ; le cas de l'étape (3) qui la lui rendait,
-- devenu inatteignable, est retiré. Le calcul du service (`nodeLevelOf`, `server/access-levels.ts`) change avec lui ; le
-- test de parité (`tests/integration/access-parity.test.ts`) les tient égaux. `node_level_for` et toutes les policies et
-- fonctions qui l'appellent suivent sans être recréées. Privilèges redits à l'identique : aucun rôle ne l'exécute
-- directement. Aucune table, colonne, policy ni index ; rien à relancer avant. Une règle déjà posée qui nomme la
-- personne sur son propre Privé garde sa ligne : elle cesse simplement de compter pour elle ; le service refuse
-- désormais d'en poser une (`owner_subject`).

CREATE OR REPLACE FUNCTION platform.node_level_of(p_user uuid, p_org uuid, p_lpath extensions.ltree, p_owner_kind text, p_owner_team uuid, p_owner_user uuid) RETURNS integer
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
                         where g.org_id = p_org and g.user_id = v_uid and g.revoked_at is null)) then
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
                      where g.org_id = p_org and g.user_id = v_uid and g.revoked_at is null)) then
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
$$;

REVOKE ALL ON FUNCTION platform.node_level_of(p_user uuid, p_org uuid, p_lpath extensions.ltree, p_owner_kind text, p_owner_team uuid, p_owner_user uuid) FROM PUBLIC;

-- ROLLBACK: (jamais exécuté depuis le paquet) `node_level_of` : la définition de 20261210074618_platform_espace_ecrit.sql,
--   sous le même nom et la même signature (sans l'étape 1 ter, la personne retrouvant la gestion à l'étape 3 seulement) ;
--   et `nodeLevelOf` du paquet précédent.

-- ====================================================================================================
-- Partie 2 sur 4 : écrite en 20261218013706_platform_compte_d_un_membre_parti.sql.
-- ====================================================================================================

-- Le compte personnel d'un membre parti (droits d'accès, § Partage d'un compte de connecteur ; décidé par Alexis le
-- 15/12/2026) : l'administrateur de l'organisation, ou l'équipe plateforme sous un accès en cours (le 18/12/2026), le
-- supprime ou en retire les partages, sans jamais s'en servir. Le retrait d'un partage ne demande rien à la base
-- (`access_rules_delete_manager` admet un membre de l'organisation sur une règle de compte : le service décide). La
-- suppression d'un compte reste fermée aux sessions (`accounts_delete_admin`, `20261019140000`) : cette fonction est la
-- seule porte, et elle n'ouvre que ce cas. La suppression et le retour d'un membre sont sérialisés : l'une et l'autre
-- prennent le verrou consultatif 7901 de la paire (organisation, personne). Additif : aucune table, colonne, policy ni
-- index. Un seul bloc ROLLBACK en fin de fichier.

-- 1. `delete_departed_account(compte)` : `deleteAccount` (`server/connectors/departed-accounts.ts`), une fois décidé par
--    le service. À qui administre l'organisation du compte (`is_org_admin` : son administrateur, ou l'équipe plateforme
--    sous un accès en cours, décidé par Alexis le 18/12/2026). Prend le verrou 7901 de la paire (organisation, personne)
--    du compte, celui de l'entrée d'un membre (2), puis relit sous le verrou de la ligne du compte que le compte est
--    toujours le compte personnel de cette personne et qu'elle n'est plus membre ; puis le supprime, avec ses règles,
--    son journal des partages et ses messages simulés (cascade ; le journal des appels garde sa ligne, `account_id` mis
--    à nul). Rend `false` sans rien écrire sinon (compte inconnu, d'une organisation que l'appelant n'administre pas,
--    d'une équipe ou de l'organisation, ou dont la personne est revenue) : le service relit alors le compte pour dire
--    pourquoi.
CREATE FUNCTION platform.delete_departed_account(p_account uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_org uuid;
  v_kind text;
  v_owner uuid;
begin
  select a.org_id, a.owner_kind, a.owner_user_id into v_org, v_kind, v_owner
    from platform.accounts a
   where a.id = p_account and platform.is_org_admin(a.org_id);
  if not found or v_kind <> 'user' then
    return false;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(7901, pg_catalog.hashtext(v_org::text || ':' || v_owner::text));
  perform 1
    from platform.accounts a
   where a.id = p_account and a.org_id = v_org and a.owner_kind = 'user' and a.owner_user_id = v_owner
   for update;
  if not found or exists (select 1 from platform.members m where m.org_id = v_org and m.user_id = v_owner) then
    return false;
  end if;
  delete from platform.accounts a where a.id = p_account;
  return true;
end;
$$;

REVOKE ALL ON FUNCTION platform.delete_departed_account(p_account uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.delete_departed_account(p_account uuid) TO authenticated;

-- 2. Déclencheur `members_entry_serialized`, avant l'entrée d'un membre, par quelque chemin que ce soit (invitation
--    acceptée, entrée sans invitation, premier administrateur, ajout par l'équipe plateforme ou par la connexion
--    d'administration) : prend le verrou 7901 de la paire (organisation, personne), celui de `delete_departed_account`,
--    jusqu'à la fin de la transaction. Suppression et retour d'un membre sérialisés : l'un finit avant que l'autre ne
--    lise. Pris aussi quand l'ajout retombe sur une ligne existante (`on conflict`), sans effet de plus.
CREATE FUNCTION platform.members_entry_serialized() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  perform pg_catalog.pg_advisory_xact_lock(7901, pg_catalog.hashtext(new.org_id::text || ':' || new.user_id::text));
  return new;
end
$$;

REVOKE ALL ON FUNCTION platform.members_entry_serialized() FROM PUBLIC;

CREATE TRIGGER members_entry_serialized BEFORE INSERT ON platform.members FOR EACH ROW EXECUTE FUNCTION platform.members_entry_serialized();

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop trigger members_entry_serialized on platform.members ;
--   drop function platform.members_entry_serialized() ;
--   drop function platform.delete_departed_account(uuid) ;
--   (et `server/connectors/departed-accounts.ts` ne supprime plus aucun compte).

-- ====================================================================================================
-- Partie 3 sur 4 : écrite en 20261218091116_platform_base_garde_la_gestion_du_prive.sql.
-- ====================================================================================================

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

-- ====================================================================================================
-- Partie 4 sur 4 : écrite en 20261218094438_platform_base_juge_les_regles_de_compte.sql.
-- ====================================================================================================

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
