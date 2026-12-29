### Assistants
- Enabling a hosted account is refused (`terms_required`, with the address of the page) while the person has not accepted the current version of the text.
- Admin MCP: `disable_account` on another person's account says it is not a ban, and how to prevent a new connection.

### Hosts
- **Breaking.** Server: `hostedLinks` without `hostedTerms` for the same connector now makes `registerConnectors` throw: the application does not start.
- Server: `hostedTerms` takes an optional `title` and `button`, in French and English.
- Server: a changed text under the same version connects no one (`not_enabled`, `terms_changed`). Give each change a new version.
- Server: `enableAccount` takes `{ origin }`, used for the address in a `terms_required` refusal.
- Database: apply `20261229135000_platform_journal_des_accords.sql` before the code. It adds two tables, two columns and their triggers.
- Server: an acceptance carries `locale`, the language the text was shown in (`fr` or `en`), next to `version` and `checks`. Missing or unknown, it is refused.
- Data kept: one line per agreement, with the person's id and email, and that language, five years after the disconnection, even once the person or organisation is deleted.
- Command line: `oto-platform agreements read` gives these lines to the platform team, and traces it. `journal purge` erases them at their term.
