// Les noms qu'une ligne refusée du journal garde, et que l'usage montre : ceux qui existent. Une clé collée ou un nom inventé
// à la place d'une fonction ou d'un connecteur a la forme d'un nom ; sans ce module, il se lirait dans les Statistiques.
import { orgAssistantFunctions } from "./catalog/org-catalog"
import { catalogFunctions } from "./catalog/registry"
import type { PlatformDb } from "./db"
import type { Identity } from "./identity"
import { isJsonObject } from "./json"
import { UNKNOWN } from "./journal-refusal"
import { isOnOpening, openedFunctions } from "./connectors/openings"
import { connectorScopeFor } from "./private-connectors/served"

/** Les noms de ces fonctions, et le nom simple (`gmail.send`) de celles qui engagent (`gmail_act.send`), souvent demandé. */
const namesOf = (functions: readonly { name: string }[]): Set<string> => new Set(functions.flatMap((fn) => [fn.name, fn.name.replace("_act.", ".")]))

/**
 * La fonction demandée, telle qu'une ligne refusée la garde avant sa résolution : son nom au catalogue ouvert à
 * l'organisation, sinon `[unknown]` ; `null` sans valeur. Celle d'un connecteur privé prend son nom une fois trouvée
 * (`withFunction`). Les ouvertures ne se lisent que pour un connecteur « sur ouverture ».
 */
export async function functionNamed(db: PlatformDb, orgId: string, asked: unknown): Promise<string | null> {
  if (asked === undefined || asked === null) return null
  const name = typeof asked === "string" ? asked.trim().toLowerCase() : ""
  const found = catalogFunctions().filter((fn) => namesOf([fn]).has(name))
  if (found.some((fn) => fn.origin !== "connecteur" || !isOnOpening(fn.connector))) return name
  return found.length > 0 && (await openedFunctions(db, orgId, found)).length > 0 ? name : UNKNOWN
}

/** La même place, avant que le nom soit lu : une ligne écrite d'ici là n'en garde rien. */
export const functionUnread = (asked: unknown): string | null => (asked === undefined || asked === null ? null : UNKNOWN)

/** Une cible comptée par l'usage : ses appels, et ceux qui ont échoué. */
type Counted = { target: string | null; calls: number; errors: number }

/**
 * Les fonctions qui existent, parmi celles que comptent ces lignes : un appel servi le prouve ; une fonction qui n'a fait
 * qu'échouer se cherche au catalogue de l'organisation, connecteurs privés compris.
 */
export async function existingFunctions(db: PlatformDb, identity: Identity, rows: readonly Counted[]): Promise<ReadonlySet<string>> {
  const served = rows.flatMap((row) => (row.target !== null && row.calls > row.errors ? [row.target] : []))
  const names = [...new Set(rows.flatMap((row) => (row.target === null ? [] : [row.target])))]
  if (names.length === 0) return new Set()
  return new Set([...served, ...namesOf(await openedFunctions(db, identity.org.id, catalogFunctions())), ...namesOf(await orgAssistantFunctions(db, identity, names))])
}

/** Le connecteur que nomme le corps d'une requête, s'il existe pour l'organisation ; `null` sinon : son nom n'est que du texte. */
export async function connectorNamed(db: PlatformDb, identity: Identity, body: unknown): Promise<string | null> {
  const name = isJsonObject(body) && typeof body.connector === "string" ? body.connector : null
  if (name === null) return null
  return (await connectorScopeFor(db, identity, name)).declared(name) ? name : null
}
