// Les autorisations chez un tiers des comptes d'une organisation supprimée ou d'une personne oubliée
// (`connecteurs-et-comptes.md` § Déconnecter et supprimer) : comptées, puis révoquées quand aucun compte qui reste n'y
// tient, par le chemin et sous les verrous d'une déconnexion (`disconnect.ts`), sur la connexion d'administration de
// l'opérateur. Une autorisation est demandée une fois pour tous les comptes condamnés qui y tiennent : confirmée, ils
// perdent leurs jetons ensemble ; sinon ils les gardent tous, de quoi la redemander à la relance. Rien n'en sort que des
// nombres et des noms de connecteurs. Sans ce module, une suppression laisserait ces autorisations vivantes chez le tiers.
import type { Sql } from "postgres"
import { doomedAccounts, doomedRevocations, heldByOthers, type Authorizations, type Doomed } from "../../cli/live-grants.mjs"
import { declaredConnector } from "../catalog/connector-source"
import { changedMeanwhile, PlatformError } from "../errors"
import { PlatformConfigError, type Tx } from "../sql"
import { canRevoke, consentOf, resolved, revokeAndRemove, tokenToRevoke, type ConsentAccount, type GrantSession, type Opened, type Outcome } from "./disconnect"
import { TOKEN_EXCHANGE_TIMEOUT_MS } from "./token-endpoint"

type DoomedRow = { id: string; connector: string; access: string | null; provider_grant: string | null; secret: string | null; token: string | null; application_id: string | null; private: boolean; pending: boolean }
/** Un compte condamné, ou une autorisation à révoquer de la même personne ou organisation (`pending`), qui compte comme un compte ; `blocked` : pourquoi son autorisation ne se révoque pas d'ici, `null` si elle le peut. */
type DoomedAccount = { row: DoomedRow; consent: ConsentAccount | null; blocked: string | null }

/** Pourquoi l'autorisation de ce compte ne peut pas être révoquée par ce processus, ou `null`. */
function blockedReason(row: DoomedRow, consent: ConsentAccount | null): string | null {
  if (row.private) return "un connecteur privé ne révoque jamais"
  const revocation = consent?.revocation
  if (!revocation) return `${row.connector} : non déclaré par ce processus, ou déclaré sans révocation`
  if (!canRevoke(consent)) return `${row.connector} : application OAuth absente de ce processus`
  try {
    return tokenToRevoke(row.id, revocation, row) === null ? `${row.connector} : jeton absent, ou illisible sous la clé du coffre de ce processus` : null
  } catch (error) {
    if (error instanceof PlatformConfigError) return error.message
    throw error
  }
}

/** Les comptes condamnés qui tiennent un secret ou un jeton, et les autorisations à révoquer. */
async function doomedOf(sql: Sql, doomed: Doomed): Promise<DoomedAccount[]> {
  const rows = await sql<DoomedRow[]>`
    select a.id, a.connector, a.access, a.provider_grant, a.secret_ciphertext as secret, a.token_ciphertext as token, a.application_id,
           exists (select 1 from platform.private_connectors p where p.org_id = a.org_id and p.name = a.connector) as private, false as pending
      from platform.accounts a
     where ${doomedAccounts(sql, doomed)} and (a.secret_ciphertext is not null or a.token_ciphertext is not null)
    union all
    select r.id, r.connector, r.access, r.provider_grant, null, r.token_ciphertext, r.application_id, false, true
      from platform.pending_revocations r where ${doomedRevocations(sql, doomed)} and r.token_ciphertext is not null
     order by pending, id`
  const accounts: DoomedAccount[] = []
  for (const row of rows) {
    const consent = consentOf(declaredConnector(row.connector), row.private, row)
    // L'application de l'organisation relue comme sous les verrous : partie ou à ressaisir, l'opérateur le lit avant d'écrire.
    const own = consent?.byOrganisation ? await sql.begin((tx) => resolved(tx, consent, row)) : consent
    accounts.push({ row, consent, blocked: row.provider_grant === null ? null : blockedReason(row, own) })
  }
  return accounts
}

/**
 * La session de l'opérateur : la connexion d'administration, sans appelant ni droits à relire. `shared` ne compte que les
 * comptes qui restent : ceux que la même suppression emporte n'y tiennent plus.
 */
const operatorGrants = (sql: Sql, doomed: Doomed): GrantSession => ({
  async transaction<T>(_service: string, fn: (tx: Tx) => Promise<T>) {
    const { value } = await sql.begin(async (tx) => ({ value: await fn(tx) }))
    return value as T
  },
  async read(tx, id) {
    const [row] = await tx<Opened[]>`
      select o.provider_grant, o.secret_ciphertext as secret, o.token_ciphertext as token, o.application_id,
             ${heldByOthers(tx, doomed, tx`o.provider_grant`)} as shared, false as pending
        from platform.accounts o where o.id = ${id}
      union all
      select o.provider_grant, null, o.token_ciphertext, o.application_id, ${heldByOthers(tx, doomed, tx`o.provider_grant`)}, true
        from platform.pending_revocations o where o.id = ${id} and o.token_ciphertext is not null`
    return row ?? null
  },
})

