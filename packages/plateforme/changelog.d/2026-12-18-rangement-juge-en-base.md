### Hosts
- Server: `placeNode` (`POST nodes/position`) requires the write level on the parent folder instead of the manage level on the node; a refusal says so before any write.
- Migrations: `20261218145420_platform_rangement_juge_en_base.sql`: under a session, `nodes_gesture_guard` now requires the write level on the parent to change a node's `position` (the renumbering of siblings included), and refuses it for a node without parent (`42501`). Nothing to run before.
