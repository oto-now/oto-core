### Assistants
- When a deleted folder takes other people's private pages with it, their owners are told by email, with the last day to restore them; only those who can still read the folder see its title.

### Hosts
- Server: the application itself sends that email, in both modes: set `PLATFORM_SMTP_URL` and `PLATFORM_MAIL_FROM` in its environment. Without them the deletion still succeeds, nobody is told, and the server log says so.
- Server: `trashNode` takes an optional fourth argument, `{ link, calledOrigin, defer }`: the trusted links of the organisation, or the called origin, and how to run the email after the response.
