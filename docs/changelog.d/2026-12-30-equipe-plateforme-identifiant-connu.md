## [2026-12-30] — `platform:staff add` nomme les identifiants déjà connus d'un email
**Quoi :** en mode OIDC, quand l'émetteur connaît déjà une ou plusieurs personnes dont une ligne `members` porte l'email, `add <email>` n'écrit rien (code 1), les liste avec leur nom et leur dernière connexion, et demande `--user`. Aucune : identifiant neuf, comme avant.
**Pourquoi :** la ligne naissait sous un identifiant neuf, que le sujet déjà lié ne rejoint jamais : le MCP admin refusait la personne, sans que la commande le dise.
**À faire :** une personne ajoutée ainsi et toujours refusée : `pnpm platform:staff remove <email>`, puis `add <email>`, puis `add <email> --user <identifiant>`.
**Fichiers :** `scripts/platform-staff.mjs`, `tests/integration/platform-staff-user.test.ts`, `docs/conception/identite-et-connexion.md`, `packages/plateforme/README.md`.
