### Hosts
- Server: a function with `send` can declare `messageId`, the path of the message id in the answer. `listSends` and `GET connector-sends/<connector>?cursor=` return the sends of the calling person, never the text.
- Screens: the detail of a hosted account that sends has an "Envois" section; the API returns it only to the person who holds the account (`AccountView.sends`).
- Database: apply `20261229143000_platform_liste_des_envois.sql` before the code. It adds two sealed columns and one function, and keeps sends 90 days instead of 2.
- Command line: `accounts reseal` also covers the recipient and the message id of sends. Run `journal purge` daily to erase sends at 90 days.
