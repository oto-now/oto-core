## [2026-12-29] — Connecteurs : le contrôle d'un partage hors des boucles d'imports du catalogue
**Quoi :** l'adresse de la page de connexion se construit dans `connect-url.ts`, et `CatalogRegistrationError` a son module, `registration-error.ts` (`erp.ts` la rend toujours). Aucun changement de comportement.
**Pourquoi :** `rules.ts` lit le rappel et le texte à accepter, et le catalogue lit `rules.ts` : le registre ne doit entrer dans aucun cycle.
**Fichiers :** `packages/plateforme/server/connectors/{connect-url,connect-link,connect-function,connect-page,hosted-terms,hosted-terms-declaration,shared-terms,sharing-notice}.ts`, `packages/plateforme/server/catalog/{registration-error,erp}.ts`, `tests/unit/connect-link.test.ts`
