## [2026-12-30] — Pas de test avant l'ajout pour un jeton de rafraîchissement saisi
**Quoi :** la sonde à blanc refuse un connecteur `oauth2_refresh_token` (`no_probe`) avant tout envoi ; le formulaire d'ajout n'essaie plus la clé, dit pourquoi, et teste le compte une fois créé. « Tester » reste sur le compte enregistré.
**Pourquoi :** la sonde échangeait le jeton saisi sans garder le neuf ; chez un fournisseur qui fait tourner ses jetons, le compte enregistré ensuite était refusé (`invalid_grant`).
**Fichiers :** `packages/plateforme/server/connectors/{probe.ts,account-secret.ts}`, `packages/plateforme/schemas/connectors.ts`, `packages/plateforme/ui/admin/connecteurs/formulaire-d-ajout.tsx`, `packages/plateforme/README.md`, `docs/conception/connecteurs-et-comptes.md`, tests.
