### Assistants
- The refusal of a signed-in person who is not a member no longer quotes their email: « You are signed in, but not as a member of <organisation>. Ask an administrator of <organisation> to add you. »
- The refusal of a write to another person's personal space no longer quotes the caller's email; it names the organisation the connection is signed in to.
- That refusal reads « private/<handle> is not your personal space: this connection is signed in to <organisation>, where your personal space is private/<own handle>. »

### Hosts
- CLI: the grouped comments email (`oto-platform comments notify`) names an author without a profile or account name « Un membre », and the assistant of such an author « Assistant d'un membre », never after the start of their email.
- Server: the journal line of a call whose arguments were cut at 2,048 characters keeps no `head` when the call carried a value marked personal (`{ "_truncated": true, "head": "[personal]" }`); the personal values are taken out of the error message before it is cut at 500 characters.
