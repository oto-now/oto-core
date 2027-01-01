## [2027-01-01] — Connecteurs : un service lu par le code de l'hôte
**Quoi :** l'authentification `host_session` et l'option `runners` de `registerConnectors` : l'hôte ouvre la session et lit le service, le paquet tient le compte, les droits, l'accord, la marque et le journal. Lectures seulement.
**Pourquoi :** un service qui ne se lit que par WebSocket n'avait pas de place dans le moteur des connecteurs décrits.
**Fichiers :** `packages/plateforme/server/connectors/{host-runner,host-call,session-login,engine,declaration,host-declaration}.ts`, `docs/conception/connecteurs-et-comptes.md`.
