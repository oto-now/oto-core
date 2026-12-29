### Assistants
- MCP: when the person of a hosted account has a text to accept, the answer of each call on that account gives the page to accept it on. The call runs as usual.
- LinkedIn: from an account shared with you at the write level, you can prepare recruiting projects and job postings, once the host's connector has them. Publishing one is sensitive.

### Hosts
- Server, API, Admin MCP, screen: a personal hosted account whose person has not accepted the current `agreement` is not shared with anyone new, nor at a higher level: `forbidden`, reason `terms_required`, with the page in `details.url`. Shares in place keep serving, and can be lowered or removed.
- Screen: the page of the text lists the shares of an account already shared, with a box of their own: accepting the text alone does not confirm them.
- Server: `setAccountRule` takes `{ origin }`, the public address that page is on, like `enableAccount`.
- Server: `registerConnectors` takes `sharesKeep`, by connector: the sensitive functions that a person the account is shared with keeps until its owner accepts and confirms the shares. The others are refused to them, with reason `owner_terms_required`. Without `sharesKeep`, a share keeps them all. It holds back sensitive functions only: the new reads and writes of a connector, such as preparing recruiting projects and job postings, open to these people at the level of their share.
