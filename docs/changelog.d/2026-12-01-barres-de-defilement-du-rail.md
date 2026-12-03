## [2026-12-01] — Rail : plus de barres de défilement natives en mode sombre
**Quoi :** `ui/ds/tokens/reset.css` ne pose `scrollbar-width` et `scrollbar-color` que sous `@supports not selector(::-webkit-scrollbar)`, sur `.oto` et chacun de ses éléments. Chrome et Edge rendent donc les barres fines du design system (`::-webkit-scrollbar`) dans le rail, au lieu de leur barre native à flèches. Test : `tests/unit/ui-tokens.test.ts`.
**Pourquoi :** Chrome ignore `::-webkit-scrollbar` sur un élément qui porte `scrollbar-color`, hérité de `.oto`. Et `scrollbar-width`, qui ne s'hérite pas, restait `auto` dans le rail. La barre native, flèches comprises, se voyait sur le fond sombre.
**Fichiers :** `packages/plateforme/ui/ds/tokens/reset.css`, `tests/unit/ui-tokens.test.ts`.
