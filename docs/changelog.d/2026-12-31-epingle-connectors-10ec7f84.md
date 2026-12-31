## [2026-12-31] — Connecteurs : bibliothèque à jour, avec Nextmotion 7.0.0
**Quoi :** l'épingle de développement de `@otomata_tech/connectors` monte de `8530f162` à `10ec7f84` : dans Nextmotion 7.0.0, les ventes et l'agenda sortent par une liste blanche, à chaque niveau.
**Pourquoi :** les essais jouent les descriptions courantes, dont les premières qui imbriquent leurs clés gardées. Nextmotion n'a pas été essayé auprès du service réel.
**Hôtes :** un hôte qui déclare Nextmotion prend cette bibliothèque avec ce paquet : la 7.0.0 du paquet refuse cette description à la déclaration.
**Fichiers :** `package.json`, `packages/plateforme/package.json`, `pnpm-lock.yaml`, `.method/conventions/tech-stack.md`.
