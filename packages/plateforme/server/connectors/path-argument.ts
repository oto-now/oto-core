// Un argument dans le chemin d'une requête (`connecteurs-et-comptes.md` § Moteur des connecteurs décrits) : contrôlé et encodé
// par `pathSegment`, la seule fonction qui y écrit une valeur, tenue par le dépôt `connectors` avec sa jumelle Python et leurs
// cas communs. La valeur lui est donnée telle quelle : un entier que JavaScript ne sait pas représenter y est refusé, jamais arrondi.
// `request.pathSlashes` (règle 33 de la fabrique) dit ce que deviennent les barres obliques d'une valeur qui a les siennes.
import { PathSegmentRefused, pathSegment } from "@otomata_tech/connectors/path-segment"
import { servedName } from "../catalog/registry"
import { PlatformError } from "../errors"
import { isJsonObject } from "../json"
import type { ConnectorFunctionDefinition } from "./definition"

/** Ce qu'une organisation change dans la définition de son connecteur privé quand ses valeurs portent `/` ou `%`. */
const DECLARE = (name: string) =>
  ` If the values of ${name} have their own percent signs, an administrator declares it in the connector's definition: call.path_slashes: { ${name}: refused }. If they have their own slashes: kept for a path, encoded for one value the service documents with a slash.`

/**
 * L'argument tel qu'il part dans le chemin, ou le refus `invalid_arguments`, qui le nomme sans répéter sa valeur. `own` : la
 * fonction est celle d'un connecteur privé, dont l'organisation écrit la définition ; le refus lui dit alors quoi déclarer.
 */
export function pathArgument(fn: ConnectorFunctionDefinition, name: string, value: unknown, own = false): string {
  if (value === undefined || value === null) throw new PlatformError("invalid_arguments", `${servedName(fn)}: argument ${name} is required.`)
  const slashes = fn.request.pathSlashes?.[name]
  try {
    return pathSegment(value, name, { slashes })
  } catch (error) {
    if (!(error instanceof PathSegmentRefused)) throw error
    const declare = own && slashes === undefined && /[/%]/.test(String(value)) ? DECLARE(name) : ""
    throw new PlatformError("invalid_arguments", `${servedName(fn)}: argument ${error.message}${declare}`)
  }
}

/** Règle 33 de la fabrique : `pathSlashes` ne nomme que des arguments du chemin, chacun `kept`, `encoded` ou `refused`. `null` : bon. */
export function pathSlashesProblem(fn: ConnectorFunctionDefinition): string | null {
  const declared: unknown = fn.request.pathSlashes
  if (declared === undefined) return null
  if (!isJsonObject(declared)) return `${fn.name}: request.pathSlashes is a map from a path argument to kept, encoded or refused.`
  const wrong = Object.entries(declared).find(([name, how]) => !fn.request.path.includes(`{${name}}`) || (how !== "kept" && how !== "encoded" && how !== "refused"))
  return wrong === undefined ? null : `${fn.name}: request.pathSlashes ${wrong[0]} must be kept, encoded or refused, on an argument of the path.`
}
