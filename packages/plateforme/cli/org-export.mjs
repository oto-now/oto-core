/**
 * org export — rend à une organisation ses données et ses réglages, dans une archive lisible sans oto
 * (`administration-et-cellule.md` § Export et import d'une organisation). Outillage de l'hôte, sur une connexion
 * d'administration : aucune porte de l'application, aucun bouton, aucune fonction d'assistant ne le fait.
 *
 * L'ordre tient la promesse : la clé publique vérifiée, puis une ligne au journal d'administration, écrite et validée
 * par une connexion à part ; ensuite seulement la lecture s'ouvre, une transaction `repeatable read read only`, un seul
 * instantané. Le dossier clair s'écrit sous `<out>.partiel`, devient une archive chiffrée, relue, et disparaît ; un
 * échec ou une interruption l'efface. Le Privé des personnes n'y est jamais ; `--private-spaces` en fait, à côté, une
 * archive par personne. `--by` nomme quelqu'un et ne le prouve pas : une trace, pas un contrôle d'accès.
 */
import { existsSync, rmSync } from 'node:fs'
import { mkdir, rename } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import postgres from 'postgres'
import { mask, urlPassword } from './masking.mjs'
import { openSealer } from './org-archive.mjs'
import { commandStore, SLUG, staffOf } from './org-delete.mjs'
import { countLines, organisationTables, OrgExportRefusal, PRIVATE_TABLES, splitScopes } from './org-scope.mjs'
import { writeFolder } from './org-write.mjs'
import { sslOption } from './ssl-option.mjs'
import { STORAGE_VARIABLES } from './storage.mjs'

const SNAPSHOT = 'isolation level repeatable read read only'
const SIGNALS = /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])

/**
 * @typedef {import('postgres').Sql} Sql
 * @typedef {{ slug: string, out?: string, by?: string, publicKey?: string, reason?: string, request?: string,
 *   privateSpaces: boolean, dryRun: boolean }} ExportRequest
 * @typedef {{ id: string, slug: string, name: string, flags: any }} Org
 */

/** @param {Sql} sql @param {string} slug @returns {Promise<Org>} */
async function findOrg(sql, slug) {
  const [org] = await sql`select id, slug, name, flags from platform.orgs where slug = ${slug}`
  if (!org) throw new OrgExportRefusal(`organisation inconnue : ${slug}`)
  return /** @type {Org} */ (org)
}

/**
 * Une ligne au journal d'administration : l'auteur, le motif, la référence et des nombres, jamais un contenu.
 * @param {Sql} sql
 * @param {{ org: Org, staff: string, request: ExportRequest, phase: 'debut' | 'fin', counts?: Record<string, number>, started: number }} line
 */
async function writeJournal(sql, { org, staff, request, phase, counts = {}, started }) {
  const args = {
    phase,
    essai: request.dryRun,
    espaces_prives: request.privateSpaces,
    motif: request.reason ?? null,
    demande: request.request ?? null,
    ...counts,
  }
  await sql`insert into platform.admin_journal ${sql({ user_id: staff, method: 'cli', tool: 'org', op: 'export', org_id: org.id, target: `org:${org.slug}`, args: sql.json(args), duration_ms: Date.now() - started })}`
}

/** Ce que la demande doit porter, dit avant toute connexion. */
function checkRequest(/** @type {ExportRequest} */ request) {
  if (!SLUG.test(request.slug)) throw new OrgExportRefusal(`--org attend le slug d'une organisation (« ${request.slug.slice(0, 40)} »)`)
  if (request.privateSpaces && !(request.reason?.trim() && request.request?.trim() && request.by?.trim())) {
    throw new OrgExportRefusal('--private-spaces attend --reason <motif>, --request <référence de la demande> et --by <email>')
  }
  if (request.dryRun) return
  if (!request.out || !request.by?.trim() || !request.publicKey) throw new OrgExportRefusal('attend --out <dossier>, --by <email> et --public-key <fichier>, ou --dry-run')
  for (const path of [request.out, `${request.out}.partiel`]) {
    if (existsSync(path)) throw new OrgExportRefusal(`${path} existe déjà : ${path === request.out ? 'rien ne s’écrase' : 'un export interrompu y a laissé des données en clair, effacez-le'}`)
  }
}

/** Efface le clair quand la commande s'arrête, d'un échec ou d'un signal. */
function guardClear(/** @type {string} */ dir) {
  const erase = () => rmSync(dir, { recursive: true, force: true })
  const stop = () => {
    erase()
    process.exit(130)
  }
  for (const signal of SIGNALS) process.once(signal, stop)
  return { erase, release: () => SIGNALS.forEach((signal) => process.off(signal, stop)) }
}

