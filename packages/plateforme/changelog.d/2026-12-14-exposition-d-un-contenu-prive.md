### Assistants
- `write` creating under a shared folder of your private space still takes its share, and now says so: « Space: your private space, but it is shared through <folder>: … also see it. »
- `write`: `data.exposed` lists who else sees a new content (teams by name and level, people counted), also beyond a team or everyone's space; unchanged without such a share.
- `node.move` says who gains, loses or changes access (`data.access`), teams by name, people counted, as the screen's move preview; nothing more when access does not change.
- `node.share` with `subject: "organisation"` on a private content is refused at its summary, without a `confirm_token`.

### Hosts
- UI: the move confirmation's fallback line no longer says the owner changes (`DEPLACEMENT_RAIL.proprietaireSeul`).
- Server: `moveNode` takes its 4th argument as options, `{ action, describeAccess }` (was `action`): `"rename"` becomes `{ action: "rename" }`; `describeAccess: true` adds `access` to the result. No migration.
