## [2027-01-01] — File de travail : mémoire de service et plafond de reprises
**À appliquer :** la migration `20270101120000` avant que le nouveau code serve, puis le code d'un trait sur tous les serveurs.
**Quoi :** `table.claim` sert la ligne la moins récemment servie ; trois réservations sans écriture la mettent de côté, une écriture la remet dans la file. Base et service seulement.
**Pourquoi :** une ligne qui n'aboutit pas revenait sans fin devant les autres.
**Fichiers :** `packages/plateforme/{server/tables,server/transfer,schemas,cli,migrations}/`, `scripts/demo/50-tableau.mjs`, `docs/conception/{tableaux,file-de-travail-et-revue}.md`.
