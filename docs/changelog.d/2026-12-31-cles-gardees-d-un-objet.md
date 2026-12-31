## [2026-12-31] — Connecteurs décrits : `output.keep`, les clés gardées d'un objet embarqué
**Quoi :** un objet embarqué dans une réponse (le patient d'une facture) ne garde que les clés que la description liste. Absent ou d'une autre forme, il fait échouer l'appel, sauf si `keepOptional` le dit facultatif ; d'une écriture, le refus dit que l'action a pu aboutir.
**Pourquoi :** `strip` retire des champs un par un ; un champ que le tiers ajoute, ou un objet qu'il renomme, sortait vers l'assistant.
**Fichiers :** `packages/plateforme/server/connectors/{output,engine,declaration,definition,file-output}.ts`, `docs/conception/connecteurs-et-comptes.md`.
