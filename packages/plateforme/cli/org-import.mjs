/**
 * org import — crée une organisation neuve à partir du dossier d'`org export`, déchiffré et sorti de son archive
 * (`administration-et-cellule.md` § Export et import d'une organisation). Sans `--yes`, vérifie tout et n'écrit rien.
 *
 * Ce que la copie n'apporte jamais : un accès. Les personnes ne sont rapprochées que par l'adresse sous laquelle elles
 * se sont déjà connectées à cette instance, les autres sont absentes ; chacune entre simple membre, sauf
 * les administrateurs que l'opérateur nomme (`--admin`) ; les liens publics arrivent fermés, les comptes et
 * les connecteurs éteints, sans clé ; ni invitation, ni accès de l'équipe de l'instance, ni entrée par domaine. La
 * base s'écrit en une transaction, après les fichiers joints : un échec retire ceux qui sont partis.
 */
import postgres from 'postgres'
import { mask, urlPassword } from './masking.mjs'
import { commandStore, SLUG, staffOf } from './org-delete.mjs'
import { tableFile } from './org-folder.mjs'
import { openFolder, OrgImportRefusal } from './org-import-read.mjs'
import { connectorLines, previewLines, previewRows } from './org-import-preview.mjs'
import { arrangeNodes, LOADED, readIdentifiers, rowLoader, rowsOf } from './org-import-rows.mjs'
import { EXPORTED } from './org-map.mjs'
import { sslOption } from './ssl-option.mjs'
import { STORAGE_VARIABLES } from './storage.mjs'

const PREFIX = /^[a-z][a-z0-9]{1,11}$/

/**
 * @typedef {import('postgres').Sql} Sql
 * @typedef {import('./storage.mjs').CommandStore} Store
 * @typedef {{ dir: string, slug: string, prefix: string, name?: string, by?: string, admins?: string[], apply: boolean }} ImportRequest
 * @typedef {import('./org-import-rows.mjs').Loaded} Loaded
 */

/** Le slug et le préfixe sont libres. */
async function checkFree(/** @type {Sql} */ sql, /** @type {ImportRequest} */ { slug, prefix }) {
  if (!SLUG.test(slug)) throw new OrgImportRefusal("--org attend le slug de l'organisation à créer")
  if (!PREFIX.test(prefix)) throw new OrgImportRefusal('--prefix attend 2 à 12 lettres minuscules ou chiffres, une lettre d’abord')
  const taken = await sql`select slug = ${slug} as slug from platform.orgs where slug = ${slug} or prefix = ${prefix}`
  if (taken.length > 0) throw new OrgImportRefusal(`${taken.some((org) => org.slug) ? `slug déjà pris : ${slug}` : `préfixe déjà pris : ${prefix}`} ; un import crée une organisation neuve`)
}

/**
 * Qui, ici, a chaque adresse : une personne qui s'est déjà connectée sous elle, et une seule. Une adresse que deux
 * personnes portent, ou que personne n'a confirmée en se connectant, ne rapproche personne.
 * @param {Sql} sql
 * @param {Map<string, string>} addresses
 */
async function matchPeople(sql, addresses) {
  const rows = await sql`
    select lower(m.email) as email, min(m.user_id::text) as id from platform.members m
     where lower(m.email) = any(${[...new Set(addresses.values())]}::text[]) and m.last_sign_in_at is not null
     group by lower(m.email) having count(distinct m.user_id) = 1`
  const here = new Map(rows.map((row) => [row.email, row.id]))
  const people = new Map()
  const used = new Set()
  for (const [from, email] of addresses) {
    const id = here.get(email)
    if (!id || used.has(id)) continue
    used.add(id)
    people.set(from, { id, email })
  }
  return people
}

/** Les administrateurs que l'opérateur nomme sont de ceux que le dossier et l'instance ont en commun. */
function namedAdmins(/** @type {string[]} */ named, /** @type {Map<string, { email: string }>} */ people) {
  const matched = new Set([...people.values()].map(({ email }) => email))
  const admins = new Set(named.map((address) => address.trim().toLowerCase()))
  const unknown = [...admins].filter((address) => !matched.has(address))
  if (unknown.length > 0) throw new OrgImportRefusal(`--admin : ${unknown.join(', ')} n'est pas un membre rapproché`)
  return admins
}

/** Insère des lignes : les colonnes de la carte seules, chaque valeur lue par la base au type de sa colonne. */
async function insertRows(/** @type {Sql} */ sql, /** @type {import('./org-map.mjs').ExportedTable} */ table, /** @type {Loaded[]} */ rows) {
  if (rows.length === 0) return
  const target = sql(`platform.${table.name}`)
  try {
    await sql`
      insert into ${target} (${sql(table.columns)})
      select ${table.columns.map((column) => sql`r.${sql(column)}`).reduce((list, one) => sql`${list}, ${one}`)}
        from unnest(${rows.map(({ line }) => line)}::text[], ${rows.map(({ over }) => JSON.stringify(over))}::text[]) with ordinality as l(line, over, rank),
             jsonb_populate_record(null::${target}, l.line::jsonb || l.over::jsonb) r
       order by l.rank`
  } catch (error) {
    // Le message de la base peut citer une valeur : seul son code se dit.
    throw error instanceof postgres.PostgresError ? new OrgImportRefusal(`${table.name} : ligne refusée par la base (${error.code}), rien n'est importé`) : error
  }
}

