## [2026-12-28] — Une liste d'objets et un texte entier avant de demander l'accord
**Quoi :** deux genres de champ de plus dans `confirm.reads` : `rows`, une liste d'objets (destinataires, participants, pièces jointes) montrée ligne par ligne, et refusée si le service dit qu'elle continue ; `text`, un texte entier, HTML ou non.
**Pourquoi :** un service peut rendre un message en listes d'objets, que les genres `value` et `mail` ne montrent pas.
**Fichiers :** `packages/plateforme/server/connectors/{confirm-fields,confirm-read,definition}.ts`, `docs/conception/connecteurs-et-comptes.md`, `tests/unit/confirm-read.test.ts`, `tests/factories/confirm-reads.ts`.
