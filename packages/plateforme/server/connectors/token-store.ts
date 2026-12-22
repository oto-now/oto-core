// Le jeton d'un échange ou d'un consentement sur la ligne d'un compte réel (`connecteurs-et-comptes.md` § Comptes à
// plusieurs champs et réglages, « Exécution ») : lu, écrit sous condition de la version du secret, et l'échange lui-même
// sous le verrou des échanges du compte, un seul à la fois. Ouvert par `account-secret.ts` pour un appel. Sans ce
// module, deux échanges simultanés présenteraient le même jeton de rafraîchissement, et un jeton obtenu par une saisie
// remplacée écraserait celui de la nouvelle. Aucun jeton ni secret n'en sort, ni par un refus, ni par un log.
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import type { Tx } from "../sql"
import type { StoredToken, TokenStore } from "./auth"
import { withExchangePlace } from "./exchange-slots"
import { decryptToken, encryptCredential, encryptToken } from "./vault"

/**
 * Le secret d'un compte tel qu'ouvert pour un appel : ses champs (ceux du compte, jamais ceux de l'hôte) et sa version
 * (`secret_updated_at`), tenus à jour par les écritures de son `tokenStore`, et la liaison pour laquelle l'appel l'envoie
 * (`origin` : celle de la définition qui appelle, pour un connecteur privé ; `null` pour tout autre), qui ne change plus.
 */
export type OpenedSecret = { fields: Record<string, string>; version: string | null; origin: string | null }

/**
 * Ce que l'ouverture d'un compte donne à son `tokenStore` : `reopen`, qui rouvre un secret changé depuis ; `underLock`, ce
 * qui se relit sous le verrou des échanges avant de joindre le tiers, dans sa transaction (l'application OAuth d'un
 * connecteur privé, remplacée ou retirée entre-temps) ; un refus qu'il lève arrête l'échange, rien n'est envoyé.
 */
export type AccountReopening = { reopen: (ciphertext: string) => Record<string, string>; underLock?: (sql: Tx) => Promise<void> }

/** La classe du verrou consultatif des échanges de jeton d'un compte, clé `account_id` (`database-patterns.md`). */
export const TOKEN_EXCHANGE_LOCK = 7701
/** Un verrou attendu au-delà de sa borne : `lock_timeout` (55P03), ou `statement_timeout` (57014), armés à la même durée. */
const LOCK_WAIT_EXPIRED = new Set(["55P03", "57014"])

/**
 * Refuse un compte dont le secret a été posé, pendant l'appel, pour une autre liaison que celle de la définition qui
 * appelle : le jeton d'une reconnexion faite sous la nouvelle version partirait sinon à l'ancienne adresse.
 */
function requireSameOrigin(accountId: string, opened: OpenedSecret, kept: string | null): void {
  if (opened.origin === null || kept === opened.origin) return
  console.error(`[platform] tokenStore: account ${accountId} was set for other addresses during this call, nothing sent`)
  throw new PlatformError("conflict", "This account was connected again meanwhile, for a new version of its connector: nothing was sent. Call again.", { reason: "definition_changed" })
}

/**
 * Le jeton gardé d'un compte, lu dans la transaction de `sql` avec la liaison de son secret, qui doit être celle de
 * l'appel ; son âge compté par l'horloge de la base.
 */
async function readToken(sql: Tx, accountId: string, opened: OpenedSecret): Promise<StoredToken | null> {
  const [row] = await sql<{ token: string | null; expires_at: string | null; age_ms: number | null; scopes: string[] | null; secret_origin: string | null }[]>`
    select platform.account_token(${accountId}) as token, to_json(a.token_expires_at) #>> '{}' as expires_at,
           (extract(epoch from (pg_catalog.now() - a.token_obtained_at)) * 1000)::float8 as age_ms, a.granted_scopes as scopes, a.secret_origin
      from platform.accounts a where a.id = ${accountId}`
  if (row) requireSameOrigin(accountId, opened, row.secret_origin)
  if (!row?.token) return null
  return {
    token: decryptToken(accountId, row.token),
    expiresAt: row.expires_at ? new Date(row.expires_at) : null,
    ...(row.age_ms !== null ? { ageMs: row.age_ms } : {}),
    ...(row.scopes ? { scopes: row.scopes } : {}),
  }
}

