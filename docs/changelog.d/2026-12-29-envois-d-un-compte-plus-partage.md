## [2026-12-29] — Connecteurs : la liste des envois dit un compte qui n'est plus partagé
**Quoi :** un envoi fait depuis le compte d'une autre personne, qui ne le partage plus, se lit « compte qui n'est plus partagé avec vous » (`SendView.unshared`), sans son nom ; « compte supprimé » se dit à la personne qui tenait le compte.
**Pourquoi :** qui empruntait le compte n'a pas à savoir s'il existe encore, seulement qu'il ne l'a plus.
**Fichiers :** `packages/plateforme/server/connectors/sends.ts`, `packages/plateforme/schemas/connectors.ts`, `packages/plateforme/ui/admin/connecteurs/envois-du-compte.tsx`, `docs/conception/connecteurs-et-comptes.md`, `tests/integration/plafonds-d-un-compte-partage.test.ts`
