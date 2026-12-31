# Component Registry

> VERIFIER ce fichier AVANT de creer un composant/hook/util.

Le registre est découpé par face ; la ligne d'une surface vit dans le fichier de la sienne :

| Fichier | Ce qu'il liste |
|---------|----------------|
| [`component-registry/ui.md`](component-registry/ui.md) | les écrans et composants du paquet (`ui/`, `widgets/`), les composants et icônes de l'hôte, les hooks |
| [`component-registry/server.md`](component-registry/server.md) | les services du paquet (`server/`) |
| [`component-registry/schemas.md`](component-registry/schemas.md) | les schémas Zod et fonctions pures du paquet (`schemas/`), les schémas de l'hôte |
| [`component-registry/mcp.md`](component-registry/mcp.md) | les portes MCP du paquet (`mcp/`) |
| [`component-registry/outillage.md`](component-registry/outillage.md) | ce qui n'entre dans aucune de ces faces : `api/`, `cli/`, scripts, aides de test, Server Actions, utils et types de l'hôte |
