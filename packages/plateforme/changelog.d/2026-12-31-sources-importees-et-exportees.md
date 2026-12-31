### Assistants
- An imported `.md` (`upload.link`, `node.import_tree`) keeps the sources of its front matter; an entry that cannot be a source is left out and counted in `sources_left`.
- `node.export_tree` and `node.import_tree` carry the sources of a page that are https addresses or pages of the export; `sources_not_carried` names the others you can read.
### Hosts
- MCP: a `node.export_tree` file that carries sources is version 3 of the format: update the platform that imports it first. Without sources, the file does not change.
- API: a tolerant `POST nodes` and an upload by link also return `sources_left`, the number of sources left out; the upload, `front_matter_unread` too. Nothing to do.
