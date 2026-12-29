/**
 * La lecture d'un dossier d'`org export` par `org import` : un fichier venu du dehors, dont rien n'est cru. Seuls les
 * noms que le format connaît se lisent (une table de la carte, un identifiant), jamais un chemin écrit dans le dossier ;
 * un lien symbolique est refusé, à l'ouverture même ; chaque fichier lu a la taille et l'empreinte du manifeste, et rien
 * n'est chargé avant que toutes les tailles soient jugées (`LIMITS`).
 */
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { CHAMPS, FORMAT, FORMAT_VERSION, MANIFEST, NOTICE, objectFile, PEOPLE, tableFile } from './org-folder.mjs'
import { EXPORTED } from './org-map.mjs'

export const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
/** Taille du manifeste au plus. */
const MANIFEST_MAX = 100_000_000
/**
 * Octets au plus : d'une table, des pages (leur table se tient en mémoire, pour les ranger parents d'abord), d'une ligne (une version de page y tient entière), d'un fichier joint (`FILE_MAX_BYTES`
 * de `schemas/files.ts`), du dossier.
 */
const LIMITS = { table: 2_000_000_000, nodes: 268_435_456, line: 67_108_864, object: 52_428_800, folder: 20_000_000_000 }
const NEWLINE = 10
/** Lignes, et caractères, d'une page au plus. */
const PAGE = { lines: 1000, chars: 8_000_000 }

/** Un refus dit à l'opérateur : rien n'est écrit. */
export class OrgImportRefusal extends Error {}

/** Ouvre un fichier ordinaire du dossier, sans suivre de lien. */
async function openPlain(/** @type {string} */ dir, /** @type {string} */ name) {
  const refused = () => new OrgImportRefusal(`${name} : absent, illisible, ou autre chose qu'un fichier ordinaire`)
  const file = await open(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => {
    throw refused()
  })
  if ((await file.stat()).isFile()) return file
  await file.close()
  throw refused()
}

/** Le nom est de ceux que le format connaît. */
function known(/** @type {string} */ name) {
  if (name === NOTICE || name === CHAMPS || name === PEOPLE || EXPORTED.some((table) => name === tableFile(table.name))) return true
  const id = name.slice('fichiers/'.length)
  return name === objectFile(id) && UUID.test(id)
}

/** Les tailles que le manifeste annonce sont admises, et ce sont celles des fichiers : jugé sans rien lire d'eux. */
async function checkSizes(/** @type {string} */ dir, /** @type {Record<string, any>} */ seals) {
  let total = 0
  for (const [name, seal] of Object.entries(seals)) {
    const octets = seal?.octets
    if (!Number.isSafeInteger(octets) || octets < 0) throw new OrgImportRefusal(`${MANIFEST} : la taille de ${name} n'en est pas une`)
    const most = name.startsWith('fichiers/') ? LIMITS.object : name === tableFile('nodes') ? LIMITS.nodes : LIMITS.table
    if (octets > most) throw new OrgImportRefusal(`${name} est trop gros : ${most} octets au plus`)
    total += octets
  }
  if (total > LIMITS.folder) throw new OrgImportRefusal(`le dossier est trop gros : ${LIMITS.folder} octets au plus`)
  for (const [name, seal] of Object.entries(seals)) {
    const file = await openPlain(dir, name)
    const { size } = await file.stat()
    await file.close()
    if (size !== seal.octets) throw altered(name)
  }
}

const altered = (/** @type {string} */ name) => new OrgImportRefusal(`${name} n'est pas celui du manifeste : dossier abîmé ou modifié`)

