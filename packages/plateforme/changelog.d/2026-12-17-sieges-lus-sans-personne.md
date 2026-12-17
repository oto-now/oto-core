### Hosts
- Server: `hostSeatsUsage(orgId, connector)` returns `{ max, used, linked }` of a seats connector without a signed-in person (scheduled task, payment webhook), as `orgLimitsView.hostSeats` counts them.
- Server: `pendingHostedReleases(connector)` returns the released ids still free, `[{ linkedId, reason, queuedAt }]`; `settleHostedRelease(connector, linkedId)` takes one out of the queue after its deletion at the third party.
- Migrations: `20261217062640_platform_sieges_lus_sans_personne.sql` adds `platform.host_seats_usage`, `platform.pending_hosted_releases` and `platform.settle_hosted_release`, server role only. Additive; without it, only these three functions fail.
