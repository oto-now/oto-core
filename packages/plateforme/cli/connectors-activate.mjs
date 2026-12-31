/**
 * connectors activate — active un connecteur dans une organisation (`connecteurs-et-comptes.md` § Catalogue et
 * activation), pour un hôte qui prépare un espace par script. Le geste est celui de la route
 * `POST admin/connectors/<nom>/activation`, sous la personne de `--by` : ses contrôles, ses refus et sa ligne de journal ne
 * sont pas recopiés ici. La commande ne connaît pas les connecteurs de l'hôte : `--declaration` nomme un module de l'hôte
 * qui les déclare (`registerConnectors`) et réexporte `activatingConnector` de `/server`, pris au même exemplaire du paquet
 * que la déclaration. Sans `--apply`, elle dit ce qui serait fait et n'écrit rien. La connexion d'administration ne sert
 * qu'à désigner l'organisation et la personne ; le geste court sur celle du serveur (`PLATFORM_DATABASE_URL`). Rien du mot
 * de passe d'une URL n'est jamais écrit.
 */
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import postgres from 'postgres'
import { mask, urlPassword } from './masking.mjs'
import { SLUG, staffOf } from './org-delete.mjs'
import { sslOption } from './ssl-option.mjs'

/** Un refus dit à l'opérateur : rien n'est écrit. */
class ActivationRefusal extends Error {}

const WOULD = { adopted: 'serait activé (jamais activé ni bloqué)', unblocked: 'serait débloqué', unchanged: 'est déjà actif, rien à faire' }
const DONE = { adopted: 'activé', unblocked: 'débloqué', unchanged: "déjà actif, rien n'est changé" }

/** Le service du module de l'hôte ; un module CommonJS peut ne le rendre que par `default`. */
async function hostActivation(file) {
  const loaded = await import(pathToFileURL(resolve(file)).href).catch((error) => {
    throw new ActivationRefusal(`--declaration : ${file} ne se charge pas (${error?.message ?? error}) ; un module TypeScript se charge sous tsx (NODE_OPTIONS="--import tsx")`)
  })
  const activate = loaded.activatingConnector ?? loaded.default?.activatingConnector
  if (typeof activate !== 'function') throw new ActivationRefusal(`--declaration : ${file} n'exporte pas activatingConnector, de @otomata_tech/oto_platform/server`)
  return activate
}

/** L'organisation et la personne, désignées sur la connexion d'administration, refermée avant le geste. */
async function designated(sql, slug, by) {
  if (!SLUG.test(slug)) throw new ActivationRefusal(`--org attend le slug d'une organisation (« ${slug.slice(0, 40)} »)`)
  const [org] = await sql`select id from platform.orgs where slug = ${slug}`
  if (!org) throw new ActivationRefusal(`organisation inconnue : ${slug}`)
  return { orgId: org.id, person: { userId: await staffOf(sql, by), email: by.trim().toLowerCase() } }
}

/** Le refus du geste, dans ses mots ; sans accès à l'organisation, ce que l'opérateur peut faire. */
function refusalText(error, { org, by }) {
  if (error?.code === 'not_member') return `${by} n'est pas membre de ${org} et n'y a pas d'accès en cours : ouvrez-en un (oto-platform access open)`
  return String(error?.message ?? error)
}

/**
 * La commande. Rend le code de sortie : 0 activé, à activer ou déjà actif ; 1 refusé ou en échec (message sur
 * `printError`).
 * @param {{ dbUrl: string, connector: string, org: string, by: string, declaration: string, apply: boolean,
 *   print: (line: string) => void, printError: (line: string) => void }} options
 */
export async function connectorsActivateCommand({ dbUrl, connector, org, by, declaration, apply, print, printError }) {
  const secrets = [urlPassword(dbUrl), urlPassword(process.env.PLATFORM_DATABASE_URL ?? '')]
  const sql = postgres(dbUrl, { max: 1, prepare: false, ...sslOption(dbUrl), onnotice: () => {}, connection: { application_name: 'oto-platform connectors activate' } })
  try {
    const target = await designated(sql, org, by)
    const activate = await hostActivation(declaration)
    const { label, gesture } = await activate({ ...target, connector, apply })
    print(`connectors activate : ${label} (${connector}), ${org} : ${apply ? `${DONE[gesture]}.` : `${WOULD[gesture]} ; rien n'est écrit sans --apply.`}`)
    return 0
  } catch (error) {
    printError(mask(`connectors activate : ${refusalText(error, { org, by })}`, secrets))
    return 1
  } finally {
    await sql.end({ timeout: 5 }).catch(() => {})
    // Le serveur du paquet et le module de l'hôte gardent leurs connexions : la commande finit sans les attendre.
    setTimeout(() => process.exit(), 100).unref()
  }
}
