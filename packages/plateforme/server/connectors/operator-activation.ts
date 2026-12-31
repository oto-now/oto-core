// L'activation d'un connecteur demandée par un opérateur (`oto-platform connectors activate`,
// `connecteurs-et-comptes.md` § Catalogue et activation) : le geste même de la route, `activateConnectorGesture`, sous la
// personne nommée, et la même ligne au même journal. La commande est du JavaScript et ne connaît pas les connecteurs de
// l'hôte : elle reçoit ce service du module de l'hôte qui les déclare, comme `revokingAuthorizations`. Sans lui, un script
// qui prépare un espace devrait passer par HTTP, avec la session d'un administrateur.
import { connectorRefSchema } from "../../schemas"
import { ensureZodMessages } from "../../schemas/zod-messages"
import { createPlatformDb, type PlatformDb } from "../db"
import { isPlatformError, PlatformError } from "../errors"
import { resolveIdentity, type Identity } from "../identity"
import { refusedGesture, writeJournal, type JournalEntry } from "../journal"
import { startedMethod } from "../journal-marks"
import { startGesture } from "../journal-started"
import { activateConnectorGesture, type ActivationGesture } from "./activations"

export type OperatorActivation = {
  orgId: string
  /** La personne au nom de qui l'activation se fait, déjà désignée par la commande : son droit se juge ici. */
  person: { userId: string; email: string }
  connector: string
  /** Sans lui, le geste est jugé et joué en entier, puis annulé : rien n'est écrit. */
  apply: boolean
}

/** La ligne de la route, que lit le même journal ; `cli` et `user_agent` disent qu'elle vient d'une commande. */
const LINE = { tool: "POST admin/connectors/activation", user_agent: "oto-platform connectors activate" } as const

const ROLLBACK = new Error("dry run")

/** Le même client, dont chaque transaction s'annule après avoir rendu sa valeur : un essai à blanc sans contrôle recopié. */
function undone(db: PlatformDb): PlatformDb {
  return {
    ...db,
    async tx(fn, session) {
      const done: { value: Awaited<ReturnType<typeof fn>> }[] = []
      try {
        await db.tx(async (sql) => {
          done.push({ value: await fn(sql) })
          throw ROLLBACK
        }, session)
      } catch (error) {
        if (error !== ROLLBACK) throw error
      }
      return done[0].value
    },
  }
}

/** Le geste, sous la personne. Jamais une session web : un connecteur à prestataire se refuse, comme à un assistant. */
const gestureOf = (db: PlatformDb, identity: Identity, connector: string) => activateConnectorGesture(db, identity, { connector }, { holder: "assistant" })

/** Le geste entre ses deux lignes de journal, comme la porte HTTP : « commencé », attendue avant lui, puis son issue. */
async function journaledGesture(db: PlatformDb, identity: Identity, connector: string) {
  const at = Date.now()
  const target = connectorRefSchema.safeParse({ connector }).data?.connector ?? null
  const line: JournalEntry = { org_id: identity.org.id, user_id: identity.user.id, method: "cli", target, ...LINE }
  const started = await startGesture(db, { ...line, method: startedMethod("cli") })
  try {
    const done = await gestureOf(db, identity, connector)
    await writeJournal(db, [{ ...line, args: { gesture: done.gesture }, duration_ms: Date.now() - at, started }])
    return done
  } catch (error) {
    const failure = isPlatformError(error) ? error : new PlatformError("internal", "Internal error.")
    await writeJournal(db, [{ ...line, ...refusedGesture(undefined, failure, target), is_error: true, duration_ms: Date.now() - at, started }])
    throw error
  }
}

/**
 * Active le connecteur dans l'organisation, ou dit ce que l'activation ferait (`apply` faux). Lève le refus de la route
 * (connecteur inconnu, personne sans accès ou sans le niveau, prestataire à montrer).
 */
export async function activatingConnector({ orgId, person, connector, apply }: OperatorActivation): Promise<{ label: string; gesture: ActivationGesture }> {
  ensureZodMessages()
  const db = createPlatformDb({ caller: person })
  const identity = await resolveIdentity(db, { id: orgId }, person)
  const done = await (apply ? journaledGesture(db, identity, connector) : gestureOf(undone(db), identity, connector))
  return { label: done.connector.label, gesture: done.gesture }
}
