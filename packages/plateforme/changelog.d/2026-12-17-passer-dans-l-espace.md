### Assistants
- `node.move` takes `space: "destination"`: the content joins the space of its new folder, with its contents of the same space; at its own path, it passes in place. Without it, nothing changes.
- `node.move` refuses to pass a node of another person's private space (`forbidden`, as a transfer).
- `node.move` says when a private content stays private under a team's or everyone's folder, with the call that passes it; `data.space`, plus `space_changed` and `followed` after a pass.
- `context` and the guide's paths section say a moved private content stays private unless `node.move` passes `space: "destination"`, after asking the user.
- `node.share` refusing the whole organisation on a private content names the way to everyone: `node.move` with `space: "destination"`, or « Changer d'espace… ».

### Hosts
- API: `POST nodes/move` takes `space` (`keep`, the default, or `destination`) and returns `space` (`{ space, changed, followed }`); `GET nodes/impact` returns `pass`, the proposed pass into the destination's space (`{ space, name, viewers, gained, heirs, blocked }`, `blocked`: `owner`, `heirs`, `destination` or `null`), or `null`.
- API: `GET nodes/space?path=&space=` and `POST nodes/space` `{ path, space }` (`everyone`, `team:<slug>`, `private`): « Changer d'espace », with the rules of a transfer (manage the node and its contents of the same space, write in the space). Server: `spaceChangeImpact`, `changeSpace`.
- UI: the rail asks « Passer dans <équipe> ? » (pass, leave private, cancel) when the preview of a move proposes a pass; the « ⋯ » of a content offers « Changer d'espace… » to whoever manages it.
- Schemas: `moveNodeSchema` takes `space` (`MOVE_SPACES`, `MoveSpace`); `MoveImpact.pass` (`SpacePass`, `null` without a pass); `nodeSpaceSchema`, `NodeSpaceInput`, `SpaceChangeImpact`.
- Migrations: none; `nodes_gesture_guard` already judges a change of space under a session.
