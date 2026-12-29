-- Migration : platform_depart_et_connecteur_ferme
-- Description : le compte personnel d'un membre parti suit la règle des connecteurs fermés à l'équipe plateforme
-- (`docs/conception/acces-de-l-equipe-plateforme.md` § Les connecteurs fermés). Deux fonctions remplacées, même
-- signature et mêmes droits :
--   1. `may_clean_departed_account(compte)` : l'administrateur de l'organisation, ou l'équipe plateforme sous un accès en
--      cours, sauf, pour qui est ou a été de l'équipe plateforme, le compte d'un autre d'un connecteur qui lui est fermé
--      dans cette organisation (`closed_connectors_for`, la question que pose `account_level_of`). Le retrait d'un partage
--      (`access_rules_delete_manager`) et la révocation chez le tiers (`account_disconnection`) la lisent.
--   2. `delete_departed_account(compte)` : le droit est celui de `may_clean_departed_account` ; le verrou 7901, la
--      relecture sous le verrou de la ligne et la suppression ne changent pas.
-- Aucune table, colonne, policy ni ligne. Le paquet précédent sert sur cette base.
SET LOCAL lock_timeout = '5s';

-- 1. Le droit sur le compte personnel d'une personne partie (`departedAccountCleanup`).
CREATE OR REPLACE FUNCTION platform.may_clean_departed_account(p_account uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (select 1 from platform.accounts a
                  where a.id = p_account and a.owner_kind = 'user' and platform.is_org_admin(a.org_id)
                    and not exists (select 1 from platform.members m where m.org_id = a.org_id and m.user_id = a.owner_user_id)
                    and (a.owner_user_id = (select auth.uid())
                         or a.connector not in (select c.connector from platform.closed_connectors_for(a.org_id, (select auth.uid())) c(connector))))
$$;

REVOKE ALL ON FUNCTION platform.may_clean_departed_account(p_account uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.may_clean_departed_account(p_account uuid) TO authenticated;

-- 2. La suppression, à qui en a le droit.
CREATE OR REPLACE FUNCTION platform.delete_departed_account(p_account uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_org uuid;
  v_owner uuid;
begin
  select a.org_id, a.owner_user_id into v_org, v_owner
    from platform.accounts a
   where a.id = p_account and platform.may_clean_departed_account(a.id);
  if not found then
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

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   create or replace function platform.delete_departed_account(uuid), puis platform.may_clean_departed_account(uuid),
--     tels que les écrit 20261218100938_v3_2_0.sql.