/** Les pages, rang par rang ; le dossier d'une équipe se pose avant ce qu'il contient, que la base juge sur lui. */
async function insertNodes(/** @type {Sql} */ sql, /** @type {any} */ table, /** @type {Loaded[][]} */ levels, /** @type {Map<string, string>} */ teamOfRoot) {
  for (const level of levels) {
    for (let at = 0; at < level.length; at += 1000) await insertRows(sql, table, level.slice(at, at + 1000))
    const roots = level.map(({ over }) => over.id).filter((id) => teamOfRoot.has(id))
    for (const id of roots) await sql`update platform.teams set root_node_id = ${id} where id = ${/** @type {string} */ (teamOfRoot.get(id))}`
  }
}

/**
 * La base, en une transaction : chaque table dans l'ordre de la carte, l'espace privé de chaque membre, la ligne au
 * journal d'administration.
 */
async function writeRows(/** @type {Sql} */ sql, /** @type {any} */ { folder, loader, ids, people, org, staff, started }) {
  const counts = {}
  const teamOfRoot = new Map()
  let moved = 0
  for (const table of LOADED) {
    counts[table.name] = { written: 0, skipped: 0 }
    const nodes = []
    for await (const page of folder.pages(tableFile(table.name))) {
      const read = page.map((/** @type {string} */ line) => loader.load(table, line))
      const kept = read.filter((/** @type {any} */ one) => one.loaded)
      counts[table.name].written += kept.length
      counts[table.name].skipped += read.length - kept.length
      if (table.name === 'teams') kept.forEach((/** @type {any} */ { row }) => teamOfRoot.set(ids.get(row.root_node_id), ids.get(row.id)))
      // L'identifiant neuf d'une page se lit aussi hors de sa ligne : ses enfants et le dossier de son équipe s'y rangent.
      if (table.name === 'nodes') nodes.push(...kept.map((/** @type {any} */ { row, loaded }) => ({ row: { id: row.id, parent_id: row.parent_id, path: row.path }, loaded: { line: loaded.line, over: { ...loaded.over, id: ids.get(row.id) } } })))
      else await insertRows(sql, table, kept.map((/** @type {any} */ one) => one.loaded))
    }
    if (table.name === 'nodes') {
      const arranged = arrangeNodes(nodes)
      moved = arranged.moved
      await insertNodes(sql, table, arranged.levels, teamOfRoot)
    }
    // La liste commune ne porte que sa clé interne, qui est aussi son libellé (`keepDeclaredConnector`).
    if (table.name === 'private_connectors') await sql`insert into platform.connectors (name, label) select name, name from platform.private_connectors where org_id = ${org.id} on conflict (name) do nothing`
  }
  for (const { id } of people.values()) await sql`select platform.ensure_private_space(${org.id}, ${id})`
  await sql`insert into platform.admin_journal ${sql({ user_id: staff, method: 'cli', tool: 'org', op: 'import', org_id: org.id, target: `org:${org.slug}`, args: sql.json({ membres: people.size }), duration_ms: Date.now() - started })}`
  return { counts, moved }
}

/** Les fichiers joints, envoyés sous leur identifiant neuf ; `sent` garde ceux qui sont partis. */
async function sendObjects(/** @type {any} */ { folder, ids, orgId, store }, /** @type {string[]} */ sent) {
  for await (const { id, mime } of rowsOf(folder, tableFile('files'))) {
    if (!folder.hasObject(id)) continue
    const key = `${orgId}/${ids.get(id)}`
    await store.write(key, await folder.object(id), typeof mime === 'string' ? mime : 'application/octet-stream')
    sent.push(key)
  }
}

/**
 * Le service : tout est vérifié avant la première écriture. `store` : le bucket, `null` pour un hôte sans stockage.
 * @param {{ sql: Sql, store: Store | null }} deps
 * @param {ImportRequest} request
 */
