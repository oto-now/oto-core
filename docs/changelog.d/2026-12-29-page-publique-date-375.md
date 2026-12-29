## [2026-12-29] — La date de la page publique ne chevauche plus le bouton à 375 px
**À appliquer :** rien ; aucune migration.
**Quoi :** sous 640 px et sans fil d'Ariane, le titre, la date « Mis à jour le… » et le bouton s'empilent (`data-entete-empile="etroit"`). Au-dessus, la date reste à côté du titre.
**Pourquoi :** à 375 px, le bouton « Télécharger… » recouvrait la date dans l'en-tête d'une seule ligne.
**Fichiers :** `packages/plateforme/ui/public/page-publique.tsx`, `packages/plateforme/ui/ds/components/css/product.css`, `tests/integration/pages/page-publique.test.tsx`.
