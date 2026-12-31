### Hosts
- API: the test before adding an account is refused (`no_probe`) for `oauth2_refresh_token`: it could use up the token entered. Test the account once it is added.
- UI: such a form carries `probe.accountOnly: true`; a host with its own screen skips the test before adding.
