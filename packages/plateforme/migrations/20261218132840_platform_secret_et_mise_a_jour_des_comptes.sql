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