/**
 * Prend le verrou des échanges du compte (`pg_advisory_xact_lock`, classe 7701), rendu à la fin de la transaction.
 * L'attente, et la transaction entière, sont bornées par `boundMs` (`exchangeBoundMs`) : `lock_timeout` et
 * `statement_timeout` le temps de l'attente, `idle_in_transaction_session_timeout` jusqu'à la fin, pour que la base coupe
 * un échange qui ne finit pas et rende son verrou. L'attente expirée est un refus à rejouer (`upstream_error`).
 */
async function lockExchanges(sql: Tx, accountId: string, boundMs: number): Promise<void> {
  const bound = `${Math.ceil(boundMs)}ms`
  const [kept] = await sql<{ statement: string; lock: string }[]>`
    select pg_catalog.current_setting('statement_timeout') as statement, pg_catalog.current_setting('lock_timeout') as lock`
  await sql`select pg_catalog.set_config('statement_timeout', ${bound}, true), pg_catalog.set_config('lock_timeout', ${bound}, true),
                   pg_catalog.set_config('idle_in_transaction_session_timeout', ${bound}, true)`
  try {
    await sql`select pg_catalog.pg_advisory_xact_lock(${TOKEN_EXCHANGE_LOCK}, pg_catalog.hashtext(${accountId}::text))`
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (typeof code !== "string" || !LOCK_WAIT_EXPIRED.has(code)) throw error
    console.error(`[platform] tokenStore: account ${accountId} still held by another token exchange after ${bound}`)
    throw new PlatformError("upstream_error", "Another call is still renewing the token of this account. Retry later.")
  }
  await sql`select pg_catalog.set_config('statement_timeout', ${kept.statement}, true), pg_catalog.set_config('lock_timeout', ${kept.lock}, true)`
}

/**
 * L'écriture d'un jeton : la version du secret qu'elle a rangée, ou pourquoi aucune ligne n'a été écrite. `superseded` :
 * le secret a changé depuis son ouverture (une reconnexion, une nouvelle saisie), le plus récent est gardé ; `gone` : le
 * compte n'existe plus ; `no_use` : l'appelant ne s'en sert plus (son niveau retiré pendant l'appel) ; `unexplained` :
 * rien de cela.
 */
type WriteOutcome = { written: string | null } | { missed: "superseded" | "gone" | "no_use" | "unexplained" }

/**
 * Le refus d'un jeton qui n'a pas pu être rangé, hors du cas prévu (un secret remplacé entre-temps) : jamais un échec
 * silencieux, le jeton obtenu chez le tiers (un jeton de rafraîchissement qui a tourné compris) serait perdu sans trace.
 */
function unwritten(accountId: string, missed: "gone" | "no_use" | "unexplained"): PlatformError {
  console.error(`[platform] tokenStore: renewed token of account ${accountId} not written (${missed})`)
  if (missed === "gone") return new PlatformError("conflict", `Account ${accountId} was removed during this call: its renewed token could not be kept.`, { reason: "account_gone" })
  if (missed === "no_use") return new PlatformError("forbidden", `Account ${accountId} is no longer yours to use: its renewed token could not be kept.`, { reason: "account_unusable" })
  return new PlatformError("internal", "Internal error.")
}

