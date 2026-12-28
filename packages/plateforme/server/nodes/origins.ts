// L'origine d'un contenu repris d'une autre plateforme (`transfert-d-arborescence.md` § Dates et auteur d'origine) : les
// dates et les noms que la source en donnait, posés par l'import d'un administrateur, servis à côté des dates et des
// auteurs d'ici, jamais à leur place. La modification d'origine se tait dès que le contenu change ici. Sans lui, un arbre
// repris ne porterait que la date de son import.
import type { ContentOrigin } from "../../schemas/tree-transfer"
import type { OriginView } from "../../schemas/nodes"
import type { PlatformDb } from "../db"
import { inTransaction } from "../errors"
import { day } from "./read-format"

type OriginRow = { created_at: string | null; updated_at: string | null; created_by: string | null; updated_by: string | null; taken_at: string }

/** `null` quand il ne reste rien à dire : tout était inconnu, tu depuis une modification, ou effacé. */
function viewOf(row: OriginRow): OriginView | null {
  if (row.created_at === null && row.updated_at === null && row.created_by === null && row.updated_by === null) return null
  return { createdAt: row.created_at, createdBy: row.created_by, updatedAt: row.updated_at, updatedBy: row.updated_by, takenAt: row.taken_at }
}

/** L'origine d'un nœud lu, `null` pour un contenu né ici. */
export async function nodeOrigin(db: PlatformDb, nodeId: string): Promise<OriginView | null> {
  const [row] = await inTransaction(db, "origins: node", (sql) => sql<OriginRow[]>`
    select to_json(o.created_at) as created_at, o.created_by, to_json(o.taken_at) as taken_at,
           case when o.revision = n.revision then to_json(o.updated_at) end as updated_at,
           case when o.revision = n.revision then o.updated_by end as updated_by
      from platform.node_origins o join platform.nodes n on n.id = o.node_id
     where o.node_id = ${nodeId}`)
  return row ? viewOf(row) : null
}

/** L'origine de lignes d'un tableau, par leur clé ; une ligne née ici n'y est pas. */
export async function rowOrigins(db: PlatformDb, nodeId: string, keys: readonly string[]): Promise<Map<string, OriginView>> {
  if (keys.length === 0) return new Map()
  const rows = await inTransaction(db, "origins: rows", (sql) => sql<(OriginRow & { key: string })[]>`
    select b.key, to_json(o.created_at) as created_at, o.created_by, to_json(o.taken_at) as taken_at,
           case when o.revision = b.revision then to_json(o.updated_at) end as updated_at,
           case when o.revision = b.revision then o.updated_by end as updated_by
      from platform.blocks b join platform.row_origins o on o.block_id = b.id and o.block_state = b.state
     where b.node_id = ${nodeId} and b.state = ${"published"} and b.type = ${"row"} and b.key in ${sql([...keys])}`)
  return new Map(rows.flatMap((row) => {
    const view = viewOf(row)
    return view ? [[row.key, view] as const] : []
  }))
}

/** L'origine dans les données d'une réponse MCP : les champs connus, en noms de l'import. */
export function originData(origin: OriginView): ContentOrigin & { taken_over_at: string } {
  return {
    ...(origin.createdAt === null ? {} : { created_at: origin.createdAt }),
    ...(origin.createdBy === null ? {} : { created_by: origin.createdBy }),
    ...(origin.updatedAt === null ? {} : { updated_at: origin.updatedAt }),
    ...(origin.updatedBy === null ? {} : { updated_by: origin.updatedBy }),
    taken_over_at: origin.takenAt,
  }
}

/** « origin: created 2025-03-03 by Claire Martin, … » : la ligne d'en-tête de `read`, qui dit d'où viennent ces dates. */
export function originLine(origin: OriginView): string {
  const said = (verb: string, at: string | null, by: string | null) => (at === null && by === null ? [] : [`${verb}${at === null ? "" : ` ${day(at)}`}${by === null ? "" : ` by ${by}`}`])
  const facts = [...said("created", origin.createdAt, origin.createdBy), ...said("updated", origin.updatedAt, origin.updatedBy)]
  return `origin: ${facts.join(", ")} (as given by the platform it was taken over from on ${day(origin.takenAt)}; nothing done here)`
}

/**
 * L'origine d'un nœud que l'import crée (`isNew`), ou sa modification d'origine après une écriture de l'import ; `false`
 * quand il n'en porte pas : il était déjà là.
 */
export async function takeOverNode(db: PlatformDb, nodeId: string, origin: ContentOrigin, isNew: boolean): Promise<boolean> {
  const [row] = await inTransaction(db, "origins: take over node", (sql) => sql<{ taken: boolean }[]>`select platform.take_over_node(${nodeId}, ${sql.json(origin)}, ${isNew}) as taken`, "server")
  return row?.taken === true
}

export type RowTakenOver = ContentOrigin & { key: string; new: boolean }

/** L'origine de lignes que l'import vient d'écrire ; rend les clés de celles qui n'en portent pas : elles étaient déjà là. */
export async function takeOverRows(db: PlatformDb, nodeId: string, rows: readonly RowTakenOver[]): Promise<string[]> {
  if (rows.length === 0) return []
  const [row] = await inTransaction(db, "origins: take over rows", (sql) => sql<{ keys: string[] }[]>`select platform.take_over_rows(${nodeId}, ${sql.json([...rows])}) as keys`, "server")
  const taken = new Set(row?.keys)
  return rows.flatMap(({ key }) => (taken.has(key) ? [] : [key]))
}
