// Une autorisation chez le tiers à révoquer plus tard (`application-oauth-d-une-organisation.md` § Passer d'une application
// à l'autre) : celle qu'une reconnexion par une autre application vient de remplacer. Inscrite dans la transaction qui
// range les nouveaux jetons, avec les anciens de quoi la révoquer, demandée aussitôt, puis redemandée par l'exécutant des
// travaux (`runJobs`) jusqu'à la réponse favorable du tiers ; après sept jours, le jeton s'efface, l'échec va au journal, et
// la personne lit où la retirer elle-même. Tant qu'elle attend, elle compte comme un compte. Même empreinte : jamais rien,
// le tiers couperait la nouvelle avec l'ancienne. Sans ce module, elle resterait vivante chez le tiers, sans personne pour
// le savoir. Aucun jeton, aucune empreinte, aucune adresse dans un log.
import { randomUUID } from "node:crypto"
import type { UnrevokedAuthorization } from "../../schemas/connector-opening"
import { applicationFamily, declaredConnector } from "../catalog/connector-source"
import { createPlatformDb, type PlatformDb } from "../db"
import { changedMeanwhile, inTransaction } from "../errors"
import type { Identity } from "../identity"
import { clip, failedEntry, MAX_TARGET_CHARS, writeJournal, type JournalEntry } from "../journal"
import { withRunnerSession, type Tx } from "../sql"
import { consentOf, readDisconnection, revokeAndRemove, tokenToRevoke, type ConsentAccount, type GrantSession } from "./disconnect"
import { applicationForRevocation, type ApplicationSecret } from "./org-application"
import { waitProviderGrant } from "./provider-grant"
import { TOKEN_EXCHANGE_TIMEOUT_MS } from "./token-endpoint"
import { encryptToken } from "./vault"

/** Les autorisations redemandées par passage de l'exécutant : chacune attend le tiers quelques secondes. */
const RETRIED_AT_ONCE = 2

/** La ligne de journal d'une révocation abandonnée : elle n'est la requête d'aucune porte. */
export const REVOCATION_JOURNAL = { method: "job", tool: "connector.revocation" } as const

/** Le compte à consentement que relit une connexion par `connector`, et ce que son retour va lui ranger. */
type Reconnected = { id: string; connector: string; access: string | null; before: string | null; next: string | null; byOrganisation: boolean }

/**
 * Prend, avant toute lecture qui compte, le verrou de l'autorisation neuve, et pour un connecteur qu'une organisation peut
 * connecter par sa propre application celui de l'autorisation que porte déjà le compte à reconnecter (`own` lit son
 * identifiant), toujours dans le même ordre : deux reconnexions croisées ne s'attendent jamais l'une l'autre. Rend
 * l'empreinte de l'ancienne, à comparer une fois les verrous pris.
 */
export async function lockGrants(sql: Tx, connector: string, next: string | null, own: () => Promise<readonly { id: string }[]>): Promise<string | null> {
  const [account] = applicationFamily(connector) ? await own() : []
  const before = account ? ((await readDisconnection(sql, account.id))?.provider_grant ?? null) : null
  for (const grant of [...new Set([next, before])].flatMap((one) => one ?? []).sort()) await waitProviderGrant(sql, grant)
  return before
}

/**
 * Inscrit l'autorisation qu'une reconnexion va remplacer, si elle est d'une autre application, d'une autre empreinte, et
 * si ce compte est le dernier à y tenir ; rend son identifiant, `null` s'il n'y a rien à révoquer, `"changed"` si le compte
 * a changé d'autorisation avant les verrous. À appeler avant l'écriture des nouveaux jetons, dans la même transaction : si
 * celle-ci n'écrit finalement rien, le compte tient encore l'autorisation, et l'essai suivant retire l'inscription.
 */
export async function keepReplaced(sql: Tx, identity: Identity, account: Reconnected): Promise<string | null | "changed"> {
  const { id, connector, access, before, next } = account
  if (!applicationFamily(connector)) return null
  const opened = await readDisconnection(sql, id)
  if ((opened?.provider_grant ?? null) !== before) return "changed"
  if (!opened || before === null || before === next || opened.shared) return null
  // Un compte qui reste à l'application de l'hôte se reconnecte comme avant.
  if (opened.application_id === null && !account.byOrganisation) return null
  const { application_id } = opened
  const revocation = consentOf(declaredConnector(connector), false, { id, connector, access, application_id })?.revocation
  const token = revocation ? tokenToRevoke(id, revocation, opened) : null
  if (token === null) {
    console.error(`[platform] reconnection: the former authorization of account ${id} holds no readable token, it cannot be revoked`)
    return null
  }
  const pending = randomUUID()
  await sql`
    insert into platform.pending_revocations (id, org_id, user_id, connector, access, application_id, provider_grant, token_ciphertext)
    values (${pending}, ${identity.org.id}, ${identity.user.id}, ${connector}, ${access}, ${application_id}, ${before}, ${encryptToken(pending, token)})`
  return pending
}

type OpenRow = { connector: string; access: string | null; provider_grant: string; token: string; held: boolean; application_id: string | null } & (ApplicationSecret | { client_id: null })
type FailedRow = { org_id: string; user_id: string; email: string | null; connector: string }

const openRevocation = async (sql: Tx, id: string): Promise<OpenRow | null> => (await sql<OpenRow[]>`select * from platform.open_revocation(${id})`)[0] ?? null

