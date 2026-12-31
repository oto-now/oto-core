`20261019140000_platform_suppressions.sql` (faits affirmés, suite du lot 1) : `delete` révoqué à `authenticated`
(donc à `platform_server`) sur `orgs`, `accounts` et `connector_activations`, qu'aucun service ne supprime sous une
session ; leurs policies `orgs_delete_admin`, `accounts_delete_admin` et `connector_activations_delete_admin`
neutralisées (`false`, recréées sous leur nom : `check:migrations` refuse un `drop`). Une organisation et ses
comptes se suppriment par `oto-platform org delete`, les comptes d'une personne oubliée par `forget_user`. Les
tables où `authenticated` supprime encore sont la liste fermée de `tests/integration/role-du-serveur.test.ts`.
Aucune table, colonne ni fonction ; rien à relancer avant.
