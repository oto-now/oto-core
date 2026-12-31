// La liste des envois d'une personne dans l'archive qu'elle reçoit (`administration-et-cellule.md` § Export et import d'une
// organisation) : ce que l'écran lui montre, par la même lecture (`listSends`), sur la transaction et la connexion
// d'administration de l'opérateur. Passée par un script de l'hôte à `exportOrganization` (`/operator`), jamais par une
// requête. Sans ce module, la commande, qui ne connaît ni les connecteurs de l'hôte ni la clé du coffre, ne pourrait pas la rendre.
import type { HostedSends } from "../../cli/hosted-sends.mjs"
import { SENDS_KEPT_DAYS, type SendView } from "../../schemas"
import { declaredConnector, declaredConnectors } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { isPlatformError } from "../errors"
import { resolveIdentity, resolveOrg, type Identity } from "../identity"
import type { Tx } from "../sql"
import { hiddenAmong, openingsIn } from "./openings"
import { listSends } from "./sends"

const RESULTS: Record<SendView["result"], string> = { sent: "envoyé", refused: "refusé", uncertain: "issue inconnue" }

/** Les connecteurs dont un compte hébergé peut se relier : ceux à qui l'hôte a donné un port de branchement. */
const openHosted = () => declaredConnectors().filter(({ accesses }) => accesses.some((access) => access.hostedLinks !== null))

/**
 * Qui lit : la personne telle que l'écran la connaît ; partie de l'organisation, sans aucun droit, tout compte d'une autre
 * lui étant fermé (`closed`), y compris celui que toute l'organisation partage.
 */
async function readerOf(db: PlatformDb, org: string, person: string, closed: readonly string[]): Promise<Identity> {
  try {
    return await resolveIdentity(db, { id: org }, { userId: person, email: "" })
  } catch (error) {
    if (!isPlatformError(error) || error.code !== "not_member") throw error
    return { org: await resolveOrg(db, { id: org }), user: { id: person, email: "", name: "" }, member: { role: "member", profile: {} }, teams: [], isStaff: false, viaGrant: false, hasOpenGrant: false, closedConnectors: closed }
  }
}

/** Un envoi tel que l'archive l'écrit : ce que l'écran en dit, sans l'identifiant du message, que la notice n'annonce pas. */
function lineOf(connector: string, send: SendView): string {
  return JSON.stringify({
    date: send.at,
    connecteur: declaredConnector(connector)?.definition.label ?? connector,
    compte: send.account?.label ?? null,
    ...(send.account === null ? { compte_absent: send.unshared ? "plus partagé avec vous" : "supprimé" } : {}),
    action: send.function,
    destinataire: send.target,
    ...(send.unreadable?.includes("target") ? { destinataire_illisible: true } : {}),
    resultat: RESULTS[send.result],
    ...(send.by ? { par: send.by.name } : {}),
  })
}

/** Ce que l'export d'une organisation lit des comptes hébergés (`exportOrganization`, `/operator`). */
export const exportedSends: HostedSends = {
  async connectors(sql, org) {
    const hidden = hiddenAmong(await openingsIn(sql as unknown as Tx, org))
    return openHosted().flatMap(({ definition }) => (hidden.has(definition.name) ? [] : [{ label: definition.label, listed: definition.sendLimits !== undefined }]))
  },
  async read(sql, { org, person }) {
    // L'appelant que voient `auth.uid()` et les fonctions qui l'interrogent, le temps de cette transaction (`inSession`).
    await sql`select pg_catalog.set_config('request.jwt.claims', ${JSON.stringify({ sub: person, role: "authenticated" })}, true),
                     pg_catalog.set_config('request.jwt.claim.sub', '', true), pg_catalog.set_config('request.jwt.claim', '', true)`
    // La transaction de l'export sert chaque lecture : un seul instantané, et aucun rôle à prendre pour l'administration.
    const db: PlatformDb = { tx: (fn) => fn(sql as unknown as Tx), secondFactor: "admitted" }
    const limited = openHosted().flatMap(({ definition }) => (definition.sendLimits ? [definition.name] : []))
    const [{ since, connectors, linked }] = await sql<{ since: string; connectors: string[]; linked: boolean }[]>`
      select to_char((now() - make_interval(days => ${SENDS_KEPT_DAYS})) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as since,
             array(select distinct s.connector from platform.connector_sends s where s.org_id = ${org} order by 1) as connectors,
             exists (select 1 from platform.accounts a where a.org_id = ${org} and a.owner_user_id = ${person} and a.linked_id is not null and a.connector = any(${limited}::text[])) as linked`
    const reader = await readerOf(db, org, person, connectors)
    const lines: string[] = []
    let unreadable = 0
    for (const connector of connectors) {
      let cursor: string | undefined
      do {
        const page = await listSends(db, reader, connector, cursor)
        // Un hôte qui ne passe pas la purge garde des lignes plus vieilles : l'archive tient ce que sa notice dit.
        const kept = page.sends.filter((send) => send.at >= since)
        lines.push(...kept.map((send) => lineOf(connector, send)))
        unreadable += kept.filter((send) => send.unreadable?.includes("target")).length
        cursor = kept.length === page.sends.length ? (page.nextCursor ?? undefined) : undefined
      } while (cursor !== undefined)
    }
    return lines.length > 0 || linked ? { lines, unreadable } : null
  },
}
