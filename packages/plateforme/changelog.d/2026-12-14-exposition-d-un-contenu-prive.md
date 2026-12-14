### Assistants
- `write` creating under a shared folder of your private space says who else sees the page: « Space: your private space, but it is shared through <folder>: team <name> (<level>), <n> people (<level>) also see it. If that is not intended, ask the user or write it elsewhere in private/<handle>/. » The page still takes the folder's sharing; nothing is refused. `data.exposed` lists the same subjects (`{ kind: "team", name, level }`, `{ kind: "people", count, level }`, `{ kind: "organisation", level }`), also for a team or everyone's content shared beyond its space. Without such a share, the answer does not change.
- `node.move` says who gains, loses or changes access when the move changes it (« Gain access: … », « Lose access: … », « Access changes: … », `data.access`), teams by name, people counted, on the same levels as the screen's move preview.
- `node.share` with `subject: "organisation"` on a private content is refused at its summary, without a `confirm_token`, with the message of the confirmation.

### Hosts
- UI: the move confirmation's fallback line no longer says the owner changes (`DEPLACEMENT_RAIL.proprietaireSeul`).
- Server: `moveNode` takes `{ describeAccess: true }` and then returns `access`; `moveLevels` also returns `teams` and `org`; `nodeExposure` reads who a node is exposed to beyond its space. No migration.
