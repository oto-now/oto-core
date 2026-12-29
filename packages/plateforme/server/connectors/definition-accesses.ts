// Les accès d'une définition que `registerConnectors` n'a pas encore contrôlée. Module à part, sans rien importer d'autre que
// le type : ce que l'hôte donne (`host-declaration.ts`) et le texte à accepter (`agreement-declaration.ts`) le lisent.
import type { ConnectorAccessFields, ConnectorDefinition } from "./definition"

/** Ceux de `accesses`, ou le connecteur lui-même ; un dû de l'hôte vaut pour le connecteur, quel que soit l'accès qui le lit. */
export const accessesOf = (definition: ConnectorDefinition | undefined): readonly Partial<ConnectorAccessFields>[] =>
  definition === undefined ? [] : Array.isArray(definition.accesses) ? definition.accesses : [definition]
