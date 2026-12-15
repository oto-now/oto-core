### Assistants
- `context`: when a paid function needs write access on an account you only read, the connector line now says calls are refused until you are given write access.

### Hosts
- Schemas: in a `write_required` refusal (`SpendRefusal`), `administrators` now names those who give write access on the account held: a team account's leads, a personal account's owner, otherwise the organisation's administrators (the one who adopted the connector first). The format is unchanged: `{ name }[]`, no person's id.
