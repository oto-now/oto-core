-- Débrancher le compte d'un autre sans le gérer (`docs/conception/droits-d-acces.md` § Compte jamais partagé ; proposé).
-- Un connecteur peut déclarer que ses comptes ne se partagent jamais (`accountsNeverShared`) : l'administrateur n'a alors
-- aucun niveau sur le compte d'un membre, que les gardes de `platform.accounts` lui refusent donc de modifier.
--
-- `disconnect_account(compte)` : `disconnectUnsharedAccount` (`server/connectors/unshared-accounts.ts`), une fois décidé
-- par le service. À qui administre l'organisation du compte (`is_org_admin`), relu ici : passe le compte `disabled`, rien
-- d'autre (ni secret, ni identifiant chez le tiers, ni règle). Rend `false` sans rien écrire sinon (compte inconnu, d'une
-- organisation que l'appelant n'administre pas). Réservée au rôle du serveur : la base ne connaît pas la déclaration du
-- connecteur, le service seul dit que ce compte est de ceux qu'on débranche ainsi.
--
-- Additif : aucune table, colonne, policy ni index. S'applique avant le code qui l'appelle.
CREATE FUNCTION platform.disconnect_account(p_account uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update platform.accounts a
     set status = 'disabled'
   where a.id = p_account and platform.is_org_admin(a.org_id);
  return found;
end;
$$;

REVOKE ALL ON FUNCTION platform.disconnect_account(p_account uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.disconnect_account(p_account uuid) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop function platform.disconnect_account(uuid) ;
--   (et `server/connectors/unshared-accounts.ts` ne débranche plus aucun compte).
