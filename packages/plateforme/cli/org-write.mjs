/**
 * L'écriture d'un dossier d'export (`org-export.mjs`) sur le disque, au fil de l'eau : une table à la fois, par
 * curseur, un fichier joint à la fois. Dossiers en 700, fichiers en 600, l'empreinte de chacun prise en l'écrivant.
 */
import { createHash } from 'node:crypto'
import { mkdir, open } from 'node:fs/promises'
import { dirname, join } from 'node:path'
// Importé, jamais lu sur le disque : un hôte emballe la CLI en un seul module, loin de ce fichier.
import packageJson from '../package.json' with { type: 'json' }
import { CHAMPS, MANIFEST, manifestOf, NOTICE, noticeOf, objectFile, PEOPLE, SENDS, tableFile } from './org-folder.mjs'
import { fieldsDocument } from './org-format.mjs'
import { tableLines } from './org-scope.mjs'
import { maskSecretArgs } from './secret-args.mjs'
import { countSecretShapes } from './secret-shapes.mjs'

/** Lignes lues à la fois. */
const PAGE = 1000

/**
 * @typedef {import('postgres').Sql} Sql
 * @typedef {import('./org-scope.mjs').Scope} Scope
 * @typedef {import('./org-map.mjs').ExportedTable} ExportedTable
 * @typedef {{ read(key: string): Promise<Uint8Array | null> }} Objects  `null` : l'objet n'est pas au stockage
 */

/**
 * Écrit un fichier neuf, morceau par morceau, et rend son empreinte. Un fichier déjà là est refusé (`wx`).
 * @param {string} path
 * @param {AsyncIterable<string | Uint8Array> | Iterable<string | Uint8Array>} chunks
 */
async function writeSealed(path, chunks) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const file = await open(path, 'wx', 0o600)
  const hash = createHash('sha256')
  let octets = 0
  try {
    for await (const chunk of chunks) {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      await file.writeFile(bytes)
      hash.update(bytes)
      octets += bytes.byteLength
    }
  } finally {
    await file.close()
  }
  return { sha256: hash.digest('hex'), octets }
}

/** Une ligne du journal, le masquage du serveur rejoué sur la demande qu'elle porte (l'archive d'une personne seule). */
function ownRequestMasked(/** @type {ExportedTable} */ table, /** @type {string} */ line) {
  if (table.name !== 'journal') return line
  const row = JSON.parse(line)
  return row.args ? JSON.stringify({ ...row, args: maskSecretArgs(row.args) }) : line
}

/** Les personnes que nomme une ligne : ses colonnes de personne, qui a reçu un partage, l'auteur d'une cellule, une mention. */
function* peopleOf(/** @type {ExportedTable} */ table, /** @type {any} */ row) {
  for (const column of table.people) if (row[column]) yield row[column]
  if (table.name === 'account_share_events' && row.subject_kind === 'user' && row.subject_id) yield row.subject_id
  for (const cell of Object.values(row.provenance ?? {})) if (typeof (/** @type {any} */ (cell)?.by) === 'string') yield /** @type {any} */ (cell).by
  if (Array.isArray(row.mentions)) for (const person of row.mentions) if (typeof person === 'string') yield person
}

/**
 * Une ligne par personne nommée : nom et adresse d'un membre, l'adresse d'une invitation acceptée pour qui est parti,
 * l'identifiant seul sinon.
 * @param {Sql} sql
 * @param {string} org
 * @param {Set<string>} ids
 */
async function peopleLines(sql, org, ids) {
  const uuids = [...ids].filter((id) => /^[0-9a-f-]{36}$/.test(id)).sort()
  const rows = await sql`
    select p.id, m.user_id is not null as member, m.name, coalesce(m.email, (
             select i.email from platform.invitations i where i.org_id = ${org} and i.accepted_by = p.id order by i.accepted_at desc limit 1)) as email
      from unnest(${uuids}::uuid[]) as p(id) left join platform.members m on m.org_id = ${org} and m.user_id = p.id order by p.id`
  return rows.map(({ id, member, name, email }) => `${JSON.stringify({ id, membre: member, nom: name, adresse: email })}\n`)
}

/**
 * Un dossier entier : ses tables, ses personnes, ses fichiers joints, sa notice et son manifeste, écrit en dernier.
 * @param {{ sql: Sql, objects: Objects | null }} from
 * @param {{ dir: string, tables: ExportedTable[], scope: Scope }} what
 * @param {Omit<import('./org-folder.mjs').Contents, 'rows' | 'people' | 'files' | 'missing' | 'secretShapes'>} about
 */
export async function writeFolder({ sql, objects }, { dir, tables, scope }, about) {
  const contents = { ...about, rows: {}, people: 0, files: {}, missing: [], secretShapes: 0 }
  const people = new Set()
  const attached = []
  const put = async (/** @type {string} */ name, /** @type {any} */ chunks) => {
    contents.files[name] = await writeSealed(join(dir, name), chunks)
  }
  async function* linesOf(/** @type {ExportedTable} */ table) {
    for await (const page of tableLines(sql, table, scope).cursor(PAGE)) {
      const lines = page.map(({ line }) => ownRequestMasked(table, line))
      for (const line of lines) {
        const row = JSON.parse(line)
        for (const person of peopleOf(table, row)) people.add(person)
        if (table.name === 'files') attached.push({ id: row.id, name: row.name })
        // Un retour à la ligne échappé finit par une lettre, qui cacherait le début d'une clé.
        contents.secretShapes += countSecretShapes(line.replace(/\\[bfnrt]/g, ' '))
      }
      contents.rows[table.name] += page.length
      yield lines.map((line) => `${line}\n`).join('')
    }
  }
  for (const table of tables) {
    contents.rows[table.name] = 0
    await put(tableFile(table.name), linesOf(table))
  }
  const named = await peopleLines(sql, scope.org, people)
  contents.people = named.length
  await put(PEOPLE, named)
  if (about.sends) await put(SENDS, about.sends.lines.map((line) => `${line}\n`))
  for (const { id, name } of attached) {
    const bytes = objects ? await objects.read(`${scope.org}/${id}`) : null
    if (bytes) await put(objectFile(id), [bytes])
    else contents.missing.push({ id, name })
  }
  await put(NOTICE, [noticeOf(contents)])
  await put(CHAMPS, [fieldsDocument({ tables: tables.map((table) => table.name), sends: Boolean(contents.sends), kind: contents.kind, version: packageJson.version, snapshot: contents.snapshot })])
  await writeSealed(join(dir, MANIFEST), [`${JSON.stringify(manifestOf(contents), null, 2)}\n`])
  return contents
}
