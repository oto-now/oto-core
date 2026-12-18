-- Le compte personnel d'un membre parti (droits d'accès, § Partage d'un compte de connecteur ; décidé par Alexis le
-- 15/12/2026) : l'administrateur de l'organisation le supprime ou en retire les partages, sans jamais s'en servir. Le
-- retrait d'un partage ne demande rien à la base (`access_rules_delete_manager` admet un membre de l'organisation sur une
-- règle de compte). La suppression d'un compte reste fermée aux sessions (`accounts_delete_admin`, `20261019140000`) :
-- cette fonction est la seule porte, et elle n'ouvre que ce cas. Additif : aucune table, colonne, policy ni index. Un
-- seul bloc ROLLBACK en fin de fichier.

-- 1. `delete_departed_account(compte)` : `deleteAccount` (`server/connectors/departed-accounts.ts`), une fois décidé par
--    le service. Relit sous le verrou de la ligne du compte que l'appelant administre son organisation (`is_org_admin`,
--    accès plateforme en cours compris), que le compte est personnel et que sa personne n'est plus membre ; puis le
--    supprime, avec ses règles, son journal des partages et ses messages simulés (cascade ; le journal des appels garde
--    sa ligne, `account_id` mis à nul). Rend `false` sans rien écrire sinon (compte inconnu, d'une organisation que
--    l'appelant n'administre pas, d'une équipe ou de l'organisation, ou dont la personne est revenue) : le service relit
--    alors le compte pour dire pourquoi.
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
   where a.id = p_account and platform.is_org_admin(a.org_id)
   for update;
  if not found or v_kind <> 'user'
     or exists (select 1 from platform.members m where m.org_id = v_org and m.user_id = v_owner) then
    return false;
  end if;
  delete from platform.accounts a where a.id = p_account;
  return true;
end;
$$;

REVOKE ALL ON FUNCTION platform.delete_departed_account(p_account uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.delete_departed_account(p_account uuid) TO authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop function platform.delete_departed_account(uuid) ;
--   (et `server/connectors/departed-accounts.ts` ne supprime plus aucun compte).
