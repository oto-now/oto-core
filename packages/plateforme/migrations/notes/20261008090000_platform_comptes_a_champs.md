`20261008090000_platform_comptes_a_champs.sql` (version 1.5.0, comptes à plusieurs champs et réglages) : colonnes
d'`accounts` `settings` (`jsonb`, `{}`, un objet, contrôle `accounts_settings_check`), `secret_fields` (`text[]`,
`{}`), `secret_updated_at`, `token_ciphertext`, `token_expires_at`, `status_reason` (500 caractères au plus) ;
`secret_updated_at` reprend `updated_at` pour un secret déjà posé ; droits de colonnes à `authenticated`, sans
lecture de `token_ciphertext` ; `account_token(compte)`, `security definer`, `search_path` vide, révoquée à `public`
et `anon`, accordée à `authenticated` : le chiffré du jeton au seul membre de l'organisation du compte. Fusionnée
avec les deux précédentes avant le tag.
