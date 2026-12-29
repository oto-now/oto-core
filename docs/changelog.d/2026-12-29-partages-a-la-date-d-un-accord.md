## [2026-12-29] — Connecteurs : lire les partages en place à la date d'un accord
**Quoi :** la documentation d'`oto-platform agreements read` dit comment lire, dans `shares`, les partages en place à la date d'un accord (bénéficiaire, niveau, date), ceux d'avant l'accord compris. Un essai le tient, compte en service et compte supprimé. Aucun changement de code.
**Pourquoi :** la preuve d'un accord se lit avec les partages qu'il couvre.
**Fichiers :** `docs/conception/connecteurs-et-comptes.md`, `packages/plateforme/{README.md,cli/{agreements-read,usage}.mjs}`, `tests/integration/trace-des-partages.test.ts`
