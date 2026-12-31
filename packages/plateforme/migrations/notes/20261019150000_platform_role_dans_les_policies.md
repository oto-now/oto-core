`20261019150000_platform_role_dans_les_policies.sql` (faits affirmés, suite du lot 1) : les policies
`members_delete_admin`, `teams_delete_admin`, `team_members_delete_admin`, `org_domains_delete_admin` et
`orgs_update_admin` exigent le rôle que leur service exige (`is_org_admin` ; pour une adresse, `is_staff()` en plus ;
pour un membre d'une équipe, aussi le responsable qui retire un membre, par la fonction nouvelle `leads_team`),
recréées sous leur nom. Un membre simple, sous sa session ou celle du serveur, n'y touche plus aucune ligne.
`access_rules_delete_manager` et `nodes_delete_manager` restent à l'appartenance. Rien à relancer avant.
