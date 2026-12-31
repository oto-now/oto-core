## [2026-12-31] — `auth:settings --open-signup` : sans le hook d'inscription
**Quoi :** l'option désactive le hook qui refuse tout compte sans invitation et garde « Confirm email » ; le plan le dit. Sans elle, rien ne change.
**Pourquoi :** un hôte à inscription ouverte, ou dont l'ERP crée les comptes, retirait ce hook à la main.
**Fichiers :** `scripts/supabase-auth-settings.mjs`, `packages/plateforme/README.md`, `docs/exploitation/installer-un-hote.md`, `tests/unit/supabase-auth-settings.test.ts`