/** Les comptes condamnés d'une autorisation perdent leurs jetons et restent à reconnecter ; leurs lignes partent avec la suppression. Elle n'est plus à révoquer. */
async function emptyAccounts(tx: Tx, doomed: Doomed, grant: string | null): Promise<void> {
  await tx`delete from platform.pending_revocations r where r.provider_grant = ${grant} and ${doomedRevocations(tx, doomed)}`
  await tx`
  update platform.accounts a
     set secret_ciphertext = null, secret_fields = '{}'::text[], secret_updated_at = now(),
         token_ciphertext = null, token_expires_at = null, token_obtained_at = null, granted_scopes = null, provider_grant = null, application_id = null,
         status_reason = case when a.status = 'active' then 'its authorization was withdrawn before a deletion' else a.status_reason end,
         status = case when a.status = 'active' then 'error' else a.status end
   where a.provider_grant = ${grant} and ${doomedAccounts(tx, doomed)}`
}

/** `kept` : un compte qui reste y tient, rien n'est demandé ; `not asked` : personne d'autre n'y tient, mais rien ne permet de demander. */
type Settled = Outcome | "kept"

/**
 * Demande la révocation par le compte `account`. Ses jetons, et ceux des autres comptes condamnés de la même autorisation,
 * ne s'effacent que si elle est confirmée, si un compte qui reste la garde et que `release` le permet, ou si l'opérateur
 * accepte de la laisser vivre (`accepted`).
 */
async function settle(sql: Sql, doomed: Doomed, { row, consent, blocked }: DoomedAccount, { release, accepted }: { release: boolean; accepted: boolean }): Promise<Settled> {
  const account = consent && blocked === null ? consent : { said: { provider: row.connector, application: null }, revocation: null, byOrganisation: false, timeoutMs: TOKEN_EXCHANGE_TIMEOUT_MS }
  let kept = false
  try {
    const outcome = await revokeAndRemove(operatorGrants(sql, doomed), {
      id: row.id,
      account,
      service: "revokingAuthorizations",
      lost: () => changedMeanwhile("revokingAuthorizations", row.id, "An account changed meanwhile. Run the command again."),
      async remove(tx, answer, opened) {
        kept = opened.shared
        if (answer === "confirmed" || accepted || (kept && release)) await emptyAccounts(tx, doomed, opened.provider_grant)
      },
    })
    return kept ? "kept" : outcome
  } catch (error) {
    // Un compte changé ou tenu par un autre geste : rien n'est confirmé, la relance le reprendra, et le compte rendu des autres reste.
    if (error instanceof PlatformError) return "unconfirmed"
    throw error
  }
}

/** Ce que le serveur sait faire des autorisations d'une suppression, pour `org-delete.mjs` et `person-forget.mjs`. */
export const revokingAuthorizations: Authorizations = {
  async survey(sql, doomed) {
    const accounts = await doomedOf(sql, doomed)
    const marked = accounts.filter(({ row }) => row.provider_grant !== null)
    const held = new Set(marked.map(({ row }) => row.provider_grant))
    const revocable = new Set(marked.filter(({ blocked }) => blocked === null).map(({ row }) => row.provider_grant))
    return {
      held: held.size,
      blocked: held.size - revocable.size,
      reasons: [...new Set(marked.flatMap(({ blocked }) => blocked ?? []))].sort(),
      unmarked: accounts.filter(({ row, consent }) => row.provider_grant === null && consent?.revocation).length,
    }
  },

  async revoke(sql, doomed, accepted) {
    const grants = new Map<string, DoomedAccount[]>()
    for (const account of await doomedOf(sql, doomed)) {
      const grant = account.row.provider_grant
      if (grant !== null) grants.set(grant, [...(grants.get(grant) ?? []), account])
    }
    const outcomes = new Map<string, Settled>()
    const settleGrant = async (grant: string, accounts: DoomedAccount[], release: boolean) => {
      const revocable = accounts.filter(({ blocked }) => blocked === null)
      const asked = revocable.length > 0 ? revocable : accounts.slice(0, 1)
      // Un jeton refusé n'est pas le dernier mot : un autre compte de la même autorisation peut en tenir un qui vit encore.
      for (const [index, account] of asked.entries()) {
        const outcome = await settle(sql, doomed, account, { release, accepted: accepted && index === asked.length - 1 })
        outcomes.set(grant, outcome)
        if (outcome === "confirmed" || outcome === "kept") return
      }
    }
    for (const [grant, accounts] of grants) await settleGrant(grant, accounts, accepted)
    // Les comptes dont l'autorisation reste à d'autres ne perdent leurs jetons que si la suppression va au bout. Redemandé
    // sous le verrou : si l'autre compte est parti entre-temps, celui-ci est devenu le dernier, et révoque.
    if (!accepted && ![...outcomes.values()].some((outcome) => outcome === "unconfirmed" || outcome === "not asked")) {
      for (const [grant, accounts] of grants) if (outcomes.get(grant) === "kept") await settleGrant(grant, accounts, true)
    }
    const count = (...among: Settled[]) => [...outcomes.values()].filter((outcome) => among.includes(outcome)).length
    // Une autorisation qu'on n'a pas pu demander (jeton illisible, connecteur absent) reste vivante, comme une non confirmée.
    return { confirmed: count("confirmed"), kept: count("kept"), left: count("unconfirmed", "not asked") }
  },
}