/** L'empreinte d'un fichier est celle du manifeste, et aucune ligne d'une table n'est démesurée. */
async function checkSeal(/** @type {string} */ dir, /** @type {string} */ name, /** @type {any} */ seal) {
  const file = await openPlain(dir, name)
  const hash = createHash('sha256')
  const lined = !name.startsWith('fichiers/')
  let octets = 0
  /** Où commence la ligne en cours. */
  let start = 0
  for await (const chunk of file.createReadStream()) {
    hash.update(chunk)
    for (let at = chunk.indexOf(NEWLINE); lined && at !== -1; at = chunk.indexOf(NEWLINE, at + 1)) {
      if (octets + at - start > LIMITS.line) break
      start = octets + at + 1
    }
    octets += chunk.length
    if (lined && octets - start > LIMITS.line) throw new OrgImportRefusal(`${name} : une ligne est trop longue, ${LIMITS.line} octets au plus`)
    if (octets > seal.octets) break
  }
  if (octets !== seal.octets || hash.digest('hex') !== seal.sha256) throw altered(name)
}

/** Les lignes d'un fichier. Seul le saut de ligne en sépare deux : un texte peut porter les autres séparateurs d'Unicode. */
async function* linesOf(/** @type {import('node:fs/promises').FileHandle} */ file) {
  /** Les morceaux de la ligne en cours. @type {string[]} */
  let parts = []
  for await (const chunk of file.createReadStream({ encoding: 'utf8' })) {
    const lines = chunk.split('\n')
    parts.push(lines[0])
    if (lines.length === 1) continue
    yield parts.join('')
    yield* lines.slice(1, -1)
    parts = [lines[lines.length - 1]]
  }
  yield parts.join('')
}

/**
 * Ouvre un dossier : son manifeste lu, chaque fichier qu'il nomme vérifié. Un fichier hors du manifeste n'est jamais lu.
 * @param {string} dir
 */
export async function openFolder(dir) {
  for (const part of ['', 'donnees', 'fichiers']) {
    const found = await lstat(join(dir, part)).catch(() => null)
    // `fichiers/` manque quand l'organisation n'a aucun fichier joint.
    if (found ? !found.isDirectory() : part !== 'fichiers') throw new OrgImportRefusal(`--in : ${part || 'le dossier'} manque ou n'est pas un dossier`)
  }
  const handle = await openPlain(dir, MANIFEST)
  let manifest
  try {
    if ((await handle.stat()).size > MANIFEST_MAX) throw new OrgImportRefusal(`${MANIFEST} est trop gros`)
    manifest = JSON.parse(await handle.readFile('utf8'))
  } catch (error) {
    throw error instanceof OrgImportRefusal ? error : new OrgImportRefusal(`${MANIFEST} est illisible`)
  } finally {
    await handle.close()
  }
  if (manifest?.format !== FORMAT || manifest.version !== FORMAT_VERSION) throw new OrgImportRefusal(`${MANIFEST} : format inconnu (${FORMAT}, version ${FORMAT_VERSION}, attendu)`)
  if (manifest.contenu !== 'organisation') throw new OrgImportRefusal("ce dossier est celui d'un espace privé : seul l'export d'une organisation s'importe")
  manifest.fichiers ??= {}
  const names = Object.keys(manifest.fichiers)
  if (!names.every(known)) throw new OrgImportRefusal(`${MANIFEST} nomme un fichier que le format ne connaît pas`)
  await checkSizes(dir, manifest.fichiers)
  for (const name of names) await checkSeal(dir, name, manifest.fichiers[name])
  const has = (/** @type {string} */ name) => Object.hasOwn(manifest.fichiers, name)
  return {
    /** Les lignes d'un fichier `.jsonl`, par pages ; aucune s'il n'est pas au manifeste. */
    async *pages(/** @type {string} */ name) {
      if (!has(name)) return
      const file = await openPlain(dir, name)
      let page = []
      let chars = 0
      for await (const line of linesOf(file)) {
        if (line === '') continue
        page.push(line)
        chars += line.length
        if (page.length < PAGE.lines && chars < PAGE.chars) continue
        yield page
        page = []
        chars = 0
      }
      if (page.length > 0) yield page
    },
    hasObject: (/** @type {string} */ id) => has(objectFile(id)),
    async object(/** @type {string} */ id) {
      const file = await openPlain(dir, objectFile(id))
      try {
        return new Uint8Array(await file.readFile())
      } finally {
        await file.close()
      }
    },
  }
}
