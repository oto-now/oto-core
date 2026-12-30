## [2026-12-29] — Ligne de commande emballée par un hôte : `org export` s'y charge
**Quoi :** la version du paquet est importée au lieu d'être lue sur le disque au chargement ; un essai emballe la ligne de commande hors du paquet et y charge chaque commande qu'un hôte lance ainsi. `esbuild`, déjà installé par vite, devient un outil d'essai déclaré.
**Pourquoi :** un hôte qui emballe la commande en un seul module n'a pas les fichiers voisins du paquet.
**Fichiers :** `packages/plateforme/cli/org-write.mjs`, `tests/unit/cli-emballee.test.ts`, `package.json`.
