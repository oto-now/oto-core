## [2026-12-29] — Partage : le champ d'ajout montre la liste au clic
**À appliquer :** rien ; aucune migration.
**Quoi :** un clic dans « Ajouter une personne ou une équipe », ou ↓, montre qui on peut ajouter, avant toute saisie : vingt réponses au plus, puis une invitation à taper un nom. Échap, un clic ailleurs ou la tabulation la referme. Vaut pour le partage d'une page, l'ajout et le partage d'un connecteur, et l'attribution d'un siège.
**Pourquoi :** le champ prenait le focus sans rien montrer ; il fallait deviner qu'une lettre ouvrait la liste.
**Fichiers :** `packages/plateforme/ui/noeud/{champ-d-ajout-d-acces.tsx,libelles-du-partage.ts}`, `docs/conception/ecrans-d-un-contenu.md`, `tests/integration/components/{champ-d-ajout-d-acces,partager}.test.tsx`.
