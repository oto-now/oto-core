/**
 * Les autorisations données chez un tiers que portent les comptes d'une organisation ou d'une personne qu'on supprime
 * (`connecteurs-et-comptes.md` § Déconnecter et supprimer) : leur compte, le refus d'effacer sans révoquer, et ce que
 * l'opérateur en lit, des nombres et des noms de connecteurs. La révocation elle-même demande les connecteurs déclarés
 * et la clé du coffre : le serveur du paquet la fournit (`server/connectors/doomed-grants.ts`), la commande seule ne
 * l'a pas (`WITHOUT_CONNECTORS`) et refuse. Sans ce module, une suppression laisserait en silence une autorisation
 * vivante chez le tiers.
 */
import { randomBytes } from 'node:crypto'

/**
 * @typedef {{ orgId: string } | { personId: string }} Doomed  de qui les comptes partent
 * @typedef {{ held: number, blocked: number, reasons: string[], unmarked: number | null }} GrantSurvey  autorisations tenues ;
 *   celles qui ne peuvent pas être révoquées d'ici, et pourquoi ; comptes connectés avant l'empreinte (`null` : inconnu)
 * @typedef {{ confirmed: number, kept: number, left: number }} GrantOutcome  révoquées ; gardées, un compte qui reste y
 *   tient ; laissées vivantes sans confirmation du tiers, le seul nombre qui alerte
 * @typedef {{ survey(sql: import('postgres').Sql, doomed: Doomed): Promise<GrantSurvey>, revoke(sql: import('postgres').Sql, doomed: Doomed, accepted: boolean): Promise<GrantOutcome> }} Authorizations  `accepted` :
 *   l'opérateur accepte qu'une autorisation reste vivante ; sans lui, un compte non confirmé garde ses jetons
 */

/** Le filtre des comptes condamnés, sur `platform.accounts a`. */
export const doomedAccounts = (sql, doomed) => ('orgId' in doomed ? sql`a.org_id = ${doomed.orgId}` : sql`a.owner_user_id = ${doomed.personId}`)

/** Un compte qui tient encore une autorisation : son empreinte, et un secret ou un jeton. */
const live = (row) => row.provider_grant !== null && row.holds

const heldBy = async (sql, doomed) => {
  const [row] = await sql`
    select count(distinct a.provider_grant)::int as held from platform.accounts a
     where ${doomedAccounts(sql, doomed)} and (a.secret_ciphertext is not null or a.token_ciphertext is not null)`
  return row.held
}

/** Parmi elles, celles qu'un compte qui reste tient encore. */
const keptBy = async (sql, doomed) => {
  const [row] = await sql`
    select count(distinct o.provider_grant)::int as kept from platform.accounts o
     where o.id in (select a.id from platform.accounts a where ${doomedAccounts(sql, doomed)})
       and (o.secret_ciphertext is not null or o.token_ciphertext is not null)
       and exists (
         select 1 from platform.accounts a
          where a.provider_grant = o.provider_grant and (${doomedAccounts(sql, doomed)}) is not true
            and (a.secret_ciphertext is not null or a.token_ciphertext is not null))`
  return row.kept
}

/** La commande seule : elle compte et ne révoque rien. @type {Authorizations} */
export const WITHOUT_CONNECTORS = {
  async survey(sql, doomed) {
    const held = await heldBy(sql, doomed)
    return { held, blocked: held, reasons: held > 0 ? ["cette commande ne connaît pas les connecteurs de l'hôte : passer par deleteOrganization (/operator), dans un processus qui les déclare"] : [], unmarked: null }
  },
  async revoke(sql, doomed) {
    const [held, kept] = [await heldBy(sql, doomed), await keptBy(sql, doomed)]
    return { confirmed: 0, kept, left: held - kept }
  },
}

/** Ce que l'opérateur lit avant toute écriture. @param {GrantSurvey} survey */
export function surveyLines({ held, blocked, reasons, unmarked }) {
  return [
    `autorisations chez un tiers : ${held} tenue(s) par ces comptes, dont ${blocked} impossible(s) à révoquer d'ici`,
    ...reasons.map((reason) => `  ${reason}`),
    ...(unmarked ? [`  ${unmarked} compte(s) connecté(s) avant l'empreinte : jamais révoqué(s), l'autorisation se retire chez le tiers`] : []),
  ]
}

/** Ce que le tiers a répondu, dit avant la suppression : une panne ensuite ne le perd pas. @param {GrantOutcome} outcome */
export const outcomeLine = ({ confirmed, kept, left }) =>
  `autorisations chez un tiers : ${confirmed} révoquée(s), ${kept} gardée(s) (un compte qui reste y tient), ${left} laissée(s) vivante(s) sans confirmation du tiers`

