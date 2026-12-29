// Le geste journalisé avant de partir : la ligne « commencé » d'un appel qui écrit, envoie ou détruit, écrite et attendue
// juste avant lui, que la ligne de son issue achève (`journal-marks.ts`). Elle ne s'écrit pas : le geste ne part pas. Sans ce
// module, un geste fait juste avant l'arrêt du serveur ne laisserait aucune trace.
import type { Json } from "./database"
import type { PlatformDb } from "./db"
import { PlatformError } from "./errors"
import { insertJournal, withoutPersonal, type JournalEntry } from "./journal"
import { newMark, startedMethod } from "./journal-marks"
import { UNREADABLE, type Refusal } from "./journal-refusal"

/** Le refus d'un geste dont la ligne « commencé » n'a pas pu s'écrire : rien n'est parti, et le message le dit. */
export class GestureNotRecorded extends PlatformError {
  constructor() {
    super("internal", "Nothing was done: a call that writes, sends or deletes is recorded in the journal before it runs, and the journal could not be written. Retry in a moment.")
  }
}

/** Écrit la ligne « commencé » par `insert` et l'attend ; en panne, lève `GestureNotRecorded`, et le geste ne part pas. */
export async function recordStart(insert: () => Promise<unknown>): Promise<void> {
  try {
    await insert()
  } catch (error) {
    // Le code d'une erreur de la base, jamais son message.
    console.error("[platform] journal: gesture not recorded, not run", typeof error === "object" && error !== null && "code" in error ? error.code : error)
    throw new GestureNotRecorded()
  }
}

/** Ce que la ligne « commencé » reprend de l'appel, au moment où il part. */
type Opening = { refusal: Refusal | undefined; accountId?: string | null; personal?: readonly string[] }

/**
 * La ligne « commencé » d'un appel d'outil : ce que garderait son refus (`journal-refusal.ts`), les noms des arguments sans
 * une valeur et les champs de routage, jamais davantage que la ligne achevée. Sans équipe : la fonction peut encore en
 * rendre une autre, et le responsable d'une équipe lit les lignes de la sienne.
 */
export function startedCall(entry: JournalEntry, { refusal, accountId, personal }: Opening): JournalEntry {
  const args: { [key: string]: Json } = refusal ? refusal.args : { _withheld: true }
  const path = typeof args.path === "string" && args.path !== UNREADABLE ? args.path : null
  const line: JournalEntry = {
    org_id: entry.org_id,
    user_id: entry.user_id,
    user_agent: entry.user_agent,
    method: startedMethod(entry.method),
    tool: entry.tool,
    ctx: entry.ctx,
    host: entry.host,
    target: refusal?.target ?? path,
    args,
    args_chars: entry.args_chars,
    account_id: accountId,
  }
  withoutPersonal(line, personal)
  return line
}

/** Écrit la ligne « commencé » et rend son repère, que portera la ligne qui l'achève ; lève si elle ne s'écrit pas. */
export async function startGesture(db: PlatformDb, line: JournalEntry): Promise<string> {
  const started = newMark()
  await recordStart(() => insertJournal(db, [{ ...line, started }]))
  return started
}
