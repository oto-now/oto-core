`20261231201500_platform_effacements_acces.sql` (base et portabilité, § Effacements gardés hors de la base) : quatorze
déclencheurs de plus, sur neuf tables, qui inscrivent dans `platform.erasures` un connecteur refermé à une organisation, rouvert ou changé
(`connector_openings`) ou fermé à l'équipe plateforme (`staff_closed_connectors`), une application OAuth retirée ou saisie de
nouveau (`private_connector_applications`, `org_oauth_applications`), une adresse retirée (`org_domains`), un accès de
l'équipe raccourci (`platform_grants.expires_at`), une autorisation à révoquer chez un tiers, puis réglée
(`pending_revocations`), un nom d'origine oublié (`node_origins`, `row_origins`). Deux fonctions neuves, `record_org_domain` et `record_forgotten_origin`,
qu'aucun rôle de session n'exécute. Ni table, ni colonne, ni ligne réécrite. **Elle s'applique avant de rejouer une liste
avec ce paquet, pas avant de le servir** : sans elle, l'application ne change pas et ces gestes ne s'inscrivent pas. Le paquet précédent marche avec ; son
`erasures replay` s'arrête sur une nature qu'il ne connaît pas : rejouer avec ce paquet ou un plus récent. Elle fait attendre un
instant les seules écritures sur les neuf tables ; 5 s d'attente d'un verrou au plus. Rollback dans le fichier.