/**
 * L'essai à blanc : des nombres, rien sur le disque, aucun fichier joint lu.
 * @param {Sql} sql
 * @param {Org} org
 * @param {boolean} privateSpaces
 */
async function dryRun(sql, org, privateSpaces) {
  const { shared, spaces, left } = await splitScopes(sql, org.id)
  const rows = await countLines(sql, organisationTables(org), shared)
  const [{ bytes }] = await sql`select coalesce(sum(size), 0)::float8 as bytes from platform.files where status = 'ready' and node_id = any(${shared.nodes}::uuid[])`
  const lines = [
    `org export : ${org.slug}, essai à blanc, rien n'est écrit sur le disque :`,
    ...Object.entries(rows).map(([name, count]) => `  ${name} : ${count} ligne(s)`),
    `  fichiers joints : ${rows.files}, ${bytes} octet(s)`,
    `  laissés : ${left.nodes} espace(s) privé(s), ${left.accounts} compte(s) personnel(s)`,
  ]
  if (!privateSpaces) return lines
  let total = 0
  for (const scope of spaces.values()) total += sum(await countLines(sql, PRIVATE_TABLES, scope))
  return [...lines, `  avec --private-spaces : ${spaces.size} archive(s) de plus, une par personne, ${total} ligne(s)`]
}

const sum = (/** @type {Record<string, number>} */ counts) => Object.values(counts).reduce((total, count) => total + count, 0)

/**
 * L'export : les dossiers clairs, l'un après l'autre, chacun chiffré et effacé avant le suivant.
 * @param {{ sql: Sql, objects: import('./org-write.mjs').Objects | null, sealer: Awaited<ReturnType<typeof openSealer>> }} deps
 * @param {{ org: Org, dir: string, privateSpaces: boolean }} what
 */
async function exportFolders({ sql, objects, sealer }, { org, dir, privateSpaces }) {
  const { shared, spaces, left } = await splitScopes(sql, org.id)
  const tables = organisationTables(org)
  const [{ at, feedback }] = await sql`select to_json(now()) #>> '{}' as at, (select count(*)::int from platform.feedback where org_id = ${org.id}) as feedback`
  const about = { org: { id: org.id, slug: org.slug, name: org.name }, snapshot: at, left: { ...left, feedback: tables.some((table) => table.name === 'feedback') ? 0 : feedback } }
  const jobs = [
    { name: 'organisation', kind: /** @type {const} */ ('organisation'), person: null, scope: shared, tables },
    ...(privateSpaces ? [...spaces].map(([person, scope]) => ({ name: `prive-${person}`, kind: /** @type {const} */ ('espace-prive'), person, scope, tables: PRIVATE_TABLES })) : []),
  ]
  const archives = []
  for (const job of jobs) {
    const clear = join(dir, 'clair')
    const contents = await writeFolder({ sql, objects }, { dir: clear, tables: job.tables, scope: job.scope }, { ...about, kind: job.kind, person: job.person })
    const sha256 = await sealer.seal(clear, join(dir, `${job.name}.tar.gpg`))
    archives.push({ name: `${job.name}.tar.gpg`, sha256, rows: contents.rows, missing: contents.missing, secretShapes: contents.secretShapes })
  }
  return { archives, left }
}

/** @param {Awaited<ReturnType<typeof exportFolders>>} report @param {string} out @param {string} fingerprint */
function reportLines({ archives, left }, out, fingerprint) {
  return [
    `org export : ${archives.length} archive(s) dans ${out}, chiffrée(s) vers la clé ${fingerprint} ; le clair est effacé.`,
    ...archives.map(({ name, sha256, rows, missing, secretShapes }) => `  ${name} : ${sum(rows)} ligne(s), ${rows.files - missing.length} fichier(s) joint(s), ${secretShapes} forme(s) de secret dans les contenus ; SHA-256 ${sha256}`),
    `  laissés : ${left.nodes} espace(s) privé(s), ${left.accounts} compte(s) personnel(s)`,
    'À faire : remettre l’archive et effacer cette copie dès la remise confirmée, sept jours au plus.',
  ]
}

/**
 * Le service, une fois la demande vérifiée. `open` ouvre une connexion : celle du journal se ferme avant que celle de
 * la lecture s'ouvre. Rend les lignes à dire et les fichiers joints manquants.
 * @param {{ open: () => Sql, objects: import('./org-write.mjs').Objects | null }} deps
 * @param {ExportRequest} request
 */