/**
 * Le jeton d'un échange ou d'un consentement, lu et écrit sur la ligne du compte, chiffré à part du secret saisi, avec son
 * âge (`now() - token_obtained_at`). Une écriture ne vaut que si le secret du compte n'a pas changé depuis son ouverture
 * (`secret_updated_at` inchangé, condition de l'`update` lui-même) : un jeton obtenu par l'ancienne saisie ne remplace
 * jamais celui de la nouvelle. Les champs rendus avec le jeton (un jeton de rafraîchissement neuf) sont fusionnés dans le
 * secret ouvert et rangés chiffrés par la même écriture, qui avance la version. Un échange court sous le verrou du compte
 * (`exclusive`), dans une transaction du rôle du serveur où il relit le jeton et le secret, puis écrit : un secret changé
 * depuis l'ouverture (un jeton de rafraîchissement qu'un échange concurrent a fait tourner) est rouvert par `reopen`, et
 * l'écriture vaut contre sa version relue ; la liaison du secret se revérifie à chaque lecture (`requireSameOrigin`), et
 * ce que l'appelant relit sous ce verrou (`underLock`) avant toute demande. Une écriture sans ligne hors de ce cas (le compte supprimé, ou dont l'appelant
 * ne se sert plus, pendant l'appel) lève un refus nommé (`unwritten`) : le jeton n'est jamais perdu en silence. Avant
 * toute connexion, l'échange prend une place parmi ceux du processus (`withExchangePlace`, deux à la fois). La transaction
 * reste ouverte pendant la demande au tiers, bornée par `exchangeBoundMs` (le délai court d'un échange,
 * `TOKEN_EXCHANGE_TIMEOUT_MS`) : un verrou de session ne tiendrait pas derrière le pooler en mode transaction, et un verrou
 * rendu avant la réponse laisserait un second échange présenter le même jeton de rafraîchissement.
 */
export function tokenStore(db: PlatformDb, accountId: string, opened: OpenedSecret, { reopen, underLock }: AccountReopening): TokenStore {
  return {
    read: () => inTransaction(db, "tokenStore: account_token", (sql) => readToken(sql, accountId, opened)),
    async write({ token, expiresAt, scopes }: StoredToken, secret?: Readonly<Record<string, string>>) {
      const access = encryptToken(accountId, token)
      const fields = secret ? { ...opened.fields, ...secret } : null
      // Des droits dits remplacent ceux du compte ; sans eux (un échange, un compte de service sans niveaux), rien n'y touche.
      const outcome = await inTransaction(
        db,
        "tokenStore: accounts update",
        async (sql): Promise<WriteOutcome> => {
          const [written] = await sql<{ version: string | null }[]>`
            update platform.accounts
               set token_ciphertext = ${access}, token_expires_at = ${expiresAt}, token_obtained_at = now(),
                   granted_scopes = coalesce(${scopes ?? null}::text[], granted_scopes)
                   ${fields ? sql`, secret_ciphertext = ${encryptCredential(accountId, fields)}, secret_fields = ${Object.keys(fields).sort()}::text[], secret_updated_at = now()` : sql``}
             where id = ${accountId} and secret_updated_at is not distinct from ${opened.version}::text::timestamptz
             returning to_json(secret_updated_at) #>> '{}' as version`
          if (written) return { written: written.version }
          // Aucune ligne : la raison se lit dans la même transaction, jamais supposée.
          const [found] = await sql<{ uses: boolean; same: boolean }[]>`
            select platform.uses_account(a.id) as uses, a.secret_updated_at is not distinct from ${opened.version}::text::timestamptz as same
              from platform.accounts a where a.id = ${accountId}`
          if (!found) return { missed: "gone" }
          if (!found.uses) return { missed: "no_use" }
          return { missed: found.same ? "unexplained" : "superseded" }
        },
        "server",
      )
      if ("written" in outcome) {
        opened.version = outcome.written
        if (fields) opened.fields = fields
        return true
      }
      if (outcome.missed === "superseded") return false
      throw unwritten(accountId, outcome.missed)
    },
    exclusive: (boundMs, run) =>
      withExchangePlace(boundMs, () =>
        inTransaction(
          db,
          "tokenStore: token exchange",
          async (sql) => {
            await lockExchanges(sql, accountId, boundMs)
            const [row] = await sql<{ secret: string | null; version: string | null; secret_origin: string | null }[]>`
              select platform.account_secret(${accountId}) as secret, to_json(a.secret_updated_at) #>> '{}' as version, a.secret_origin
                from platform.accounts a where a.id = ${accountId}`
            // Avant de rouvrir : un secret posé pour une autre liaison ne se déchiffre pas pour celle-ci.
            if (row) requireSameOrigin(accountId, opened, row.secret_origin)
            let fields: Record<string, string> | null = null
            if (row?.secret && row.version !== opened.version) {
              fields = reopen(row.secret)
              opened.fields = fields
              opened.version = row.version
            }
            await underLock?.(sql)
            return run({ token: await readToken(sql, accountId, opened), fields })
          },
          "server",
        ),
      ),
  }
}
