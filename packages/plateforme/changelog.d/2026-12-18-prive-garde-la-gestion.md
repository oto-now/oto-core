### Assistants
- The owner of a private space keeps manage on its pages whatever the rules: sharing a folder with their own team no longer drops them to its level.
- `node.share` refuses a rule naming the owner of a private space on it at the summary, without a `confirm_token`: `invalid_arguments`, `details.reason` `owner_subject`.

### Hosts
- Migrations: `20261218010758_platform_prive_garde_la_gestion.sql` re-versions `platform.node_level_of` with the same signature and privileges: the person who owns a node of a private space gets manage (3) before any rule. Apply it with the package: without it, the database keeps them at the rule's level and their management gestures fail under RLS.
- Server: `nodeLevelOf` gives the owner of a private space manage on its nodes before any rule, as `accountLevelOf` does for a personal account; a rule already naming them there stays and no longer counts for them.
- API: `POST rules` refuses a rule naming the owner of a private space on it (`invalid_arguments`, `details.reason` `owner_subject`); `PATCH nodes/rules` blocks a new or changed one (`details.blocked`, `invalid_arguments`); `GET rules` gives `owner.userId` for a private space.
- MCP: `admin_node add_rule` refuses the same rule (`owner_subject`).
