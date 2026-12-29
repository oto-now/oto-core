## [2026-12-28] — Compte hébergé : le retour nomme le compte à lier
**Quoi :** au retour d'un branchement hébergé, le compte à lier est celui dont le tiers rend l'identifiant dans l'adresse, sous le nom d'`accountIdentity`. Sans identifiant, seul un compte déjà à la personne se relie ; tout autre retour refuse (`no_candidate`) et demande de recommencer. Aucune migration.
**Pourquoi :** le tiers rend cet identifiant à chaque succès.
**Fichiers :** `packages/plateforme/server/connectors/hosted-link.ts`, `packages/plateforme/README.md`, `docs/conception/connecteurs-et-comptes.md`, `tests/unit/connectors-hosted.test.ts`, `tests/integration/{comptes-rattaches,garde-des-sieges}.test.ts`.
