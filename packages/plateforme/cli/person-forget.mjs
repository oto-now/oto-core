/**
 * L'oubli d'une personne avec ses autorisations chez un tiers (`connecteurs-et-comptes.md` § Déconnecter et supprimer) :
 * `platform.forget_user`, sur la connexion d'administration, précédé de leur révocation. L'oubli se joue d'abord en
 * entier dans une transaction annulée : ce que la base refuserait (un nœud d'un autre propriétaire sous les siens) l'est
 * avant toute révocation. Une ligne du journal de l'équipe plateforme dit qui l'a lancé et des nombres, sans la personne
 * oubliée ; une autre, « commencé », la précède quand une autorisation est tenue. Lancé par `operator.mjs`, qui reçoit de quoi révoquer. Sans ce module,
 * `forget_user` lancé à la main effacerait les comptes en laissant vivre leurs autorisations.
 */
import postgres from 'postgres'
import { blockedProblem, deleteAccounts, grantTrace, outcomeLine, startedDeletion, surveyLines, tracedOnFailure, unconfirmedProblem } from './live-grants.mjs'
import { mask, urlPassword } from './masking.mjs'
import { staffOf } from './org-delete.mjs'
import { sslOption } from './ssl-option.mjs'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** La ligne du journal de l'équipe plateforme : ni cible ni identifiant, la personne n'y reste pas. */
const FORGETTING = { method: 'cli', tool: 'person', op: 'forget' }

/** L'annulation voulue de la transaction d'essai. */
const REHEARSED = new Error('rehearsed')

/** Joue l'oubli puis l'annule : lève le refus de la base, n'écrit rien. */
async function rehearse(sql, person) {
  try {
    await sql.begin(async (tx) => {
      await tx`select platform.forget_user(${person})`
      throw REHEARSED
    })
  } catch (error) {
    if (error !== REHEARSED) throw error
  }
}

/**
 * La commande. Sans `yes`, dit ce qui partirait et n'écrit rien. `by` : l'email d'un membre de l'équipe plateforme, au nom
 * de qui oublier, exigé avec `yes` et contrôlé avant toute révocation ; jamais la personne elle-même, que sa ligne
 * nommerait encore. Rend le code de sortie : 0 compté ou oublié, 1 refusé
 * ou en échec.
 * @param {{ dbUrl: string, person: string, by?: string, yes: boolean, acceptUnrevoked: boolean, authorizations: import('./live-grants.mjs').Authorizations,
 *   print: (line: string) => void, printError: (line: string) => void }} options
 */
export async function personForgetCommand({ dbUrl, person, by, yes, acceptUnrevoked, authorizations, print, printError }) {
  if (!UUID.test(person)) {
    printError(`person forget : l'identifiant interne d'une personne est attendu`)
    return 1
  }
  const started = Date.now()
  const sql = postgres(dbUrl, { max: 1, ...sslOption(dbUrl), connection: { application_name: 'oto-platform person forget' } })
  try {
    const staff = yes ? await staffOf(sql, by ?? '') : null
    if (staff === person.toLowerCase()) throw new Error(`--by : une personne ne peut pas être oubliée en son propre nom`)
    const [counts] = await sql`
      select (select count(*)::int from platform.members where user_id = ${person}) as members,
             (select count(*)::int from platform.accounts where owner_user_id = ${person}) as accounts`
    print(`person forget : ${counts.members} appartenance(s), ${counts.accounts} compte(s) de connecteur`)
    const survey = await authorizations.survey(sql, { personId: person })
    for (const line of surveyLines(survey)) print(`person forget : ${line}`)
    await rehearse(sql, person)
    if (!yes) {
      print(`person forget : rien n'est effacé sans yes`)
      return 0
    }
    const problem = blockedProblem(survey, acceptUnrevoked)
    if (problem) throw new Error(problem)
    const line = { user_id: staff, ...FORGETTING }
    const mark = await startedDeletion(sql, line, survey)
    const outcome = await authorizations.revoke(sql, { personId: person }, acceptUnrevoked)
    print(`person forget : ${outcomeLine(outcome)}`)
    const trace = { ...grantTrace(outcome, survey), ...mark }
    await tracedOnFailure(sql, line, trace, async () => {
      const unconfirmed = unconfirmedProblem(outcome, acceptUnrevoked)
      if (unconfirmed) throw new Error(unconfirmed)
      await sql.begin(async (tx) => {
        const undone = await deleteAccounts(tx, { personId: person }, acceptUnrevoked)
        if (undone) throw new Error(undone)
        await tx`select platform.forget_user(${person})`
        await tx`insert into platform.admin_journal ${tx({ ...line, args: tx.json(trace), duration_ms: Date.now() - started })}`
      })
    })
    print('person forget : personne oubliée')
    return 0
  } catch (error) {
    printError(mask(`person forget : ${error?.message ?? error}`, [urlPassword(dbUrl)]))
    return 1
  } finally {
    await sql.end({ timeout: 5 })
  }
}
