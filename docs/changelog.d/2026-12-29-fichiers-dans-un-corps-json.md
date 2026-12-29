## [2026-12-29] — Connecteurs : des fichiers encodés dans un corps JSON
**Quoi :** `request.inlineFiles` est exécuté : chaque fichier qu'un argument nomme part en base64 dans le corps JSON, sous l'objet que le tiers attend ; `first` place un texte devant les fichiers, dans la même liste.
**Pourquoi :** la pièce jointe d'un courriel et les images données à un modèle se passent ainsi chez plusieurs tiers ; l'agent ne donne que des identifiants, jamais les octets.
**Fichiers :** `packages/plateforme/server/connectors/{inline-files,inline-files-declaration,inline-files-type,bounded-files,message-call,engine,declaration}.ts`, `docs/conception/connecteurs-et-comptes.md`, `tests/unit/connectors-inline-files.test.ts`.
