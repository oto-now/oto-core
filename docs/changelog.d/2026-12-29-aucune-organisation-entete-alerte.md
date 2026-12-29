## [2026-12-29] — « Aucune organisation » : l'hôte règle l'en-tête et l'alerte
**Quoi :** `AucuneOrganisation` prend deux props facultatives : `entete` remplace le titre de l'îlot, `alerte` remplace l'alerte affichée quand `resultat` est une erreur. Sans elles, le rendu ne change pas.
**Pourquoi :** le composant construit son îlot en interne, un hôte ne pouvait changer ni l'un ni l'autre.
**Fichiers :** `packages/plateforme/ui/identite/aucune-organisation.tsx`, `tests/integration/components/aucune-organisation.test.tsx`, `.method/conventions/component-registry.md`.
