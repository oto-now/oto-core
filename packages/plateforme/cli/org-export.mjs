/**
 * org export — rend à une organisation ses données et ses réglages, dans une archive lisible sans oto
 * (`administration-et-cellule.md` § Export et import d'une organisation). Outillage de l'hôte, sur une connexion
 * d'administration : aucune porte de l'application, aucun bouton, aucune fonction d'assistant ne le fait.
 *
 * L'ordre tient la promesse : la clé publique vérifiée, puis une ligne au journal d'administration, écrite et validée
 * par une connexion à part ; ensuite seulement la lecture s'ouvre, une transaction `repeatable read read only`, un seul
 * instantané. Le dossier clair s'écrit sous `<out>.partiel`, devient une archive chiffrée, relue, et disparaît ; un
 * échec ou une interruption l'efface. Une exécution fait une archive, pour un destinataire : celle de l'organisation, où
 * le Privé des personnes n'est jamais, ou, par `--private-space`, celle d'une seule personne, vers sa propre clé. `--by` nomme quelqu'un et ne le prouve pas : une trace, pas un contrôle d'accès.
 */
import { existsSync, rmSync } from 'node:fs'
import { mkdir, rename } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import postgres from 'postgres'
import { mask, urlPassword } from './masking.mjs'
import { HOSTED_UNKNOWN, holdsHosted, sendsOf } from './hosted-sends.mjs'
import { openSealer } from './org-archive.mjs'
import { commandStore, SLUG, staffOf } from './org-delete.mjs'
import { readBy } from './org-own.mjs'
import { privateOwner, refuseReusedKey } from './org-recipient.mjs'
import { checkSchema } from './org-schema.mjs'
import { countLines, organisationTables, OrgExportRefusal, PRIVATE_TABLES, splitScopes } from './org-scope.mjs'
import { writeFolder } from './org-write.mjs'
import { sslOption } from './ssl-option.mjs'
import { STORAGE_VARIABLES } from './storage.mjs'

const SNAPSHOT = 'isolation level repeatable read read only'
const CONTACT = /^[^\s@<>()[\]`]+@[^\s@<>()[\]`]+\.[a-z]{2,}$/i
const SIGNALS = /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'])

/**
 * @typedef {import('postgres').Sql} Sql
 * @typedef {{ slug: string, out?: string, by?: string, publicKey?: string, reason?: string, request?: string,
 *   contact?: string, privateSpace?: string, dryRun: boolean }} ExportRequest
 * @typedef {{ id: string, slug: string, name: string, flags: any }} Org
 * @typedef {import('./hosted-sends.mjs').HostedSends} HostedSends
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
 * @param {{ org: Org, staff: string, request: ExportRequest, phase: 'debut' | 'fin', person: string | null, keys: string[],
 *   counts?: Record<string, number>, started: number }} line
 */
async function writeJournal(sql, { org, staff, request, phase, person, keys, counts = {}, started }) {
  const args = {
    phase,
    essai: request.dryRun,
    personne: person,
    cles: keys,
    motif: request.reason ?? null,
    demande: request.request ?? null,
    ...counts,
  }
  await sql`insert into platform.admin_journal ${sql({ user_id: staff, method: 'cli', tool: 'org', op: 'export', org_id: org.id, target: `org:${org.slug}`, args: sql.json(args), duration_ms: Date.now() - started })}`
}

