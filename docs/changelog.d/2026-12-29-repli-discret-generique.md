## [2026-12-29] — UI : un repli discret sous une classe générique
**Quoi :** `RepliDiscret` porte `.oto-repli` au lieu de `.oto-diagramme-code`, et les deux diagrammes « Voir le code » l'emploient au lieu de recopier leur `<details>`. Le HTML rendu reste le même, à la classe près.
**Pourquoi :** le repli discret sert aussi à d'autres contenus que les diagrammes ; une classe au nom générique décrit son usage sans le limiter aux schémas.
**Fichiers :** `packages/plateforme/ui/components/repli-discret.tsx`, `packages/plateforme/ui/ds/components/css/{misc,editeur-riche}.css`, `packages/plateforme/ui/noeud/{diagramme-mermaid,editeur-riche/diagramme-de-la-vue}.tsx`, `tests/editeur-riche/{gouttiere,recette}.spec.ts`
