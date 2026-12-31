`20261231190000_platform_effacements.sql` (base et portabilité, § Effacements gardés hors de la base) : la table `platform.erasures`
(`kind`, `subject`, `at`, `sent_at`) et la ligne `platform.erasures_origin` (l'identifiant de la liste, l'endroit de la
base, `erasures_place()`), lecture fermée, sans clé étrangère ; vingt-neuf déclencheurs, sur dix-sept tables, qui y
inscrivent chaque effacement et chaque retrait d'accès dans sa transaction (`record_erasure`, `record_forgotten_person`,
`record_node_trash`, `record_node_move`, `record_access_rule`) ; `platform.empty_journal(org, avant)`, qu'aucun rôle de
session n'exécute ; `platform.purge_erasures()`, au rôle du
serveur seul, qui retire toute ligne de plus de 120 jours. Additive, aucune ligne réécrite. **Elle
s'applique avant le code qui s'en sert** : sans elle, `journal purge` s'arrête à sa dernière étape, les autres
faites, et dit d'appliquer les migrations. Le
paquet précédent marche avec, sauf `org export`, qui refuse une table inconnue, et `grants check`, qui sort en 3 (base plus
récente). `oto-platform erasures send` est facultative. Elle fait attendre un instant les
seules écritures sur les dix-sept tables ; 5 s d'attente d'un verrou au plus. Une table neuve dont une ligne ouvre un accès,
ou une nature neuve d'effacement, ajoute son déclencheur dans sa migration et sa nature dans `cli/erasures-kinds.mjs`.
Rollback dans le fichier.
