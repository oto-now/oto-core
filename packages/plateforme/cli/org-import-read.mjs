/**
 * La lecture d'un dossier d'`org export` par `org import` : un fichier venu du dehors, dont rien n'est cru. Seuls les
 * noms que le format connaît se lisent (une table de la carte, un identifiant), jamais un chemin écrit dans le dossier ;
 * un lien symbolique est refusé, à l'ouverture même ; chaque fichier lu a la taille et l'empreinte du manifeste.
 */
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { FORMAT, FORMAT_VERSION, MANIFEST, NOTICE, objectFile, PEOPLE, tableFile } from './org-folder.mjs'
import { EXPORTED } from './org-map.mjs'

export const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
/** Taille du manifeste au plus. */
const MANIFEST_MAX = 100_000_000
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
  if (name === NOTICE || name === PEOPLE || EXPORTED.some((table) => name === tableFile(table.name))) return true
  const id = name.slice('fichiers/'.length)
  return name === objectFile(id) && UUID.test(id)
}

/** L'empreinte d'un fichier est celle du manifeste. */
async function checkSeal(/** @type {string} */ dir, /** @type {string} */ name, /** @type {any} */ seal) {
  const file = await openPlain(dir, name)
  const hash = createHash('sha256')
  let octets = 0
  for await (const chunk of file.createReadStream()) {
    hash.update(chunk)
    octets += chunk.length
  }
  if (hash.digest('hex') !== seal?.sha256 || octets !== seal?.octets) throw new OrgImportRefusal(`${name} n'est pas celui du manifeste : dossier abîmé ou modifié`)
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
  const names = Object.keys(manifest.fichiers ?? {})
  if (!names.every(known)) throw new OrgImportRefusal(`${MANIFEST} nomme un fichier que le format ne connaît pas`)
  for (const name of names) await checkSeal(dir, name, manifest.fichiers[name])
  const has = (/** @type {string} */ name) => Object.hasOwn(manifest.fichiers, name)
  return {
    /** Les lignes d'un fichier `.jsonl`, par pages ; aucune s'il n'est pas au manifeste. */
    async *pages(/** @type {string} */ name) {
      if (!has(name)) return
      const file = await openPlain(dir, name)
      let page = []
      let chars = 0
      for await (const line of createInterface({ input: file.createReadStream({ encoding: 'utf8' }), crlfDelay: Infinity })) {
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
