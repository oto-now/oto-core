## [2026-12-29] — Une suppression qui révoque s'inscrit avant de partir
**Quoi :** `deleteOrganization` et `forgetPerson` écrivent une ligne « commencé » au journal de l'équipe plateforme avant la première demande de révocation au tiers ; elle ne s'écrit pas : rien n'est demandé ni supprimé. L'issue, réussie ou en échec, l'achève.
**Pourquoi :** une révocation ne se reprend pas ; arrêtée en plein geste, la commande ne laissait aucune trace.
**Fichiers :** `packages/plateforme/cli/{live-grants,org-delete,person-forget}.mjs`, `packages/plateforme/server/journal-marks.ts`.
