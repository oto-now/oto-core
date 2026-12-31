## [2026-12-31] — Les anciennes signatures de `link_hosted_account` sont retirées
**Quoi :** la base ne garde que la signature à six paramètres, la seule que le code appelle depuis la 3.6.0. Celles à quatre et à cinq, qui l'appelaient, sont retirées par un retrait déclaré.
**Pourquoi :** elles ne servaient que le temps d'une montée (#351).
**Fichiers :** `packages/plateforme/migrations/20261231110000_platform_retrait_anciennes_liaisons.sql`, `packages/plateforme/droits/platform.json`, `tests/integration/{role-du-serveur,comptes-rattaches,garde-des-sieges,sieges-des-connecteurs}.test.ts`
