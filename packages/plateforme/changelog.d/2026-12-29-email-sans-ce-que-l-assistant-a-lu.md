### Hosts
- Database: apply `20261229193000_platform_email_sans_ce_que_l_assistant_a_lu.sql` before the code. It adds one function for the server role, `comment_digest_assistant_reads`; no row is changed.
- CLI: the grouped email of `comments notify` leaves out the comments the person's assistant has already read, except those that mention the person, which are always sent.
