## [2026-12-29] — Connecteurs : le total des pièces jointes est contrôlé avant leur lecture
**Quoi :** les tailles connues de toutes les pièces jointes d'un message construit sont additionnées dans l'ordre de la liste avant toute lecture ; un total au-delà de `maxBytes` refuse l'appel sans télécharger les fichiers, et le contrôle des octets réellement lus reste en place.
**Pourquoi :** un appel trop lourd ne devait pas lire tous les fichiers pour le refus.
**Fichiers :** `packages/plateforme/server/connectors/{message-call,multipart}.ts`, `docs/conception/connecteurs-et-comptes.md`, `tests/unit/connectors-message.test.ts`.
