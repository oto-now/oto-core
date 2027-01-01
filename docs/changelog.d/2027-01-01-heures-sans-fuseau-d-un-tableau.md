## [2027-01-01] — Tableaux : dates et instants, deuxième lot
**À appliquer :** rien ; aucune migration.
**Quoi :** `time_zone` lit les heures écrites sans fuseau ; une heure double ou absente au changement d'heure est refusée ; l'import à l'écran lit à l'heure de Paris et l'annonce.
**Pourquoi :** un fichier dit rarement le fuseau de ses heures, et rien ne doit le deviner sans le dire.
**Fichiers :** `packages/plateforme/{schemas,server/tables,server/transfer,ui/coque}/`, `docs/conception/tableaux.md`.
