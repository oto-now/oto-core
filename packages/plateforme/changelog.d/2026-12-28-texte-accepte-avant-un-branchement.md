### Assistants
- Connecting an account may require the person to accept a text of the application first. The assistant receives the address of the connection page, never a link of the third party.

### Hosts
- Server: `hostedTerms` in `registerConnectors`, a versioned text in French and English with one to ten boxes, for a connector with an `accountIdentity`. Without the acceptance of the current version, `startHostedLink` and `POST hosted-link` refuse with the reason `terms_required` and the address of the connection page in `details.url`. A connected account keeps serving when the version changes; the text is asked again on reconnection.
- Database: apply `20261229134500_platform_texte_accepte.sql` before the code. It adds nullable columns; without it no hosted connection starts.
