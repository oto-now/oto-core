## [2026-12-15] — Désigner les sièges depuis l'écran Connecteurs et le MCP admin
**Quoi :** l'écran Connecteurs montre les sièges d'un service payé par l'application (`orgConnectorSeats`) ; l'admin les attribue et les retire, le membre voit le sien ; au plafond, l'équipe plateforme est refusée comme tout administrateur.
**Pourquoi :** la mise en place des sièges d'une organisation ne passait que par l'API ; `admin_connector seats`, `assign_seat` et `remove_seat` servent l'équipe plateforme.
**Fichiers :** `packages/plateforme/{server/connectors/seats.ts,ui/admin/connecteurs/sieges-du-connecteur.tsx,mcp/admin/tools/seats.ts}`, page de l'hôte, docs de conception, tests.
