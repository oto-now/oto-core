-- Version 3.3.0 du paquet (un seul fichier de migration par version publiée, database-patterns.md § Règles) :
-- les 4 migrations ajoutées depuis la version précédente, réunies au contenu identique, dans l'ordre
-- de leurs horodatages, chacune précédée d'une bannière qui nomme son fichier d'origine. Aucune ligne n'est changée.

-- ====================================================================================================
-- Partie 1 sur 4 : écrite en 20261218125549_platform_prive_deplace_par_sa_personne.sql.
-- ====================================================================================================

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

-- ====================================================================================================
-- Partie 2 sur 4 : écrite en 20261218132840_platform_secret_et_mise_a_jour_des_comptes.sql.
-- ====================================================================================================

-- La base dit la même chose que le service sur qui obtient le secret d'un compte de connecteur et qui le met à jour
-- (droits d'accès, § Partage d'un compte de connecteur, § Sécurité et confidentialité). Jusqu'ici, `account_secret` et
-- `account_token` rendaient le chiffré à tout membre de l'organisation du compte (`member_orgs`), et
-- `accounts_update_admin` admettait la mise à jour par tout membre : la base ne calculait ni le niveau sur le compte, ni
-- le refus du compte personnel d'un membre parti (`owner_left`). Le service seul les appliquait.
--
-- Qui, dans le service :
-- - le secret et le jeton se lisent sous la session de la personne (`secretRow`, `tokenStore.read`) ou sous le rôle du
--   serveur à ses claims (`tokenStore.exclusive`), pour un compte que l'appel a résolu (`resolveAccount`,
--   `chooseAccount` : le niveau qu'exige la classe de la fonction, la lecture au moins ; jamais le compte personnel
--   d'une personne partie pour un autre qu'elle, `goneFor`), que la personne gère (`managedAccount` : la gestion, jamais
--   `owner_left`, pour la saisie du secret et la sonde), ou qui est le sien (`ownConsentCredential`) ;
-- - la mise à jour d'un compte ne court que sous le rôle du serveur (`authenticated` n'a aucun droit `UPDATE` sur
--   `accounts` depuis 20261019130000) : par qui gère le compte (`managedAccount`) pour le libellé, la description,
--   l'état actif ou désactivé, le secret saisi, les réglages et l'origine du secret (`updateAccount`, `disableAccount`,
--   `enableAccount`, `setAccountSecret`), et par la personne pour son propre consentement (`keepConsent`) ; pendant un
--   appel, par qui se sert du compte, pour les jetons renouvelés, le jeton de rafraîchissement qui tourne, les droits
--   accordés (`tokenStore.write`) et le consentement qui ne vaut plus (`revoked` : `status` `error` et sa raison).
--
-- 1. `uses_account(compte)`, nouvelle, `security definer`, à `authenticated` : l'appelant (`auth.uid()`) se sert du
--    compte, comme un appel le résout : niveau 1 au moins (`account_level_of`), et ce n'est pas le compte personnel d'une
--    personne partie, sauf pour elle (`account_owner_left`).
-- 2. `account_secret(compte)` et `account_token(compte)`, mêmes signatures : le chiffré à qui se sert du compte
--    (`uses_account`), null sinon. Privilèges redits.
-- 3. `accounts_update_admin` (même nom) : la ligne d'un compte dont l'appelant se sert (`uses_account`), dans une
--    organisation qu'il atteint.
-- 4. `accounts_update_guard`, déclencheur `before update` : sous une session (`authenticated` ou `platform_server`), le
--    changement du libellé, de la description, des réglages, de l'origine du secret, ou de l'état et de sa raison vers
--    autre chose que `error`, exige la gestion du compte (`manages_account`) et un compte qui n'est pas celui d'un membre
--    parti (`42501`). Les jetons, le secret et ses champs, les droits accordés et le passage à `error` restent à qui se
--    sert du compte, comme pendant un appel. Une connexion privilégiée et les fonctions `security definer` qui écrivent
--    un compte (`mark_account`, `record_account_probe`, `forget_account_probe`, les libérations de sièges) ne sont pas
--    jugées.
--
-- Aucune table, colonne ni index. Le paquet sans elle : le service décide de même, la base admet plus large sous le rôle
-- du serveur. Rien à relancer avant. Un seul bloc ROLLBACK en fin de fichier.

