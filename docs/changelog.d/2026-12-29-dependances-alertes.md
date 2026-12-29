## [2026-12-29] — Dépendances : versions corrigées
**Quoi :** vite passe de 7.3.1 à 7.3.8 (dépendance de développement du paquet), et le fichier de verrouillage monte les dépendances transitives signalées vers leur version corrigée, dans les plages déjà déclarées. esbuild passe de 0.27 à 0.28, plage que vite accepte. `@hono/node-server` monte en 1.19.18 ; le correctif qui demande sa version 2 n'est pas pris. Aucune dépendance d'exécution ni `peerDependencies` ne change.
**Pourquoi :** les alertes de sécurité ouvertes sur les dépendances du dépôt.
**Fichiers :** `packages/plateforme/package.json`, `pnpm-lock.yaml`.
