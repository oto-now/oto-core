`20261020190000_platform_role_dans_les_ajouts_et_modifications.sql` (suite de `20261019150000`) : les policies
d'ajout et de modification exigent le rôle que leur service exige, sur leur `using` comme sur leur `with check`,
recréées sous leur nom : `members_insert_admin`, `members_update_admin`, `teams_insert_admin`, `teams_update_admin`,
`connector_activations_insert_admin` et `connector_activations_update_admin` (`is_org_admin`) ;
`team_members_insert_admin` (`is_org_admin`, ou responsable de l'équipe pour un membre, `leads_team`) et
`team_members_update_admin` (`is_org_admin`) ; `invitations_insert_admin` (`is_org_admin`, ou responsable au rôle
`member` dans son équipe) et `invitations_update_revoke` (l'émetteur ou `is_org_admin`) ; `org_domains_insert_admin` et
`platform_grants_insert_staff` (`is_staff()` et `is_org_admin`) ; `feedback_update_admin` (`is_org_admin`, et `is_staff()`
ou l'option « Retours visibles », `feedback_visible` ; `handled_by` à l'appelant) ; `platform_grants_update_revoke` (`is_org_admin` ou `is_staff()`) ; `accounts_insert_admin`
(compte d'organisation : `is_org_admin` ; d'équipe de l'organisation : `is_org_admin` ou `leads_team` ; le compte
personnel reste à `accounts_insert_own`) ; `access_rules_insert_manager`, `access_rules_update_manager` et
`access_rules_delete_manager` (sur un nœud, sa gestion, `node_level_for` ≥ 3 ; `manage` par `is_org_admin`, nœud ou
compte). Les fonctions `security definer` (`accept_invitations`, `join_org`, `signup_org`, `create_org`,
`seat_org_admin`, `claim_org_admin`, `teams_lead_sync`) n'y passent pas. Aucune table, colonne ni fonction ; rien à
relancer avant.
