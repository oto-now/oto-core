## [2027-01-02] — Connecteurs : l'application OAuth d'une organisation chez un tiers à régions
**À appliquer :** la migration `20270102080000_platform_regions_d_une_application_oauth`, avant le code.
**Quoi :** un connecteur peut donner une adresse par région à la connexion et à l'API ; l'administrateur choisit la région avec l'application. L'organisation du tiers se lit à sa propre adresse, accompagne chaque appel si le connecteur le déclare, et un administrateur peut l'oublier sans ressaisir le secret. Un compte garde l'organisation sous laquelle il a été rangé.
**Pourquoi :** certains tiers ont un hôte par région et une API à un autre hôte que la connexion ; chacun peut y connecter son propre compte.
**Fichiers :** `packages/plateforme/server/connectors/{login-region,consent-address,oauth-user,consent-identity,provider-organization,token-error-codes}.ts`, `packages/plateforme/ui/admin/connecteurs/`, `docs/conception/application-oauth-d-une-organisation.md`.
