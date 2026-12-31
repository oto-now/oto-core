### Assistants
- `comment.mark_read` marks comment threads as read, or unread, for the user: only when they ask, thread by thread, up to the `last_written_at` that `comment.list` now gives.

### Hosts
- Migration `20261231100000_platform_commentaires_marques_lus.sql`: apply it before this code; without it the home and the comments of a page cannot be read.
- UI: a thread is marked as read or unread from the home and from the comments panel, without opening the page; « Tout marquer comme lu » does it for all.
- A comment edited since the person's last visit makes its thread unread again.
- The grouped email leaves out what the person marked as read; a mention still goes when only their assistant marked it.
- API: `POST comment-threads/read`; `CommentThreadView` gains `followed` and `writtenAt`, `HomeCommentThread` gains `writtenAt`, `HomeComments` gains `unread`.
