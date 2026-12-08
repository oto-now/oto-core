// La lecture en lot par identifiants de l'API de l'écran (`GET nodes/describe?ids=`) : l'état de chaque identifiant,
// celui de `node.describe` (`nodeState`, même filtre, H68), et pour un nœud lu ce qu'un écran en montre en carte : genre,
// chemin, titre, résumé, dernière modification et son auteur, enfants lus, niveau de la personne, règles propres sans nom
// de personne et fichier d'une page réduite à lui. Les niveaux et les règles sur les chaînes lues une fois (`treeAccess`),
// les parties par les lectures groupées de l'arbre (`treeParts`) : un nombre fixe de lectures, quel que soit le nombre
// d'identifiants. Rien sur le MCP : `node.describe` y reste tel quel (ADR-002). Sans elle, un hôte dont les écrans
// lisent par l'API relit chaque page (`GET nodes/view`) pour la montrer en carte.
import { nodesDescribeQuerySchema, type NodeDescription } from "../../schemas"
import { ACCESS_LEVELS, treeAccess } from "../access"
import type { PlatformDb } from "../db"
import { inTransaction, invalidInput } from "../errors"
import type { Identity } from "../identity"
import { nodeState } from "./describe"
import { treeParts } from "./tree-parts"
import { kindOf, memberNames } from "./view"

/** Une ligne lue : un identifiant demandé (`target`), ou un enfant vivant de l'un d'eux, ou les deux. */
type Row = {
  id: string
  parent_id: string | null
  path: string
  title: string
  summary: string
  kind: string
  trashed: boolean
  updated_at: string
  updated_by: string | null
  target: boolean
}

/** Les identifiants demandés (`nodesDescribeQuerySchema`), en minuscules, chacun une fois ; mal formés : `invalid_arguments`. */
function wantedIds(query: unknown): string[] {
  const parsed = nodesDescribeQuerySchema.safeParse(query)
  if (!parsed.success) throw invalidInput(parsed.error)
  return [...new Set(parsed.data.ids.map((id) => id.toLowerCase()))]
}

/**
 * `{ nodes }`, un par identifiant demandé, dans l'ordre (`NodeDescription`). Les lignes demandées et leurs enfants vivants
 * en une lecture, puis leurs niveaux pour l'identité réelle, corbeille comprise (`treeAccess` avec `trashed`, le filtre de
 * `node.describe` : `nodeLevels` au seuil de la lecture) ; un enfant compte s'il est lu, comme les enfants d'une page
 * (`familyOf`). Ensuite, pour les nœuds présents seulement : les noms des équipes des règles, les fichiers et l'annuaire,
 * chacun en une lecture au plus.
 */
export async function describeNodesForScreen(db: PlatformDb, identity: Identity, query: unknown): Promise<{ nodes: NodeDescription[] }> {
  const wanted = wantedIds(query)
  const { rows, access } = await inTransaction(db, "nodes: describe for screen", async (sql) => {
    const read = await sql<Row[]>`
      select id, parent_id, path, title, summary, kind, deleted_at is not null as trashed, to_json(updated_at) as updated_at, updated_by,
             id = any(${wanted}::uuid[]) as target
        from platform.nodes
       where org_id = ${identity.org.id} and (id = any(${wanted}::uuid[]) or (parent_id = any(${wanted}::uuid[]) and deleted_at is null))`
    return { rows: read, access: await treeAccess(db, identity, read.map((row) => row.id), { trashed: true }) }
  })
  const visible = (id: string) => access.get(id)?.visible ?? ACCESS_LEVELS.none
  const children = new Map<string, number>()
  for (const row of rows) {
    if (row.parent_id === null || row.trashed || visible(row.id) < ACCESS_LEVELS.read) continue
    children.set(row.parent_id, (children.get(row.parent_id) ?? 0) + 1)
  }
  const byId = new Map(rows.filter((row) => row.target).map((row) => [row.id, row]))
  const states = wanted.map((id) => nodeState(id, byId.get(id), visible(id)))
  const present = states.flatMap((state) => (state.state === "present" ? [byId.get(state.id) as Row] : []))
  const [parts, names] = await Promise.all([
    treeParts(db, identity, { kept: present, access }, new Set(["rules", "file"] as const)),
    present.some((row) => row.updated_by !== null) ? memberNames(db, identity.org.id) : new Map<string, string>(),
  ])
  const nodes = states.map((state): NodeDescription => {
    if (state.state !== "present") return { id: state.id, state: state.state, can_read: false }
    // `nodeState` ne dit `present` que d'une ligne lue.
    const row = byId.get(state.id) as Row
    return {
      id: row.id,
      state: "present",
      can_read: true,
      kind: kindOf(row.kind),
      path: row.path,
      title: row.title,
      summary: row.summary,
      updatedAt: row.updated_at,
      updatedByName: row.updated_by ? (names.get(row.updated_by) ?? null) : null,
      childrenCount: children.get(row.id) ?? 0,
      // `visible` ≥ 1 pour un nœud présent, et `level` n'est jamais sous `visible`.
      level: (access.get(row.id)?.level ?? ACCESS_LEVELS.read) as 1 | 2 | 3,
      rules: parts.rules?.get(row.id) ?? null,
      file: parts.file?.get(row.id) ?? null,
    }
  })
  return { nodes }
}
