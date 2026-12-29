## [2026-12-28] — Sièges : le siège se vérifie à chaque appel
**Quoi :** un appel servi par un compte rattaché d'un connecteur à sièges (`host_seats_max`) exige un siège valide de la propriétaire du compte (`forbidden`, `seat_required`), comme le branchement et la réactivation. Le plafond est relu chez l'hôte à chaque appel. Un hôte sans source de limites ne change pas. Aucune migration.
**Pourquoi :** la valeur du plafond chez l'hôte vaut pour chaque appel, comme pour le branchement et la réactivation.
**Fichiers :** `packages/plateforme/server/connectors/{seat-guard,linked-id,account-secret}.ts`, `packages/plateforme/README.md`, `docs/conception/{connecteurs-et-comptes,offres-de-l-hote}.md`, `tests/integration/{garde-des-sieges,travaux-en-tache-de-fond}.test.ts`.
