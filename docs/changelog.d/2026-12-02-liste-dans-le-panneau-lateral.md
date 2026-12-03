## [2026-12-02] — Panneau latéral : la liste des niveaux d'accès s'ouvre à sa place
**Quoi :** l'animation d'entrée de `.oto-drawer` passe de `both` à `backwards`, aux trois côtés. Dans le détail d'un connecteur, « Lire », « Lire et modifier »… ouvrent leur liste sous la pastille. Test : `tests/unit/ui-tokens.test.ts`.
**Pourquoi :** un `transform` animé qui persiste fait du panneau le bloc conteneur de ses éléments fixes. La liste du `Select`, placée aux coordonnées de la fenêtre, se posait hors du panneau, et la ligne surlignée, amenée à l'écran, faisait défiler tout le panneau vers la gauche.
**Fichiers :** `packages/plateforme/ui/ds/components/css/dialog.css`, `tests/unit/ui-tokens.test.ts`.
