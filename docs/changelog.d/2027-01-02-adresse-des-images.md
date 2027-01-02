## [2027-01-02] — Images d'une page : une adresse `https`, à l'écriture comme en texte
**À appliquer :** rien ; aucune migration.
**Quoi :** `write` et l'écran n'ajoutent une image extérieure qu'à une adresse `https` ; ses parenthèses, guillemets, chevrons et blancs s'écrivent `%XX`. Une image d'avant à une autre adresse reste dans sa page : `read` écrit `not-an-https-address` à sa place, et la récrire telle que lue la garde. Un fichier importé garde en texte l'image qui ne convient pas. Un export garde l'adresse stockée.
**Pourquoi :** l'écran n'affiche qu'une image `https` ; l'écriture en acceptait d'autres, sans le dire.
**Fichiers :** `packages/plateforme/schemas/image-address.ts`, `packages/plateforme/server/nodes/write-images.ts`, `write-files.ts`, `packages/plateforme/schemas/blocks-render.ts`, `docs/conception/lecture-et-ecriture-des-pages.md`.
