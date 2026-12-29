### Hosts
- Server: `deleteOrganization` and `forgetPerson` write a started line (`cli:started`) in `platform.admin_journal` before the provider is asked to revoke anything; when it cannot be written, nothing is revoked nor deleted. A failed run ends it with an error line, even when nothing was revoked.
