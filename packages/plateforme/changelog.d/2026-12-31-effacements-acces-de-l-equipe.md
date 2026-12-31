### Hosts
- Database: `20261231200000_platform_effacements_acces_de_l_equipe.sql` records in `platform.erasures` when a client closes the platform team out, and when it allows the team again; blocks in progress are recorded once, at their own date.
- CLI: `oto-platform erasures replay` restores the block after a restoration, and says how many accesses of the team are still open there: the block does not close them. Allowing the team again is only named, never redone: an administrator of the client does it on screen.
