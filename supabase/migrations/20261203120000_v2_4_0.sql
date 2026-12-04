-- Version 2.4.0 du paquet (un seul fichier de migration par version publiée, database-patterns.md § Règles) :
-- la migration ajoutée depuis la version précédente, réunies au contenu identique, dans l'ordre
-- de leurs horodatages, chacune précédée d'une bannière qui nomme son fichier d'origine. Aucune ligne n'est changée.

-- ====================================================================================================
-- Partie 1 sur 1 : écrite en 20261203120000_platform_jeton_d_invitation.sql.
-- ====================================================================================================

-- Le jeton d'une invitation (mode Supabase, identité et connexion) : `inviteMember` passe au lien magique une valeur
-- tirée au hasard (`platform_invitation`, 256 bits), que Supabase Auth range dans les métadonnées du compte qu'il crée ;
-- la base n'en garde que l'empreinte (`invitations.token_hash`, SHA-256 en hexadécimal). La fonction
-- `verify_invitation_token(email, valeur)`, accordée au seul `supabase_auth_admin`, dit si le couple répond à une
-- invitation ouverte ; le hook `hook_before_user_created` (corps de `20261122184838`) l'appelle : une invitation qui
-- porte une empreinte n'admet que sa valeur, une invitation ouverte sans empreinte (écrite avant, ou inscrite sans
-- email) reste admise par l'adresse. Additive, aucune ligne réécrite ; le paquet sans elle échoue à l'invitation par
-- email (colonne absente). Rien à relancer avant.

-- a. L'empreinte du jeton d'une invitation partie par le lien magique ; nulle pour une invitation écrite avant, envoyée
--    en mode OIDC ou inscrite sans email. Écrite par `inviteMember` sous la session de qui invite.
ALTER TABLE platform.invitations ADD COLUMN token_hash text;

ALTER TABLE platform.invitations
    ADD CONSTRAINT invitations_token_hash_check CHECK ((token_hash ~ '^[0-9a-f]{64}$'::text));

GRANT INSERT(token_hash) ON TABLE platform.invitations TO authenticated;

-- b. Le couple (adresse, valeur) répond-il à une invitation ouverte qui porte l'empreinte de cette valeur ? Pour le hook
--    du paquet et celui d'un hôte (`supabase_auth_admin`) : la métadonnée d'un compte est écrite par qui le demande, sa
--    seule présence n'admet rien. Valeur absente ou vide, adresse nulle : faux.
CREATE FUNCTION platform.verify_invitation_token(p_email text, p_token text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select coalesce(p_token <> '', false) and exists (
    select 1 from platform.invitations i
     where i.email = lower(trim(p_email))
       and i.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
       and i.accepted_at is null and i.declined_at is null and i.revoked_at is null
       and (i.expires_at is null or i.expires_at > now())
  )
$$;

REVOKE ALL ON FUNCTION platform.verify_invitation_token(p_email text, p_token text) FROM PUBLIC;

-- Rôle propre à Supabase, comme pour le hook dans la ligne de base : sur un Postgres sans Supabase, rien n'est accordé.
do $$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'supabase_auth_admin') then
    GRANT EXECUTE ON FUNCTION platform.verify_invitation_token(p_email text, p_token text) TO supabase_auth_admin;
  end if;
end
$$;

-- c. Le hook d'inscription : une invitation ouverte qui porte une empreinte n'admet que sa valeur, lue dans les
--    métadonnées du compte demandé ; une invitation ouverte sans empreinte admet l'adresse, comme avant (le reste du
--    corps est celui de `20261122184838_platform_attente_sans_echeance.sql` ; son droit à `supabase_auth_admin`, posé
--    par la ligne de base quand le rôle existe, reste).
CREATE OR REPLACE FUNCTION platform.hook_before_user_created(event jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_email text := lower(nullif(trim(event -> 'user' ->> 'email'), ''));
  v_token text := nullif(event -> 'user' -> 'user_metadata' ->> 'platform_invitation', '');
begin
  if v_email is not null and (
    platform.verify_invitation_token(v_email, v_token)
    or exists (
      select 1 from platform.invitations i
       where i.email = v_email and i.token_hash is null and i.accepted_at is null and i.declined_at is null
         and i.revoked_at is null and (i.expires_at is null or i.expires_at > now())
    )
  ) then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object('error', jsonb_build_object(
    'http_code', 403,
    'message', 'L''inscription se fait sur invitation. Demandez à un administrateur de votre organisation de vous inviter.'));
end;
$$;

REVOKE ALL ON FUNCTION platform.hook_before_user_created(event jsonb) FROM PUBLIC;

-- ROLLBACK: (jamais exécuté depuis le paquet) `hook_before_user_created` de
--   `20261122184838_platform_attente_sans_echeance.sql`, recréé tel quel, puis
--   `drop function platform.verify_invitation_token(text, text);`
--   `alter table platform.invitations drop column token_hash;`