/** Pourquoi rien ne s'efface, ou `null`. @param {GrantSurvey} survey @param {boolean} accepted */
export const blockedProblem = ({ blocked }, accepted) =>
  blocked > 0 && !accepted ? `${blocked} autorisation(s) resteraient vivantes chez le tiers sans pouvoir être révoquées (raisons ci-dessus). Rien n'est supprimé ; l'accepter : --accept-unrevoked (acceptUnrevoked)` : null

/** Pourquoi la suppression s'arrête après la révocation, ou `null`. @param {GrantOutcome} outcome @param {boolean} accepted */
export const unconfirmedProblem = ({ left }, accepted) =>
  left > 0 && !accepted
    ? `${left} autorisation(s) non confirmée(s) par le tiers : leurs comptes gardent de quoi les révoquer, et rien n'est supprimé. Relancez la commande. Si le tiers refuse encore (jeton déjà mort, autorisation déjà retirée chez lui), --accept-unrevoked (acceptUnrevoked) supprime quand même`
    : null

/** Les nombres qu'une ligne du journal de l'équipe plateforme garde : révoquées, gardées, laissées vivantes, comptes sans empreinte. */
export const grantTrace = ({ confirmed, kept, left }, { unmarked }) => ({ revoked: confirmed, kept, left, unmarked })

/**
 * La ligne « commencé » d'une suppression qui va demander des révocations, écrite et attendue avant la première : elle ne
 * s'écrit pas, rien ne part. Rend le repère que `trace` porte jusqu'à la ligne qui l'achève, sous les conventions de
 * `server/journal-marks.ts` (`:started`, `_started`), que le serveur seul peut importer ; vide sans autorisation tenue.
 * @param {import('postgres').Sql} sql
 * @param {{ user_id: string, method: string, tool: string, op: string, target?: string }} line
 * @param {GrantSurvey} survey
 * @returns {Promise<{ _started?: string }>}
 */
export async function startedDeletion(sql, line, { held }) {
  if (held === 0) return {}
  const mark = { _started: randomBytes(12).toString('hex') }
  await sql`insert into platform.admin_journal ${sql({ ...line, method: `${line.method}:started`, args: sql.json(mark) })}`.catch((error) => {
    throw new Error(`rien n'est révoqué ni supprimé : la ligne « commencé » ne s'écrit pas au journal de l'équipe plateforme (${error?.message ?? error})`)
  })
  return mark
}

/**
 * `run`, la suite d'une révocation ; en échec, ce qui a été révoqué, et qui ne se reprend pas, laisse sa ligne au journal
 * de l'équipe plateforme avant que l'échec remonte ; une ligne « commencé » (`startedDeletion`) est achevée de même. Ni
 * l'une ni l'autre : aucune ligne.
 * @template T
 * @param {import('postgres').Sql} sql
 * @param {{ user_id: string, method: string, tool: string, op: string, target?: string }} line
 * @param {ReturnType<typeof grantTrace> & { _started?: string }} trace
 * @param {() => Promise<T>} run
 */
export async function tracedOnFailure(sql, line, trace, run) {
  try {
    return await run()
  } catch (error) {
    if (trace.revoked > 0 || trace._started) {
      const failed = { ...line, args: sql.json(trace), is_error: true, error: trace.revoked > 0 ? 'authorizations revoked, deletion not finished: run it again' : 'deletion not finished: run it again' }
      await sql`insert into platform.admin_journal ${sql(failed)}`.catch((untraced) => {
        throw new Error(`${error?.message ?? error} ; et la trace n'a pas pu s'écrire au journal : ${untraced?.message ?? untraced}`)
      })
    }
    throw error
  }
}

/**
 * Supprime les comptes condamnés, dans la transaction de la suppression. Rend pourquoi l'annuler, ou `null` : un compte
 * reconnecté depuis la révocation tiendrait une autorisation que personne n'a révoquée.
 * @param {import('postgres').TransactionSql} tx
 * @param {Doomed} doomed
 * @param {boolean} accepted
 */
export async function deleteAccounts(tx, doomed, accepted) {
  const rows = await tx`
    delete from platform.accounts a where ${doomedAccounts(tx, doomed)}
    returning a.provider_grant, (a.secret_ciphertext is not null or a.token_ciphertext is not null) as holds`
  return !accepted && rows.some(live) ? 'un compte a été reconnecté pendant la commande, rien n\'est supprimé en base : relancez-la' : null
}
