### Hosts
- Migration `20261229101000_platform_dossier_d_equipe`: a team points to its folder by id (`teams.root_node_id`) instead of being found at the address of its slug. No address and no access changes. Additive; apply it before starting this version. It stops without writing anything if a team has no folder of its own at its slug.
- `IdentityTeam` and `NodeRulesView.teamGuests.team` carry `folder`, the path of the folder of the team.
