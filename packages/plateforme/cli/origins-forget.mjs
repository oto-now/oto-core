/**
 * origins forget — retire le nom d'une personne des dates et noms d'origine des contenus repris d'une autre plateforme
 * (`transfert-d-arborescence.md` § Dates et auteur d'origine), dans une organisation, sur une connexion d'administration.
 * Un nom d'origine est un texte, relié à aucun compte : `forget_user`, qui part d'un compte, ne le trouve pas. Sans
 * `--yes`, la commande compte et n'écrit rien. Le nom se lit sur l'entrée standard : un argument resterait dans `ps` et
 * l'historique du shell. Les dates restent. Un homonyme porte le même nom : l'opérateur en juge
 * au compte rendu, qui nomme les contenus. Un nouvel import de la même source remettrait le nom.
 */
import postgres from 'postgres'
import { mask, urlPassword } from './masking.mjs'
import { sslOption } from './ssl-option.mjs'

/** Contenus nommés au compte rendu ; au-delà, leur nombre. */
const NAMED_MAX = 30

/**
 * Un nom comme l'import le garde (`contentOriginSchema`) : accents composés, une espace entre deux mots ; casse ignorée.
 * @param {string} name
 */
const written = (name) => name.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()

/**
 * @param {import('postgres').Sql} sql
 * @param {{ slug: string, name: string, apply: boolean }} request
 * @returns {Promise<{ nodes: number, rows: number, paths: string[] }>}
 */
export async function forgetOrigins(sql, { slug, name, apply }) {
  const wanted = written(name)
  if (wanted === '') throw new Error('le nom attendu sur l\'entrée standard est vide')
  return sql.begin(async (tx) => {
    const [org] = await tx`select id from platform.orgs where slug = ${slug}`
    if (!org) throw new Error(`organisation inconnue : ${slug}`)
    // La comparaison se fait ici, pas en base : `lower` y dépend de la collation et laisserait un « É ».
    const matches = (/** @type {{ created_by: string | null, updated_by: string | null }} */ row) => [row.created_by, row.updated_by].some((one) => one !== null && written(one) === wanted)
    const nodes = (await tx`
      select n.id, n.path, o.created_by, o.updated_by from platform.node_origins o join platform.nodes n on n.id = o.node_id
       where n.org_id = ${org.id}`).filter(matches)
    const rows = (await tx`
      select o.block_id as id, n.path, o.created_by, o.updated_by from platform.row_origins o
        join platform.blocks b on b.id = o.block_id and b.state = o.block_state join platform.nodes n on n.id = b.node_id
       where b.org_id = ${org.id}`).filter(matches)
    if (apply) {
      const names = [...new Set([...nodes, ...rows].flatMap((row) => [row.created_by, row.updated_by]))].filter((one) => one !== null && written(one) === wanted)
      const without = tx`
        created_by = case when created_by = any (${names}::text[]) then null else created_by end,
        updated_by = case when updated_by = any (${names}::text[]) then null else updated_by end`
      await tx`update platform.node_origins set ${without} where node_id = any (${nodes.map((row) => row.id)}::uuid[])`
      await tx`update platform.row_origins set ${without} where block_id = any (${rows.map((row) => row.id)}::uuid[])`
    }
    return { nodes: nodes.length, rows: rows.length, paths: [...new Set([...nodes, ...rows].map((row) => row.path))].sort() }
  })
}

/**
 * @param {{ dbUrl: string, org: string, yes: boolean, readName: () => Promise<string>,
 *   print: (line: string) => void, printError: (line: string) => void, connect?: typeof postgres }} request
 * @returns {Promise<number>} le code de sortie
 */
export async function originsForgetCommand({ dbUrl, org, yes, readName, print, printError, connect = postgres }) {
  const secrets = [urlPassword(dbUrl)]
  const sql = connect(dbUrl, { max: 1, ...sslOption(dbUrl), connection: { application_name: 'oto-platform origins forget' } })
  try {
    const found = await forgetOrigins(sql, { slug: org, name: await readName(), apply: yes })
    print(`origins forget : ce nom est l'origine de ${found.nodes} contenu(s) et de ${found.rows} ligne(s) de tableau de ${org}${yes ? ' ; il en est retiré, les dates restent' : ''}.`)
    for (const path of found.paths.slice(0, NAMED_MAX)) print(`  ${path}`)
    if (found.paths.length > NAMED_MAX) print(`  … et ${found.paths.length - NAMED_MAX} autres`)
    if (!yes) print('origins forget : rien n\'est écrit sans --yes.')
    return 0
  } catch (error) {
    printError(mask(`origins forget : ${error?.message ?? error}`, secrets))
    return 1
  } finally {
    await sql.end({ timeout: 5 }).catch((error) => printError(mask(`origins forget : connexion mal fermée : ${error?.message ?? error}`, secrets)))
  }
}
