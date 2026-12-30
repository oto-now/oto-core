// La procédure que nomme chaque conversation du journal (HN-E05S05-4) : la première que le routage a servie, à défaut la
// première lue directement, parmi celles que le lecteur du journal voit. Elle ne dépend que d'appels dont le détail de la
// conversation lui montre la cible : une procédure qu'il ne lit pas compte comme absente, et rien ne la laisse deviner. Sans
// ce module, la liste ne regarderait que le premier appel `context`, le plus souvent sans phrase et donc sans procédure.
import type { ConversationSummary } from "../schemas"
import { ACCESS_LEVELS, isOrgAdmin, nodeLevels } from "./access"
import type { PlatformDb } from "./db"
import { inTransaction } from "./errors"
import type { Identity } from "./identity"
import { withheldLines, type JudgedLine } from "./journal-access"
import { isFinishedLine } from "./journal-marks"
import { bareTool, journalReader, targetFor } from "./journal-rows"

export type NamedProcedure = Required<Pick<ConversationSummary, "procedureOrigin">> & { procedurePath: string }

/** Les premières lignes d'une conversation, où sa procédure se cherche : la lecture reste bornée quand un agent en écrit des milliers. */
const LINES_PER_CONVERSATION = 1000

/** Un appel `context` ou `read` réussi qui a atteint une procédure. */
type ReachedProcedure = Omit<JudgedLine, "args"> & { ctx: string; target: string; node_id: string }

/**
 * Les procédures atteintes par ces conversations, dans l'ordre d'écriture, sans l'équipe ni la période de la liste : un appel
 * `context` ne porte jamais d'équipe, et les suivre ferait passer une procédure routée pour lue. Hors administrateur, les
 * seules lignes du lecteur : le responsable d'une équipe ne voit pas les appels `context` d'un membre (H74), il ne saurait
 * donc pas si la procédure lue avait été routée.
 */
async function reachedProcedures(db: PlatformDb, identity: Identity, codes: string[]): Promise<ReachedProcedure[]> {
  const { id: orgId, prefix } = identity.org
  const tools = ["context", "read"].flatMap((tool) => [tool, `${prefix}_${tool}`])
  const rows = await inTransaction(db, "journal: reached procedures", (sql) => sql<{ row: ReachedProcedure }[]>`
    select (select to_json(r) from (select j.id, j.ts, j.user_id, j.ctx, j.tool, j.target, j.is_error, n.id as node_id) r) as row
    from unnest(${codes}::text[]) as c (code)
    cross join lateral (
      select * from platform.journal l
      where l.org_id = ${orgId} and l.ctx = c.code ${isOrgAdmin(identity) ? sql`` : sql`and l.user_id = ${identity.user.id}`}
      order by l.ts
      limit ${LINES_PER_CONVERSATION}
    ) j
    join platform.nodes n on n.org_id = ${orgId} and n.path = j.target and n.kind = 'procedure'
    where j.tool = any(${tools}) and not j.is_error and ${isFinishedLine(sql)}
    order by j.id`)
  return rows.map(({ row }) => ({ ...row, tool: bareTool(row.tool, prefix) }))
}

/** La procédure de chaque conversation, par code ; aucune entrée pour celle où le lecteur n'en voit pas. */
export async function proceduresByCode(db: PlatformDb, identity: Identity, codes: string[]): Promise<Map<string, NamedProcedure>> {
  const reached = await reachedProcedures(db, identity, codes)
  // Les deux règles du détail : le droit d'aujourd'hui sur la page, et, pour la lecture d'une autre personne, que ce chemin
  // menait déjà à cette page (`withheldLines`).
  const [levels, withheld] = await Promise.all([
    nodeLevels(db, identity, [...new Set(reached.map((row) => row.node_id))]),
    withheldLines(db, identity, reached.map((row) => ({ ...row, args: null }))),
  ])
  const reader = journalReader(identity)
  const seen = reached.filter(
    (row) => (levels.get(row.node_id) ?? ACCESS_LEVELS.none) >= ACCESS_LEVELS.read && !withheld.target.has(row.id) && targetFor(reader, row.user_id, row.target) === row.target,
  )
  const named = new Map<string, NamedProcedure>()
  for (const [tool, procedureOrigin] of [["context", "routed"], ["read", "read"]] as const) {
    for (const row of seen) if (row.tool === tool && !named.has(row.ctx)) named.set(row.ctx, { procedurePath: row.target, procedureOrigin })
  }
  return named
}
