### Hosts
- API: `POST nodes/restore` takes an optional `block` (the id of a block): that block alone takes back its content of the chosen version, published as a new revision on `base_revision`, the rest of the page unchanged; a block deleted since comes back after the block before it in that version, or at the end of the page, under a new id. Without `block`, nothing changes.
- API: `GET nodes/history` with `block` also serves `block_deleted`: the block is no longer in the published page. Absent without `block`.
- UI: in the « Ce bloc » scope of the history, the versions older than the current one offer « Revenir à cette version » again, for that block alone, after an inline confirmation that says the rest of the page does not change. Nothing to do.
- UI: the diff of a version reads an internal link `[[path|Label]]` by its label, underlined, and a heading without its `#` markers; a link without a label and the rest of the text are shown as written. Nothing to do.
