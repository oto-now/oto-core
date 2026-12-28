// Qui verra ce qu'un import crée (`transfert-d-arborescence.md` § Espace d'arrivée) : l'espace demandé, jugé avant toute
// écriture par la règle de `write` (`ownerAtCreation`), dit par une validation à blanc, puis relu sur ce qui est arrivé. Sans
// lui, un arbre importé sous un dossier de Tout le monde tombait dans le Privé de son auteur sans que rien ne le dise.
import type { FunctionContext } from "../catalog/define"
import { ACCESS_LEVELS, nodeLevel } from "../access"
import { inTransaction } from "../errors"
import { findNode, type NodeRow } from "../nodes/lookup"
import { ownerAtCreation, rowOwner, spaceLine, type SpaceAsked } from "../nodes/write-space"
import type { WriteOrigin } from "../nodes/write-result"

/** Contenus dont le rapport dit l'espace, un par un, au plus : au-delà, leur nombre. */
const SPACES_MAX = 20

/** Où un contenu est arrivé, et qui le lit. */
export type Arrival = { path: string; space: "everyone" | "team" | "private"; text: string }

/** Ce qui suit un arbre tombé dans le Privé de son auteur sous un dossier partagé, sans qu'un espace ait été demandé. */
const DEFAULTED = 'No space was named: ask the person who should see it. For everyone, pass space "everyone" to a new import; what already arrived changes space on the screen of its top page (Change space).'

/** Le Privé pris par défaut : aucun espace demandé, sous un dossier de Tout le monde. */
const defaultedUnder = (parent: NodeRow, space: SpaceAsked): boolean => space === undefined && rowOwner(parent)?.kind === "org"

/**
 * L'espace que prendraient les nœuds créés sous `parent`, sans rien écrire ; l'espace demandé que `parent` n'admet pas se
 * refuse ici, avant la première création, comme `write` le refuserait. Sans le droit d'écrire sous `parent`, il le dit.
 */
export async function plannedArrival(context: FunctionContext, parent: NodeRow, asked: { space: SpaceAsked; origin: WriteOrigin }): Promise<string[]> {
  const { db, identity } = context
  const owner = ownerAtCreation(identity, { parent, ...asked })
  const rights = (await nodeLevel(db, identity, parent.id)) < ACCESS_LEVELS.write ? [`You cannot write under ${parent.path}: each new node would be refused.`] : []
  // Le Privé de l'auteur sous un dossier d'un autre espace n'en reçoit aucune règle : lui seul le verra.
  if (owner !== null) return [...rights, `Space: your private space: only you would see it.${defaultedUnder(parent, asked.space) ? ` ${DEFAULTED}` : ""}`]
  const { text } = await spaceLine(db, identity, { nodeId: parent.id, owner: rowOwner(parent) }, false)
  return [...rights, `New nodes take the space of ${parent.path}. ${text}`]
}

type ArrivedRow = Pick<NodeRow, "id" | "path" | "owner_kind" | "owner_team_id" | "owner_user_id"> & { ruled: boolean }

const ownerKey = (row: ArrivedRow): string => [row.owner_kind, row.owner_team_id, row.owner_user_id].join(":")

/** Les nœuds vivants à ces chemins : leur identifiant, leur propriétaire, et s'ils portent une règle à eux. */
function rowsAt(context: FunctionContext, paths: readonly string[]): Promise<ArrivedRow[]> {
  if (paths.length === 0) return Promise.resolve([])
  return inTransaction(context.db, "import: arrival", (sql) => sql<ArrivedRow[]>`
    select n.id, n.path, n.owner_kind, n.owner_team_id, n.owner_user_id,
           exists (select 1 from platform.access_rules r where r.node_id = n.id) as ruled
      from platform.nodes n
     where n.org_id = ${context.identity.org.id} and n.deleted_at is null and n.path in ${sql([...paths])}
     order by n.path`)
}

/** L'identifiant stable de chaque nœud à ces chemins, que l'appelant vient d'écrire. */
export async function idsAt(context: FunctionContext, paths: readonly string[]): Promise<Record<string, string>> {
  return Object.fromEntries((await rowsAt(context, paths)).map((row) => [row.path, row.id]))
}

/**
 * Qui voit l'arbre arrivé : le haut de chaque racine, et tout nœud dessous dont l'espace change ou qui porte ses propres
 * règles (un import dans des pages déjà là), les autres héritant du leur. Un nœud que l'appelant ne lit pas n'est ni dit
 * ni compté.
 */
export async function arrivals(context: FunctionContext, arrived: { paths: readonly string[]; parent: NodeRow; space: SpaceAsked }): Promise<{ spaces: Arrival[]; notes: string[] }> {
  const rows = await rowsAt(context, arrived.paths)
  const owners = new Map(rows.map((row) => [row.path, ownerKey(row)]))
  const tops = rows.filter((row) => row.ruled || owners.get(row.path.slice(0, row.path.lastIndexOf("/"))) !== ownerKey(row))
  const spaces: Arrival[] = []
  let more = 0
  for (const row of tops) {
    if (!(await findNode(context.db, context.identity, row.path))) continue
    if (spaces.length === SPACES_MAX) {
      more++
      continue
    }
    const { text, space } = await spaceLine(context.db, context.identity, { nodeId: row.id, owner: rowOwner(row) }, false)
    spaces.push({ path: row.path, space, text })
  }
  const notes = more > 0 ? [`${more} more page(s) under it have their own space or access rules.`] : []
  if (defaultedUnder(arrived.parent, arrived.space) && spaces.some(({ space }) => space === "private")) notes.push(DEFAULTED)
  return { spaces, notes }
}
