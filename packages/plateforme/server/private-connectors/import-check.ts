// Le contrôle d'une définition de connecteur privé, pour `org import` : le même qu'à l'enregistrement (`validation.ts`),
// en un seul fichier JavaScript que `widgets/build.mjs` assemble (`cli/private-connector-check.generated.mjs`, non suivi par
// git, livré dans le paquet) : une commande lancée par Node ne lit pas le TypeScript d'un paquet installé. Sans ce point
// d'entrée, un dossier venu du dehors ferait servir une définition que personne n'a contrôlée.
export { addressesOf, privateConnectorProblems } from "./validation"
