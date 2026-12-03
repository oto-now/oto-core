### Hosts
- Migrations: `20261203120000_platform_jeton_d_invitation.sql` adds `invitations.token_hash`, the function `verify_invitation_token(email, token)` and recreates `hook_before_user_created`; apply it before deploying this version, or an emailed invitation fails.
- Server: in Supabase mode, `inviteMember` sends the magic link with `options.data.platform_invitation`, a random token (256 bits); the base keeps only its SHA-256 (`invitations.token_hash`).
- Supabase Auth: `hook_before_user_created` admits an address whose open invitation carries a token only on that token, read in `user_metadata.platform_invitation`; the metadata alone admits nothing.
- Supabase Auth: an open invitation without a token (written before this version, sent in OIDC mode, or registered without email) still admits its address, as before.
- Supabase Auth: a host that writes its own `before_user_created` hook calls `platform.verify_invitation_token(email, token)`, granted to `supabase_auth_admin` only; it is true for an open invitation of that address and token.
