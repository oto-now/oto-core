// Les dates et les noms d'origine qu'un import garde (`transfert-d-arborescence.md` § Dates et auteur d'origine) : la
// demande, réservée à un administrateur et jugée avant la première écriture, puis l'origine de chaque nœud écrit. Celle
// d'une ligne suit son lot (`import-rows.ts`). Sans lui, `import.ts` passe sa borne de lignes.
import { isOrgAdmin } from "../access"
import type { FunctionContext } from "../catalog/define"
import { PlatformError } from "../errors"
import { findNode } from "../nodes/lookup"
import { takeOverNode } from "../nodes/origins"
import type { ImportPlan, PlanNode } from "./formats"
import { refusalOf, type ImportReport } from "./import-report"

/**
 * L'origine d'un nœud, quand la source la donne : posée à sa création, puis sa modification d'origine rattachée à la
 * révision que l'import vient d'écrire. Un nœud déjà là que l'import n'a pas créé n'en reçoit pas. Un refus se dit, sans
 * défaire le contenu écrit.
 */
export async function keepOrigin(context: FunctionContext, report: ImportReport, write: { node: PlanNode; destination: string; isNew: boolean }): Promise<void> {
  const { node, destination, isNew } = write
  if (!node.origin) return
  const { db, identity } = context
  try {
    const found = await findNode(db, identity, destination)
    if (found && !(await takeOverNode(db, found.node.id, node.origin, isNew)) && !report.withoutOrigin.includes(destination)) report.withoutOrigin.push(destination)
  } catch (error) {
    report.refused.push({ path: `${destination} (origin)`, reason: refusalOf(error) })
  }
}

/**
 * L'origine que la source donne ne se garde que si l'appel le demande (`take_over`), pour un administrateur : jugé avant
 * la première écriture. Rend la ligne qui dit ce que la source en porte.
 */
export function originsNote(context: FunctionContext, plan: ImportPlan, takeOver: boolean): string[] {
  if (takeOver && !isOrgAdmin(context.identity)) {
    throw new PlatformError("forbidden", "take_over is reserved to an administrator of the organisation: it keeps the original dates and names of the source.")
  }
  const nodes = plan.nodes.filter((node) => node.origin).length
  const rows = plan.nodes.reduce((total, node) => total + (node.table?.rows.filter((row) => row.origin).length ?? 0), 0)
  if (nodes + rows === 0) return takeOver ? ["take_over: the source carries no original date or name."] : []
  if (!takeOver) {
    throw new PlatformError("invalid_arguments", `The source carries the original dates and names of ${nodes} node(s) and ${rows} row(s). An administrator of the organisation passes take_over: true to keep them.`)
  }
  return [`The source carries the original dates and names of ${nodes} node(s) and ${rows} row(s): kept as the origin of what the import creates, next to the date and author of the import.`]
}
