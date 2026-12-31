## [2026-12-31] — Connecteurs décrits : des clés gardées dans un objet déjà réduit
**Quoi :** une description peut borner un enregistrement emballé et l'objet qu'il embarque (`data`, puis `data.patient`). L'objet du dessous est réduit dans ce que celui du dessus garde ; l'ordre d'écriture ne change rien, et rien de ce qui est retiré ne revient.
**Pourquoi :** quand la réponse est emballée, `projection` ne va pas assez loin : un champ ajouté par le tiers à côté de l'objet réduit sortait encore.
**Fichiers :** `packages/plateforme/server/connectors/{output,definition}.ts`, `docs/conception/connecteurs-et-comptes.md`.
