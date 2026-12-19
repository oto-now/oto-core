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
