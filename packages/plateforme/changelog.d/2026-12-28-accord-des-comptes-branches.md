### Hosts
- Server: a hosted account already connected keeps serving without the current text accepted. Its person accepts on the connection page, without reconnecting.
- Server: new `acceptAgreement` and `POST hosted-link/terms`, for the caller's own accounts, or for a team or organisation account they manage, by its `account_id`. Accepting the same version twice writes nothing more.
- Screens: Connectors reminds the person that a text is to accept (`AccountView.termsPending`). No gesture is removed.
- Command line: `oto-platform agreements count` gives the platform team the number of connected accounts without the agreement, naming no one.
