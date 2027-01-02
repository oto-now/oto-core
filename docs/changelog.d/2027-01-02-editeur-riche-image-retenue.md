## [2027-01-02] — Éditeur riche : une image sans `https` rétablie ne bloque plus l'enregistrement
**À appliquer :** rien ; aucune migration.
**Quoi :** « Annuler » après la suppression d'une image à une ancienne adresse sans `https` la remet à l'écran sans l'envoyer : un message le dit sous la page, et le reste de la saisie s'enregistre.
**Pourquoi :** le service refusait toute l'écriture, et plus rien ne partait jusqu'au rechargement.
**Fichiers :** `packages/plateforme/ui/noeud/editeur-riche/document.ts`, `libelles.ts`.