/** La session du serveur, sans personne, sur une autorisation inscrite : elle ne lit et ne conclut que par les fonctions de la file. */
function pendingGrants(): GrantSession {
  let row: OpenRow | null = null
  return {
    transaction: (_service, fn) => withRunnerSession(fn),
    async read(sql, id) {
      row = await openRevocation(sql, id)
      return row && { provider_grant: row.provider_grant, secret: null, token: row.token, shared: row.held, application_id: row.application_id, pending: true }
    },
    application: async () => (row?.client_id ? applicationForRevocation(row) : null),
  }
}

/** Ce que l'hôte déclare de l'autorisation inscrite ; son connecteur retiré depuis, rien ne la révoque plus : l'essai échoue. */
const declaredOf = (id: string, row: OpenRow): ConsentAccount =>
  consentOf(declaredConnector(row.connector), false, { id, ...row }) ?? { said: { provider: row.connector, application: null }, revocation: null, byOrganisation: false, timeoutMs: TOKEN_EXCHANGE_TIMEOUT_MS }

const settle = (sql: Tx, id: string, settled: boolean) => sql<FailedRow[]>`select * from platform.settle_revocation(${id}, ${settled})`

/**
 * Demande au tiers une autorisation inscrite, sous les verrous d'une déconnexion : confirmée, ou tenue depuis par un compte
 * qui vit (rien n'est alors demandé), elle n'est plus à révoquer ; sinon l'essai suivant attend, et après sept jours
 * l'échec va au journal de la personne. Ne lève jamais.
 */
export async function retryRevocation(id: string): Promise<void> {
  try {
    const row = await withRunnerSession((sql) => openRevocation(sql, id))
    if (!row) return
    let failed: readonly FailedRow[] = []
    let held = false
    const attempt = revokeAndRemove(pendingGrants(), {
      id,
      account: declaredOf(id, row),
      service: "retryRevocation",
      lost: () => changedMeanwhile("retryRevocation", id, "This authorization is no longer to be revoked."),
      async remove(sql, answer, opened) {
        held = opened.shared
        failed = await settle(sql, id, answer === "confirmed" || held)
      },
    })
    const outcome = await attempt.catch(async (error: unknown) => {
      // Verrous tenus ailleurs, clé du coffre absente : un essai de plus de fait, pour que l'attente et les sept jours courent.
      // Le nom seul au log, un message pourrait citer l'envoi.
      console.error(`[platform] retryRevocation: replaced authorization ${id} not tried`, error instanceof Error ? error.name : "error")
      failed = await withRunnerSession((sql) => settle(sql, id, false))
      return "not asked" as const
    })
    console.warn(`[platform] retryRevocation: replaced authorization ${id}, revocation at the provider ${held ? "not needed" : outcome}${failed.length > 0 ? ", given up after seven days" : ""}`)
    for (const one of failed) await journalFailure(one)
  } catch (error) {
    // Elle reste inscrite : le passage suivant la reprend.
    console.error(`[platform] retryRevocation: replaced authorization ${id} left for the next run`, error instanceof Error ? error.name : "error")
  }
}

/** Redemande les autorisations dont l'heure est venue ; pour l'exécutant des travaux. Ne lève jamais : les travaux passent. */
export async function retryDueRevocations(): Promise<void> {
  try {
    const due = await withRunnerSession((sql) => sql<{ id: string }[]>`select id from platform.due_revocations(${RETRIED_AT_ONCE}) as id`)
    for (const { id } of due) await retryRevocation(id)
  } catch (error) {
    console.error("[platform] retryDueRevocations: the authorizations to revoke could not be read", error)
  }
}

/** Où la personne retire elle-même l'autorisation, et chez qui, d'après ce que l'hôte déclare. */
function withdrawnAt(connector: string): { provider: string; manageUrl: string | null } {
  const declared = declaredConnector(connector)
  const flow = declared?.accesses.find((access) => access.auth.kind === "user_consent")?.auth
  return { provider: applicationFamily(connector)?.label ?? declared?.definition.label ?? connector, manageUrl: flow?.kind === "user_consent" ? (flow.revoke?.manageUrl ?? null) : null }
}

/** L'échec au journal, sous sa personne ; ne lève jamais. */
async function journalFailure({ org_id, user_id, email, connector }: FailedRow): Promise<void> {
  const { provider, manageUrl } = withdrawnAt(connector)
  const message = `A former ${provider} authorization could not be withdrawn after seven days: it may still be active there.${manageUrl ? ` Withdraw it at ${manageUrl}.` : ""}`
  const entry: JournalEntry = { org_id, user_id, user_agent: null, ...REVOCATION_JOURNAL, target: clip(connector, MAX_TARGET_CHARS), args: {}, duration_ms: null }
  failedEntry(entry, { code: "upstream_error", message }, { ctx: null, host: null, trace: {}, resultChars: message.length })
  await writeJournal(createPlatformDb({ caller: { userId: user_id, ...(email ? { email } : {}) } }), [entry])
}

/**
 * Les anciennes autorisations de la personne que le tiers n'a pas confirmé avoir retirées après sept jours, les plus
 * récentes d'abord : chez qui, et la page où les retirer elle-même. À elle seule, 90 jours.
 */
export async function unrevokedAuthorizations(db: PlatformDb, identity: Identity): Promise<UnrevokedAuthorization[]> {
  const rows = await inTransaction(db, "unrevokedAuthorizations", (sql) => sql<{ id: string; connector: string; failed_at: string }[]>`
    select id, connector, to_json(failed_at) #>> '{}' as failed_at from platform.pending_revocations
     where org_id = ${identity.org.id} and user_id = ${identity.user.id} and failed_at is not null order by failed_at desc`)
  return rows.map(({ id, connector, failed_at }) => ({ id, connector, failedAt: failed_at, ...withdrawnAt(connector) }))
}