/** Ce que la demande doit porter, dit avant toute connexion. */
function checkRequest(/** @type {ExportRequest} */ request) {
  if (!SLUG.test(request.slug)) throw new OrgExportRefusal(`--org attend le slug d'une organisation (« ${request.slug.slice(0, 40)} »)`)
  if (request.privateSpace !== undefined && !(request.privateSpace.trim() && request.reason?.trim() && request.request?.trim() && request.by?.trim())) {
    throw new OrgExportRefusal('--private-space attend l’adresse d’une personne, --reason <motif>, --request <référence de la demande> et --by <email>')
  }
  if (request.dryRun) return
  if (!request.out || !request.by?.trim() || !request.publicKey || !request.contact) {
    throw new OrgExportRefusal('attend --out <dossier>, --by <email>, --public-key <fichier> et --contact <adresse>, ou --dry-run')
  }
  if (!CONTACT.test(request.contact)) throw new OrgExportRefusal('--contact attend une adresse email, celle où le destinataire écrira')
  const out = resolve(request.out)
  for (const path of [out, `${out}.partiel`]) {
    if (existsSync(path)) throw new OrgExportRefusal(`${path} existe déjà : ${path === out ? 'rien ne s’écrase' : 'un export interrompu y a laissé des données en clair, effacez-le'}`)
  }
}

/** Efface le clair quand la commande s'arrête, d'un échec ou d'un signal : le dossier qu'elle a créé, jamais un autre. */
function guardClear(/** @type {string} */ dir) {
  let created = false
  const erase = () => {
    if (created) rmSync(dir, { recursive: true, force: true })
  }
  const stop = () => {
    erase()
    process.exit(130)
  }
  for (const signal of SIGNALS) process.once(signal, stop)
  const create = async () => {
    await mkdir(dir, { mode: 0o700 })
    created = true
  }
  return { create, erase, release: () => SIGNALS.forEach((signal) => process.off(signal, stop)) }
}

/** Ce que porte l'archive d'un destinataire : l'organisation, ou une personne dont l'espace privé existe encore dans l'instantané. */
async function contentFor(/** @type {Sql} */ sql, /** @type {Org} */ org, /** @type {string | null} */ person) {
  const { shared, spaces, left } = await splitScopes(sql, org.id)
  if (person === null) return { name: 'organisation', kind: /** @type {const} */ ('organisation'), scope: shared, tables: organisationTables(org), left }
  const space = spaces.get(person)
  if (!space) throw new OrgExportRefusal('--private-space : cet espace privé n’existe plus')
  const [{ member }] = await sql`select exists (select 1 from platform.members where org_id = ${org.id} and user_id = ${person}) as member`
  const scope = { ...space, member, read: await readBy(sql, space) }
  return { name: `prive-${person}`, kind: /** @type {const} */ ('espace-prive'), scope, tables: PRIVATE_TABLES, left }
}

/**
 * L'essai à blanc : des nombres, rien sur le disque, aucun fichier joint lu.
 * @param {Sql} sql
 * @param {Org} org
 * @param {string | null} person
 * @param {HostedSends | null} hosted
 */
async function dryRun(sql, org, person, hosted) {
  const { scope, tables, left } = await contentFor(sql, org, person)
  const rows = await countLines(sql, tables, scope)
  const sends = person ? await sendsOf(sql, hosted, { org: org.id, person }) : null
  const [{ bytes }] = await sql`select coalesce(sum(size), 0)::float8 as bytes from platform.files where status = 'ready' and node_id = any(${scope.nodes}::uuid[])`
  const lines = [
    `org export : ${org.slug}, ${person ? 'un espace privé, ' : ''}essai à blanc, rien n'est écrit sur le disque :`,
    ...Object.entries(rows).map(([name, count]) => `  ${name} : ${count} ligne(s)`),
    `  fichiers joints : ${rows.files}, ${bytes} octet(s)`,
    ...(sends ? [`  envois : ${sends.lines.length} ligne(s)`] : []),
    ...(sends && sends.unreadable > 0 ? [unreadableLine(sends.unreadable)] : []),
    ...(person ? [] : [leftLine(left)]),
  ]
  return { lines, unreadable: sends?.unreadable ?? 0 }
}

const leftLine = (/** @type {{ nodes: number, accounts: number }} */ left) => `  laissés : ${left.nodes} espace(s) privé(s), ${left.accounts} compte(s) personnel(s)`
/** Presque toujours une clé de coffre qui n'est pas celle de l'instance : l'opérateur la corrige et recommence, avant de remettre quoi que ce soit. */
const unreadableLine = (/** @type {number} */ unreadable) =>
  `  destinataires illisibles : ${unreadable} envoi(s) ; vérifiez que PLATFORM_VAULT_KEY est la clé de l'instance, puis recommencez`
