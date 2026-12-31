## [2026-12-31] — CLI : activer un connecteur pour une organisation
**Quoi :** `oto-platform connectors activate <nom>`, à blanc sans `--apply` : le geste et le journal de la route, au nom de `--by`.
**Pourquoi :** un hôte qui prépare un espace par script devait passer par HTTP, avec la session d'un administrateur.
**Fichiers :** `packages/plateforme/{cli/connectors-activate.mjs,server/connectors/operator-activation.ts}`, `docs/conception/connecteurs-et-comptes.md`.
