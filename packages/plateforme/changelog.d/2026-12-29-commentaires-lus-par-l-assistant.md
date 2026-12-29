### Assistants
- `comment.list` without a path lists the open threads meant for the user on all pages, the unread ones first: « read my new comments ».
- `comment.list` takes `since`, `awaiting_reply`, `full` and `cursor`; without a path or under a folder, one line per thread, with its link and the next `since`.

### Hosts
- Database: apply `20261229192000_platform_commentaires_lus_par_l_assistant.sql` before the code. It adds `comment_assistant_reads`, what each person's assistant has received of a thread; no existing row is changed. `org export` leaves it out.
- API: `assistantReadAt` on each thread of `GET comments` and of the home, for the caller only. A thread read by the assistant stays unread for the person.
- UI: a comment thread says "Lu par votre assistant" and when, on its page and on the home.
