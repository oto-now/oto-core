### Assistants
- A call that waits too long to renew an account's token now says what it was waiting for: another call on the same account, another renewal of the organisation, or the server.

### Hosts
- Server: the private connectors of an organisation renew one token at a time per process, and an account waiting for its turn holds neither a place nor a database connection.
- Server: the life of a token given by a third party is capped at one year, and an access token longer than 16,384 characters is refused.