const sum = (/** @type {Record<string, number>} */ counts) => Object.values(counts).reduce((total, count) => total + count, 0)

/**
 * L'export : le dossier clair écrit, chiffré, puis effacé.
 * @param {{ sql: Sql, objects: import('./org-write.mjs').Objects | null, hosted: HostedSends | null, sealer: Awaited<ReturnType<typeof openSealer>> }} deps
 * @param {{ org: Org, dir: string, person: string | null, contact: string }} what
 */
async function exportFolder({ sql, objects, hosted, sealer }, { org, dir, person, contact }) {
  const { name, kind, scope, tables, left } = await contentFor(sql, org, person)
  const [{ at, feedback }] = await sql`select to_json(now()) #>> '{}' as at, (select count(*)::int from platform.feedback where org_id = ${org.id}) as feedback`
  const about = {
    kind,
    person,
    member: scope.member === true,
    contact,
    org: { id: org.id, slug: org.slug, name: org.name },
    snapshot: at,
    left: { ...left, feedback: tables.some((table) => table.name === 'feedback') ? 0 : feedback },
    hosted: hosted ? await hosted.connectors(sql, org.id) : [],
    sends: person ? await sendsOf(sql, hosted, { org: org.id, person }) : null,
  }
  const clear = join(dir, 'clair')
  const { rows, missing, secretShapes } = await writeFolder({ sql, objects }, { dir: clear, tables, scope }, about)
  const archive = `${name}.tar.gpg`
  return { archive, sha256: await sealer.seal(clear, join(dir, archive)), rows: sum(rows), files: rows.files - missing.length, missing: missing.length, unreadable: about.sends?.unreadable ?? 0, secretShapes, left, unknown: person === null && hosted === null && (await holdsHosted(sql, { org: org.id, person })) }
}

/** @param {Awaited<ReturnType<typeof exportFolder>>} report @param {{ out: string, fingerprint: string, person: string | null }} to */
function reportLines({ archive, sha256, rows, files, secretShapes, left, unknown, unreadable }, { out, fingerprint, person }) {
  return [
    `org export : une archive dans ${out}, chiffrée vers la clé ${fingerprint} ; le clair est effacé.`,
    `  ${archive} : ${rows} ligne(s), ${files} fichier(s) joint(s), ${secretShapes} forme(s) de secret dans les contenus ; SHA-256 ${sha256}`,
    ...(person ? ['  un espace privé : à remettre à sa personne, à elle seule'] : [leftLine(left)]),
    ...(unknown ? [HOSTED_UNKNOWN] : []),
    unreadable > 0
      ? 'À faire : ne pas remettre cette archive, incomplète ; l’effacer, puis recommencer.'
      : 'À faire : remettre l’archive et effacer cette copie dès la remise confirmée, sept jours au plus.',
  ]
}

/**
 * Le service, une fois la demande vérifiée. `open` ouvre une connexion : celle du journal se ferme avant que celle de
 * la lecture s'ouvre. Rend les lignes à dire et les fichiers joints manquants.
 * @param {{ open: () => Sql, objects: import('./org-write.mjs').Objects | null, hosted: HostedSends | null }} deps
 * @param {ExportRequest} request
 */