export async function exportOrg({ open, objects }, request) {
  const started = Date.now()
  const using = async (/** @type {(sql: Sql) => Promise<any>} */ run) => {
    const sql = open()
    try {
      return await run(sql)
    } finally {
      await sql.end({ timeout: 5 })
    }
  }
  const reading = (/** @type {(sql: Sql, org: Org) => Promise<any>} */ run) =>
    using((sql) => sql.begin(SNAPSHOT, async (tx) => run(/** @type {any} */ (tx), await findOrg(/** @type {any} */ (tx), request.slug))))
  const journalled = !request.dryRun || request.privateSpaces
  const line = (/** @type {'debut' | 'fin'} */ phase, /** @type {Record<string, number> | undefined} */ counts) =>
    using(async (sql) => {
      const org = await findOrg(sql, request.slug)
      await writeJournal(sql, { org, staff: await staffOf(sql, request.by ?? ''), request, phase, counts, started })
    })

  if (request.dryRun) {
    if (journalled) await line('debut')
    return { lines: await reading((sql, org) => dryRun(sql, org, request.privateSpaces)), missing: 0 }
  }
  const out = resolve(/** @type {string} */ (request.out))
  const dir = `${out}.partiel`
  const sealer = await openSealer(/** @type {string} */ (request.publicKey))
  const guard = guardClear(dir)
  try {
    await line('debut')
    await mkdir(dir, { mode: 0o700 })
    const report = await reading(async (sql, org) => {
      if (!objects) await refuseFiles(sql, org)
      return exportFolders({ sql, objects, sealer }, { org, dir, privateSpaces: request.privateSpaces })
    })
    const missing = report.archives.reduce((/** @type {number} */ total, /** @type {any} */ archive) => total + archive.missing.length, 0)
    await line('fin', { archives: report.archives.length, lignes: report.archives.reduce((/** @type {number} */ total, /** @type {any} */ archive) => total + sum(archive.rows), 0), fichiers_absents: missing })
    await rename(dir, out)
    return { lines: reportLines(report, out, sealer.fingerprint), missing }
  } catch (error) {
    guard.erase()
    throw error
  } finally {
    guard.release()
    await sealer.close()
  }
}

/** Sans stockage, une organisation qui a des fichiers joints ne s'exporte pas : ils manqueraient tous. */
async function refuseFiles(/** @type {Sql} */ sql, /** @type {Org} */ org) {
  const [{ files }] = await sql`select count(*)::int as files from platform.files where org_id = ${org.id} and status = 'ready' and node_id is not null`
  if (files > 0) throw new OrgExportRefusal(`--without-storage, mais ${org.slug} porte ${files} fichier(s) joint(s) : posez ${STORAGE_VARIABLES.join(', ')}`)
}

/**
 * La commande. `connect` : le client postgres.js ; `store` : le bucket, à la place de celui des variables (tests).
 * Rend le code de sortie : 0 exporté ou compté ; 1 refusé, en échec, ou exporté sans un fichier joint que le stockage
 * n'a plus.
 * @param {{ dbUrl: string, request: ExportRequest, withoutStorage: boolean, env: Record<string, string | undefined>,
 *   print: (line: string) => void, printError: (line: string) => void, connect?: typeof postgres,
 *   store?: import('./org-write.mjs').Objects | null }} options
 */
export async function orgExportCommand({ dbUrl, request, withoutStorage, env, print, printError, connect = postgres, store }) {
  const secrets = [urlPassword(dbUrl), env.PLATFORM_STORAGE_SECRET_ACCESS_KEY, env.PLATFORM_STORAGE_ACCESS_KEY_ID]
  try {
    checkRequest(request)
    const objects = store !== undefined ? store : request.dryRun ? null : commandStore(env, withoutStorage)
    const open = () => connect(dbUrl, { max: 1, ...sslOption(dbUrl), connection: { application_name: 'oto-platform org export', TimeZone: 'UTC' } })
    const { lines, missing } = await exportOrg({ open, objects }, request)
    for (const line of lines) print(line)
    if (missing === 0) return 0
    printError(`org export : incomplet, ${missing} fichier(s) joint(s) absent(s) du stockage, nommés au manifeste.`)
    return 1
  } catch (error) {
    printError(mask(`org export : ${error?.message ?? error}`, secrets))
    return 1
  }
}
