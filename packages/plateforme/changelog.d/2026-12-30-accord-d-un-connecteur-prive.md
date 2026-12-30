### Assistants
- `private_api.save` asks for `connector.terms`, the address of the service's terms or why there is none, when the application has a text to accept before connecting.

### Hosts
- Server: `agreement` also covers private connectors, by a key or a consent. Their definition carries `connector.terms: { url, checked_on }` or `{ none }`, required for a new version once `agreement` is declared; going back to a past version stays possible.
- Private connectors saved before that keep serving, and no account is disconnected: the text shows without a link (`not_found`), and the Connectors screen tells each person who has an account.
- Screen: « Connecteur personnalisé » asks for the terms of the service, filled in from the document when it names them.
- Needs `@otomata_tech/connectors` at a version whose Custom API profile admits `terms`; an older one refuses the key.
- Migration `20261230220000`: closes the `gemini` and `google_drive_files` accounts of a client to the platform team, like the other Google connectors. Additive.
