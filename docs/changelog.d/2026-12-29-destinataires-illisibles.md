## [2026-12-29] — Export d'une personne : les destinataires illisibles sont comptés
**Quoi :** l'archive d'une personne dont un destinataire ne se déchiffre pas est dite incomplète à l'opérateur, dans la notice et au manifeste ; la commande sort à 1, essai à blanc compris.
**Pourquoi :** une clé de coffre qui n'est pas celle de l'instance se voit avant de remettre l'archive.
**Fichiers :** `packages/plateforme/cli/{hosted-sends,org-export,org-folder,org-write}.mjs`, `packages/plateforme/server/connectors/exported-sends.ts`, `tests/integration/envois-dans-l-archive.test.ts`.