export async function importOrg({ sql, store }, request) {
  const started = Date.now()
  await checkFree(sql, request)
  const staff = request.apply ? await staffOf(sql, request.by ?? '') : null
  const folder = await openFolder(request.dir)
  const { ids, held, members, addresses } = await readIdentifiers(folder)
  const attached = [...held.files].filter((id) => folder.hasObject(id)).length
  if (!store && attached > 0) throw new OrgImportRefusal(`--without-storage, mais le dossier porte ${attached} fichier(s) joint(s) : posez ${STORAGE_VARIABLES.join(', ')}`)
  const people = await matchPeople(sql, addresses)
  const admins = namedAdmins(request.admins ?? [], people)
  const [{ at }] = await sql`select to_json(clock_timestamp()) #>> '{}' as at`
  const connectors = new Set((await sql`select name from platform.connectors where name !~ '^custom_[0-9a-f]{8}$'`).map((row) => row.name))
  const org = { id: /** @type {string} */ (ids.get([...held.orgs][0])), slug: request.slug, prefix: request.prefix, name: request.name }
  const matched = [...people].map(([from, { email }]) => ({ email, .../** @type {{ admin: boolean, leads: number }} */ (members.get(from)), entersAdmin: admins.has(email) }))
  const report = { org, applied: request.apply, attached, missing: held.files.size - attached, matched, members: people.size, absent: members.size - people.size, ids }
  const loader = rowLoader({ folder, ids, held, people, connectors, admins, now: at, org })
  // Tout ce qui arrêterait l'import l'arrête ici, avant qu'un fichier ne parte.
  const preview = await previewRows({ folder, loader, people, connectors })
  if (!request.apply) return { ...report, preview, counts: null, moved: 0 }

  /** @type {string[]} */
  const sent = []
  try {
    if (store) await sendObjects({ folder, ids, orgId: org.id, store }, sent)
    const written = await sql.begin((tx) => writeRows(/** @type {any} */ (tx), { folder, loader, ids, people, org, staff, started }))
    return { ...report, preview, ...written }
  } catch (error) {
    const kept = []
    for (const key of sent) await store?.remove(key).catch(() => kept.push(key))
    if (kept.length > 0) throw new Error(`${error?.message ?? error} ; ${kept.length} objet(s) restent au stockage sous ${org.id}/`)
    throw error
  }
}

/** @param {Awaited<ReturnType<typeof importOrg>>} report @returns {string[]} */
export function importLines(report) {
  const { org, counts } = report
  const people = `  membres : ${report.members} rapproché(s) par leur adresse, ${report.absent} absent(s) de cette instance (à inviter)`
  const files = `  fichiers joints : ${report.attached}${report.missing > 0 ? `, ${report.missing} absent(s) du dossier` : ''}`
  const admins = report.matched.filter((one) => one.entersAdmin).length
  const ruled = admins > 0 ? `  administrateurs : ${admins}` : '  aucun administrateur : les nommer avec --admin <email>'
  if (!counts) {
    const each = report.matched.map((one) => {
      const leads = one.leads > 0 ? `, responsable de ${one.leads} équipe(s)` : ''
      return `    ${one.email} : ${one.admin ? 'administrateur' : 'membre'}${leads} dans le dossier ; entrerait ${one.entersAdmin ? 'administrateur' : 'simple membre'}`
    })
    return [`org import : dossier vérifié ; rien n'est écrit sans --yes. Serait créée : ${org.slug}.`, people, ...each, ruled, ...previewLines(report.preview), files]
  }
  return [
    `org import : organisation ${org.slug} créée (${org.id}).`,
    ...Object.entries(counts).map(([name, count]) => `  ${name} : ${count.written} ligne(s)${count.skipped > 0 ? `, ${count.skipped} laissée(s)` : ''}`),
    people,
    ruled,
    ...connectorLines(report.preview.privateConnectors),
    files,
    ...(report.moved > 0 ? [`  ${report.moved} page(s) dont le dossier était privé, rangée(s) à la racine`] : []),
    `  jamais importées : ${EXPORTED.filter((table) => table.load.left).map((table) => table.name).join(', ')}`,
    'À refaire par un administrateur : les invitations, les clés des comptes, l’ouverture des connecteurs, les liens publics.',
  ]
}

/**
 * La commande. Mêmes options de test qu'`orgDeleteCommand`. Rend 0 vérifié ou importé, 1 refusé ou en échec.
 * @param {{ dbUrl: string, request: ImportRequest, withoutStorage: boolean, env: Record<string, string | undefined>,
 *   print: (line: string) => void, printError: (line: string) => void, connect?: typeof postgres, store?: Store | null }} options
 */
export async function orgImportCommand({ dbUrl, request, withoutStorage, env, print, printError, connect = postgres, store }) {
  const secrets = [urlPassword(dbUrl), env.PLATFORM_STORAGE_SECRET_ACCESS_KEY, env.PLATFORM_STORAGE_ACCESS_KEY_ID]
  let sql
  try {
    const bucket = store === undefined ? commandStore(env, withoutStorage) : store
    sql = connect(dbUrl, { max: 1, ...sslOption(dbUrl), connection: { application_name: 'oto-platform org import' } })
    for (const line of importLines(await importOrg({ sql, store: bucket }, request))) print(line)
    return 0
  } catch (error) {
    printError(mask(`org import : ${error?.message ?? error}`, secrets))
    return 1
  } finally {
    await sql?.end({ timeout: 5 })
  }
}
