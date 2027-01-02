## [2026-12-29] — Conteneur Office : la recherche du paquet chiffré par Node
**À appliquer :** rien.
**Quoi :** pour dire si un ancien conteneur Office range un document chiffré, `read {file}` cherche le nom du flux par la recherche native de Node, sans copier le fichier. Les réponses ne changent pas.
**Pourquoi :** une seule recherche d'octets, celle de Node.
**Fichiers :** `packages/plateforme/server/files/readers/archive.ts`, `tests/unit/lecteur-conteneur-ole.test.ts`.
