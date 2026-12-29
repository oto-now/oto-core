### Hosts
- `EcranDeNoeud` takes `administre`: pass `isOrgAdmin(identity)` to show « Transformer en équipe… » in the menu of a page of Everyone; without it the entry stays hidden. New routes behind it: `GET` and `POST /api/platform/nodes/team`.
