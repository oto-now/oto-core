-- Migration : platform_deconnexion_des_comptes
-- Description : déconnecter et supprimer un compte à consentement (`docs/conception/connecteurs-et-comptes.md`
-- § Déconnecter et supprimer).
--   1. `accounts.provider_grant` : l'empreinte de l'autorisation donnée chez le tiers (son adresse de révocation, ce
--      qu'il révoque d'un coup, l'identifiant stable du compte chez lui), posée au consentement par le serveur. Deux comptes qui la partagent,
--      quelles que soient leur personne et leur organisation, tombent ensemble quand le tiers révoque l'un d'eux. Nulle :
--      un connecteur sans révocation, ou un compte connecté avant cette migration. Accordée en lecture à aucun rôle client.
--   2. `account_disconnection(compte)` : ce qu'il faut au serveur pour déconnecter un compte personnel, à qui le gère ou
--      administre le départ de sa personne ; dit si un autre compte tient à la même autorisation, jamais lequel.
--   3. `delete_disconnected_account(compte)` : la suppression, par qui gère le compte d'un membre présent.
--   4. `forget_provider_grant(compte, raison)` : une autorisation révoquée chez le tiers par son titulaire ; les jetons de
--      tous les comptes qui y tenaient s'effacent, ils restent à reconnecter.
-- Les trois fonctions sont réservées au rôle du serveur : elles jugent des comptes d'autres organisations ou écrivent un
-- fait venu du tiers. Additive : une colonne nullable, un index, trois fonctions. Le paquet précédent sert sur cette base.
SET LOCAL lock_timeout = '5s';

-- 1. L'empreinte de l'autorisation.
ALTER TABLE platform.accounts ADD COLUMN provider_grant text;
COMMENT ON COLUMN platform.accounts.provider_grant IS 'Empreinte de l''autorisation chez le tiers, posée au consentement ; jamais lue sous une session.';
GRANT UPDATE(provider_grant) ON TABLE platform.accounts TO platform_server;
CREATE INDEX accounts_provider_grant_idx ON platform.accounts USING btree (provider_grant) WHERE (provider_grant IS NOT NULL);

-- 2. Ce que lit une déconnexion. `shared` compte tout compte qui garde un secret ou un jeton, désactivé compris : il
--    pourrait resservir. Aucune ligne : compte inconnu, d'une équipe ou de l'organisation, relié chez un tiers, ou que
--    l'appelant ne gère pas.
CREATE FUNCTION platform.account_disconnection(p_account uuid)
    RETURNS TABLE(provider_grant text, secret text, token text, shared boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select a.provider_grant, a.secret_ciphertext, a.token_ciphertext,
         a.provider_grant is not null and exists (
           select 1 from platform.accounts b
            where b.provider_grant = a.provider_grant and b.id <> a.id
              and (b.secret_ciphertext is not null or b.token_ciphertext is not null))
    from platform.accounts a
   where a.id = p_account and a.owner_kind = 'user' and a.linked_id is null
     and (platform.may_clean_departed_account(a.id)
          or (platform.manages_account(a.id) and not platform.account_owner_left(a.id)))
$$;

REVOKE ALL ON FUNCTION platform.account_disconnection(p_account uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.account_disconnection(p_account uuid) TO platform_server;

-- 3. La suppression par qui gère le compte. Ses règles, son journal des partages et ses messages simulés partent avec lui
--    (cascade) ; le journal des appels garde ses lignes. Le compte d'un membre parti : `delete_departed_account`.
CREATE FUNCTION platform.delete_disconnected_account(p_account uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform 1 from platform.accounts a where a.id = p_account and a.owner_kind = 'user' and a.linked_id is null for update;
  if not found or not platform.manages_account(p_account) or platform.account_owner_left(p_account) then
    return false;
  end if;
  delete from platform.accounts a where a.id = p_account;
  return true;
end;
$$;

REVOKE ALL ON FUNCTION platform.delete_disconnected_account(p_account uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.delete_disconnected_account(p_account uuid) TO platform_server;

-- 4. L'autorisation retirée par son titulaire, sur son propre compte. La date du secret avance : un renouvellement en cours
--    ne range plus rien. Un compte désactivé le reste.
CREATE FUNCTION platform.forget_provider_grant(p_account uuid, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_grant text;
begin
  select a.provider_grant into v_grant
    from platform.accounts a
   where a.id = p_account and a.owner_kind = 'user' and a.owner_user_id = (select auth.uid());
  if not found then
    raise exception 'platform.accounts: only its owner withdraws the authorization of an account' using errcode = '42501';
  end if;
  update platform.accounts a
     set secret_ciphertext = null, secret_fields = '{}'::text[], secret_updated_at = now(),
         token_ciphertext = null, token_expires_at = null, token_obtained_at = null, granted_scopes = null, provider_grant = null,
         status_reason = case when a.status = 'active' then p_reason else a.status_reason end,
         status = case when a.status = 'active' then 'error' else a.status end
   where a.id = p_account or a.provider_grant = v_grant;
end;
$$;

REVOKE ALL ON FUNCTION platform.forget_provider_grant(p_account uuid, p_reason text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.forget_provider_grant(p_account uuid, p_reason text) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop function platform.forget_provider_grant(uuid, text) ;
--   drop function platform.delete_disconnected_account(uuid) ;
--   drop function platform.account_disconnection(uuid) ;
--   drop index platform.accounts_provider_grant_idx ;
--   alter table platform.accounts drop column provider_grant.
