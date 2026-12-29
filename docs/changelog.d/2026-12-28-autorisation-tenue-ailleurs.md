## [2026-12-28] — Ne pas effacer un compte dont l'autorisation ne se révoque pas d'ici
**Quoi :** la déconnexion d'un compte et la suppression du compte d'un membre parti refusent (`not_enabled`, `revocation_unavailable`) quand le compte tient une autorisation chez un tiers et que ce processus ne déclare pas de quoi la révoquer ; rien n'est supprimé.
**Pourquoi :** deux instances peuvent partager une base sans déclarer les mêmes connecteurs ; le geste se finit depuis celle qui le déclare.
**Fichiers :** `server/connectors/disconnect.ts`, `server/connectors/departed-accounts.ts`.
