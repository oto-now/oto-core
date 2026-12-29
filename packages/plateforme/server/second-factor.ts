// Le second facteur qu'une organisation exige de toute personne qui y entre (`second-facteur-exige.md`). L'hôte apporte la
// preuve, lue dans le jeton vérifié (`PLATFORM_OIDC_SECOND_FACTOR_CLAIM`, ou `Caller.secondFactor`) ; `identityInOrg` refuse
// sans elle, pour toute porte. Ce module tient le refus, la lecture et le réglage. Le paquet ne sait rien de l'émetteur.
import { isOrgAdmin } from "./access"
import type { PlatformDb } from "./db"
import { memberDirectory } from "./directory"
import { inTransaction, PlatformError } from "./errors"
import type { Identity } from "./identity"
import { secondFactorRequired } from "./second-factor-refusal"

/** Une ligne de l'historique : l'exigence posée ou levée, quand et par qui (`null` : une personne partie). */
type SecondFactorChange = { at: string; required: boolean; byName: string | null }

export type SecondFactorView = {
  required: boolean
  since: string | null
  /** La personne connectée peut la changer : administratrice, membre de l'organisation, entrée avec un second facteur. */
  canChange: boolean
  /** Les derniers changements encore au journal de l'organisation, le plus récent d'abord. */
  history: SecondFactorChange[]
}

const REQUIRED = "second factor required"
const LIFTED = "second factor lifted"
const HISTORY_ROWS = 20

/** Un administrateur par sa place, jamais par un accès de l'équipe plateforme ; la base juge en plus l'équipe passée. */
const administersAsMember = (identity: Identity) => isOrgAdmin(identity) && !identity.viaGrant && identity.member.role === "admin"

/** L'exigence de l'organisation et son historique, pour l'écran ; réservé à qui l'administre. */
export async function readSecondFactor(db: PlatformDb, identity: Identity): Promise<SecondFactorView> {
  if (!isOrgAdmin(identity)) throw new PlatformError("forbidden", `Only an administrator of ${identity.org.name} can see this setting.`)
  const { since, lines, people } = await inTransaction(db, "readSecondFactor", async (sql) => {
    const [[row], lines, people] = await Promise.all([
      sql<{ since: string | null }[]>`select to_json(platform.second_factor_since(${identity.org.id})) #>> '{}' as since`,
      sql<{ at: string; tool: string; user_id: string | null }[]>`
        select to_json(j.ts) #>> '{}' as at, j.tool, j.user_id from platform.journal j
         where j.org_id = ${identity.org.id} and j.method = 'api' and j.tool in (${REQUIRED}, ${LIFTED})
         order by j.id desc limit ${HISTORY_ROWS}`,
      memberDirectory(db, identity.org.id),
    ])
    return { since: row?.since ?? null, lines, people }
  })
  const names = new Map(people.map((person) => [person.userId, person.name]))
  return {
    required: since !== null,
    since,
    canChange: administersAsMember(identity) && db.secondFactor === "proven",
    history: lines.map((line) => ({ at: line.at, required: line.tool === REQUIRED, byName: line.user_id ? (names.get(line.user_id) ?? null) : null })),
  }
}

/**
 * Pose ou lève l'exigence : un administrateur membre de l'organisation, entré lui-même avec un second facteur, sans quoi il
 * s'enfermerait dehors. La fraîcheur de sa connexion se juge chez l'hôte. Effet à la requête suivante de chacun, sessions et
 * assistants ouverts compris. La ligne du journal s'écrit avec le changement, ou rien ne change.
 */
export async function setSecondFactor(db: PlatformDb, identity: Identity, required: boolean): Promise<{ changed: boolean }> {
  if (!administersAsMember(identity)) {
    throw new PlatformError("forbidden", `Only an administrator who is a member of ${identity.org.name} can change this setting.`, { reason: "not_allowed" })
  }
  if (db.secondFactor !== "proven") throw secondFactorRequired(identity.org)
  // La base ne connaît pas la preuve, que le serveur vient de lire : la fonction est réservée à son rôle.
  const [row] = await inTransaction(db, "setSecondFactor", (sql) => sql<{ changed: boolean }[]>`select platform.set_second_factor(${identity.org.id}, ${required}) as changed`, "server")
  return { changed: row?.changed === true }
}
