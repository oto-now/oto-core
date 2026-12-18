### Assistants
- `node.move` refuses to move a node of another person's private space, whatever your level (`forbidden`): only that person moves it.

### Hosts
- Server: only the person of a private space moves its nodes (provisional rule): `moveNode` when the parent changes, `placeNode` and a restore under another parent refuse anyone else (`forbidden`, "<path> is in the private space of <name>: only that person moves it.").
- Migrations: `20261218125549_platform_prive_deplace_par_sa_personne.sql`: `nodes_gesture_guard` refuses under a session a change of `parent_id` of a node of another person's private space; new `account_owner_left` (granted to `authenticated`); `access_rules_insert_manager` and `access_rules_update_manager` refuse a new or changed rule on the personal account of a former member. Nothing to run before.
