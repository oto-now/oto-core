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
