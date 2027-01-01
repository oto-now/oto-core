## [2027-01-01] — File de travail : les lignes mises de côté, à l'écran
**À appliquer :** une page hôte qui lit la grille passe `setAside: reglages.misesDeCote` aux deux lectures.
**Quoi :** le pied du tableau compte les lignes mises de côté et filtre sur elles ; la cellule clé dit le motif.
**Pourquoi :** une personne suit depuis l'écran ce que la file a mis de côté.
**Fichiers :** `packages/plateforme/{ui/tableau,server/tables,schemas}/`, `src/app/(dashboard)/n/[...chemin]/page.tsx`, `docs/conception/{tableaux,file-de-travail-et-revue}.md`.
