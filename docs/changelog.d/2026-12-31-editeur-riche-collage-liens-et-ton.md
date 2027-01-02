## [2026-12-31] — Éditeur riche : un lien collé perd ses caractères invisibles, un encart collé en markdown garde son ton
**Quoi :** les caractères invisibles sont aussi retirés de l'adresse d'un lien collé. Un markdown collé sans HTML relit `> [!INFO]` comme le ton d'un encart, au lieu d'en faire du texte.
**Pourquoi :** l'adresse d'un lien s'écrit dans le markdown enregistré ; et le markdown que la copie d'oto écrit doit se relire tel quel.
**Fichiers :** `packages/plateforme/ui/noeud/editeur-riche/{collage,invisibles}.ts`, `tests/unit/ui-editeur-riche-collage.test.ts`.