export async function exportOrg({ open, objects, hosted }, request) {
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
    using((sql) =>
      sql.begin(SNAPSHOT, async (transaction) => {
        const tx = /** @type {any} */ (transaction)
        await checkSchema(tx)
        return run(tx, await findOrg(tx, request.slug))
      }),
    )
  /** La ligne du début, et la personne dont l'espace part : l'adresse et la clé jugées dans la même transaction, une commande à la fois. */
  const begin = (/** @type {string[]} */ keys) =>
    using((sql) =>
      sql.begin(async (transaction) => {
        const tx = /** @type {any} */ (transaction)
        await tx`select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('oto-platform org export', 0))`
        await checkSchema(tx)
        const org = await findOrg(tx, request.slug)
        const staff = await staffOf(tx, request.by ?? '')
        const person = request.privateSpace === undefined ? null : await privateOwner(tx, org.id, request.privateSpace)
        if (keys.length > 0) await refuseReusedKey(tx, keys, { org: org.id, person })
        await writeJournal(tx, { org, staff, request, phase: 'debut', person, keys, started })
        return person
      }),
    )

  if (request.dryRun) {
    const person = request.privateSpace === undefined ? null : await begin([])
    return { ...(await reading((sql, org) => dryRun(sql, org, person, hosted))), missing: 0 }
  }
  const out = resolve(/** @type {string} */ (request.out))
  const dir = `${out}.partiel`
  const sealer = await openSealer(/** @type {string} */ (request.publicKey))
  const guard = guardClear(dir)
  try {
    const person = await begin(sealer.keys)
    await guard.create()
    const report = await reading(async (sql, org) => {
      if (!objects) await refuseFiles(sql, org)
      return exportFolder({ sql, objects, hosted, sealer }, { org, dir, person, contact: /** @type {string} */ (request.contact) })
    })
    await using(async (sql) => {
      const org = await findOrg(sql, request.slug)
      const counts = { lignes: report.rows, fichiers_absents: report.missing, ...(report.unreadable > 0 ? { destinataires_illisibles: report.unreadable } : {}) }
      await writeJournal(sql, { org, staff: await staffOf(sql, request.by ?? ''), request, phase: 'fin', person, keys: sealer.keys, counts, started })
    })
    await rename(dir, out)
    return { lines: reportLines(report, { out, fingerprint: sealer.fingerprint, person }), missing: report.missing, unreadable: report.unreadable }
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
 * La commande. `connect` : le client postgres.js ; `store` : le bucket, à la place de celui des variables (tests) ; `hosted` : ce qui lit les
 * comptes hébergés, que l'hôte passe par `exportOrganization` (`operator.mjs`) ; la commande seule ne l'a pas.
 * Rend le code de sortie : 0 exporté ou compté ; 1 refusé, en échec, compté ou exporté avec un destinataire illisible, ou
 * exporté sans un fichier joint que le stockage n'a plus.
 * @param {{ dbUrl: string, request: ExportRequest, withoutStorage: boolean, env: Record<string, string | undefined>,
 *   print: (line: string) => void, printError: (line: string) => void, connect?: typeof postgres,
 *   store?: import('./org-write.mjs').Objects | null, hosted?: HostedSends | null }} options
 */
export async function orgExportCommand({ dbUrl, request, withoutStorage, env, print, printError, connect = postgres, store, hosted = null }) {
  const secrets = [urlPassword(dbUrl), env.PLATFORM_STORAGE_SECRET_ACCESS_KEY, env.PLATFORM_STORAGE_ACCESS_KEY_ID]
  try {
    checkRequest(request)
    const objects = store !== undefined ? store : request.dryRun ? null : commandStore(env, withoutStorage)
    const open = () => connect(dbUrl, { max: 1, ...sslOption(dbUrl), connection: { application_name: 'oto-platform org export', TimeZone: 'UTC' } })
    const { lines, missing, unreadable } = await exportOrg({ open, objects, hosted }, request)
    for (const line of lines) print(line)
    if (missing === 0 && unreadable === 0) return 0
    if (missing > 0) printError(`org export : incomplet, ${missing} fichier(s) joint(s) absent(s) du stockage, nommés dans la notice et au manifeste.`)
    if (unreadable > 0) printError(`org export : incomplet, ${unreadable} envoi(s) sans leur destinataire, illisible avec cette clé du coffre : ${request.dryRun ? '' : 'effacez cette archive, '}vérifiez que PLATFORM_VAULT_KEY est celle de l'instance, puis recommencez.`)
    return 1
  } catch (error) {
    printError(mask(`org export : ${error?.message ?? error}`, secrets))
    return 1
  }
}