-- 1. L'appelant se sert du compte.
CREATE FUNCTION platform.uses_account(p_account uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select platform.account_level_of((select auth.uid()), p_account) >= 1
     and not exists (select 1 from platform.accounts a
                      where a.id = p_account and a.owner_user_id is distinct from (select auth.uid())
                        and platform.account_owner_left(a.id))
$$;

REVOKE ALL ON FUNCTION platform.uses_account(p_account uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.uses_account(p_account uuid) FROM anon;
GRANT EXECUTE ON FUNCTION platform.uses_account(p_account uuid) TO authenticated;

-- 2. Le chiffré du secret et du jeton, à qui se sert du compte.
CREATE OR REPLACE FUNCTION platform.account_secret(p_account uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select a.secret_ciphertext from platform.accounts a
   where a.id = p_account and platform.uses_account(a.id)
$$;

REVOKE ALL ON FUNCTION platform.account_secret(p_account uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.account_secret(p_account uuid) FROM anon;
GRANT EXECUTE ON FUNCTION platform.account_secret(p_account uuid) TO authenticated;

CREATE OR REPLACE FUNCTION platform.account_token(p_account uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select a.token_ciphertext from platform.accounts a
   where a.id = p_account and platform.uses_account(a.id)
$$;

REVOKE ALL ON FUNCTION platform.account_token(p_account uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.account_token(p_account uuid) FROM anon;
GRANT EXECUTE ON FUNCTION platform.account_token(p_account uuid) TO authenticated;

-- 3. La mise à jour d'un compte, à qui s'en sert.
DROP POLICY IF EXISTS accounts_update_admin ON platform.accounts;
CREATE POLICY accounts_update_admin ON platform.accounts FOR UPDATE TO authenticated USING (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.uses_account(id))) WITH CHECK (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.uses_account(id)));

-- 4. Ce que seul qui gère le compte change.
CREATE FUNCTION platform.accounts_update_guard() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if current_user not in ('authenticated', 'platform_server') then
    return new;
  end if;
  if (new.label, new.description, new.settings, new.secret_origin) is distinct from (old.label, old.description, old.settings, old.secret_origin)
     or (new.status is distinct from old.status and new.status <> 'error')
     or (new.status_reason is distinct from old.status_reason and new.status <> 'error') then
    if not platform.manages_account(old.id) or platform.account_owner_left(old.id) then
      raise exception 'platform.accounts: changing account % is reserved to whoever manages it', old.id
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

REVOKE ALL ON FUNCTION platform.accounts_update_guard() FROM PUBLIC;

CREATE TRIGGER accounts_update_guard BEFORE UPDATE ON platform.accounts FOR EACH ROW EXECUTE FUNCTION platform.accounts_update_guard();

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop trigger accounts_update_guard on platform.accounts ; drop function platform.accounts_update_guard() ;
--   drop policy accounts_update_admin on platform.accounts, puis sa création telle que l'écrit
--     20260928100000_platform_base_v1.sql (`member_orgs` seul) ;
--   create or replace function platform.account_token(uuid) … : le corps de 20261008090000_platform_comptes_a_champs.sql
--     (`member_orgs`), mêmes droits ; de même pour platform.account_secret(uuid), le corps de
--     20261006090000_platform_connecteurs.sql ;
--   drop function platform.uses_account(uuid).

-- ====================================================================================================
-- Partie 3 sur 4 : écrite en 20261218145420_platform_rangement_juge_en_base.sql.
-- ====================================================================================================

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

-- ====================================================================================================
-- Partie 4 sur 4 : écrite en 20261219002105_platform_etat_et_secret_d_un_compte.sql.
-- ====================================================================================================

-- L'état d'un compte de connecteur et son secret, tels que les écrit qui s'en sert sans le gérer (droits d'accès,
-- § Partage d'un compte de connecteur ; suite de 20261218132840). Pendant un appel, le service n'écrit l'état d'un
-- compte que pour le passer à reconnecter quand son consentement ne vaut plus (`revoked`, `account-secret.ts`), et
-- seulement depuis `active` : un compte désactivé (par qui le gère, ou au retrait d'un siège ou d'un membre, avec sa
-- raison) le reste, sa raison gardée. Il range un jeton renouvelé et, avec lui, un jeton de rafraîchissement qui tourne
-- (`tokenStore.write`) : le secret change, ses champs restent ou s'étendent (un jeton de rafraîchissement rendu pour
-- la première fois), jamais il ne s'efface. Jusqu'ici `accounts_update_guard` admettait de qui se sert du compte tout
-- passage à `error`, depuis n'importe quel état, tout changement de la raison d'un compte en `error`, et tout secret,
-- un secret effacé compris.
--
-- `accounts_update_guard`, sur le corps de 20261218132840 (partie 4), seule fonction recréée : sous une session
-- (`authenticated` ou `platform_server`), exigent en plus la gestion du compte (`manages_account`), hors compte d'un
-- membre parti : tout changement de l'état ou de sa raison autre que le passage de `active` à `error` ; l'effacement du
-- secret (`secret_ciphertext` à null) ; des champs du secret (`secret_fields`) qui ne contiennent plus tous les
-- précédents. Le reste à l'identique : libellé, description, réglages, origine du secret à qui gère ; jetons, droits
-- accordés, secret remplacé et champs qui s'étendent à qui se sert du compte ; une connexion privilégiée et les fonctions
-- `security definer` (`mark_account`, `record_account_probe`, `forget_account_probe`, les libérations de sièges) ne sont
-- pas jugées.
--
-- Aucune table, colonne, policy ni index ; même signature, privilèges redits. Le paquet sans elle : le service ne passe
-- à reconnecter qu'un compte actif, la base admet plus large sous le rôle du serveur. Rien à relancer avant. Un seul
-- bloc ROLLBACK en fin de fichier.

CREATE OR REPLACE FUNCTION platform.accounts_update_guard() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if current_user not in ('authenticated', 'platform_server') then
    return new;
  end if;
  if (new.label, new.description, new.settings, new.secret_origin) is distinct from (old.label, old.description, old.settings, old.secret_origin)
     or ((new.status, new.status_reason) is distinct from (old.status, old.status_reason)
         and not (old.status = 'active' and new.status = 'error'))
     or (new.secret_ciphertext is null and old.secret_ciphertext is not null)
     or not (old.secret_fields <@ new.secret_fields) then
    if not platform.manages_account(old.id) or platform.account_owner_left(old.id) then
      raise exception 'platform.accounts: changing account % is reserved to whoever manages it', old.id
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

REVOKE ALL ON FUNCTION platform.accounts_update_guard() FROM PUBLIC;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   create or replace function platform.accounts_update_guard() … : le corps de
--     20261218132840_platform_secret_et_mise_a_jour_des_comptes.sql (partie 4), même `search_path`, propriétaire et droits.
