/**
 * L'archive chiffrée d'un export (`org-export.mjs`) : le dossier clair mis en tar, chiffré vers une clé publique
 * OpenPGP, relu, puis effacé. `tar` et `gpg` sont ceux du système : aucune cryptographie ici, et le destinataire ouvre
 * l'archive sans oto (Gpg4win, GPG Suite, ou `gpg -d export.tar.gpg | tar x`). `gpg` travaille dans un dossier de clés
 * neuf et vide, jamais dans celui de l'opérateur ; les programmes ne reçoivent de l'environnement que `PATH`.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { OrgExportRefusal } from './org-scope.mjs'

const PRIVATE_KEY = /-----BEGIN PGP (?:PRIVATE|SECRET) KEY/

/** Lance un programme ; `done` rend sa sortie, ou échoue en le nommant, sans son texte (il peut citer un chemin). */
function start(/** @type {string} */ program, /** @type {string[]} */ args, accepted = [0]) {
  const child = spawn(program, args, { env: { PATH: process.env.PATH, LC_ALL: 'C' }, stdio: ['pipe', 'pipe', 'ignore'] })
  const done = new Promise((resolve, reject) => {
    child.on('error', () => reject(new OrgExportRefusal(`le programme ${program} est introuvable sur cette machine : installez-le (il chiffre l'export)`)))
    child.on('close', (code) => (accepted.includes(code ?? -1) ? resolve(undefined) : reject(new Error(`${program} a échoué (code ${code})`))))
  })
  // Rattrapé par qui attend `done` ; sans ceci, un échec pendant une copie arrêterait le processus.
  done.catch(() => undefined)
  return { child, done }
}

/** La sortie entière d'un programme sans entrée. */
async function output(/** @type {string} */ program, /** @type {string[]} */ args, /** @type {number[] | undefined} */ accepted) {
  const { child, done } = start(program, args, accepted)
  child.stdin.on('error', () => undefined).end()
  let text = ''
  child.stdout.setEncoding('utf8').on('data', (/** @type {string} */ chunk) => (text += chunk))
  await done
  return text
}

/**
 * Le coffre d'un export : la clé publique lue et vérifiée avant toute lecture de la base. Refuse une clé privée, un
 * fichier de plusieurs clés, et une clé qui ne chiffre pas, échue ou révoquée.
 * @param {string} keyFile
 */
export async function openSealer(keyFile) {
  const bytes = await readFile(keyFile).catch(() => {
    throw new OrgExportRefusal('--public-key : fichier illisible')
  })
  if (PRIVATE_KEY.test(bytes.toString('latin1'))) throw new OrgExportRefusal('--public-key porte une clé privée : elle ne doit jamais venir ici, donnez la clé publique')
  const home = await mkdtemp(join(tmpdir(), 'oto-export-'))
  const gpg = ['--homedir', home, '--batch', '--no-options', '--no-autostart', '--quiet']
  const close = () => rm(home, { recursive: true, force: true })
  try {
    await output('tar', ['--version'])
    await output('gpg', ['--version'])
    const listed = (await output('gpg', [...gpg, '--with-colons', '--with-keygrip', '--show-keys', keyFile], [0, 2])).split('\n').map((line) => line.split(':'))
    if (listed.some(([type]) => type === 'sec' || type === 'ssb')) throw new OrgExportRefusal('--public-key porte une clé privée : elle ne doit jamais venir ici, donnez la clé publique')
    const usable = listed.filter(([type, validity]) => (type === 'pub' || type === 'sub') && !['e', 'r', 'd', 'i'].includes(validity))
    const recipients = usable.filter((fields) => /e/.test(fields[11] ?? '')).map((fields) => fields[4])
    if (listed.filter(([type]) => type === 'pub').length !== 1 || recipients.length === 0) throw new OrgExportRefusal('--public-key : une seule clé publique OpenPGP attendue, en cours de validité et qui chiffre')
    const fingerprint = listed.find(([type]) => type === 'fpr')?.[9] ?? ''
    // L'empreinte de la clé et de chaque sous-clé, et celle de leur matière (`grp`), que garde une sous-clé rattachée à une autre clé.
    const keys = listed.filter(([type, , , , , , , , , value]) => (type === 'fpr' || type === 'grp') && value).map((fields) => fields[9])
    return { fingerprint, keys, close, seal: (/** @type {string} */ dir, /** @type {string} */ archive) => seal({ gpg, keyFile, recipients }, dir, archive) }
  } catch (error) {
    await close()
    throw error
  }
}

/** L'empreinte d'un fichier relu du disque. */
async function digestOf(/** @type {string} */ path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

/**
 * Chiffre un dossier, relit l'archive du disque (empreinte égale à celle écrite, destinataire égal à la clé donnée),
 * puis efface le clair. Un échec laisse le clair à l'appelant, qui l'efface.
 */
async function seal(/** @type {{ gpg: string[], keyFile: string, recipients: string[] }} */ { gpg, keyFile, recipients }, /** @type {string} */ dir, /** @type {string} */ archive) {
  const hash = createHash('sha256')
  const tap = new Transform({
    transform(chunk, _encoding, next) {
      hash.update(chunk)
      next(null, chunk)
    },
  })
  const tar = start('tar', ['--owner=0', '--group=0', '--numeric-owner', '-C', dir, '-cf', '-', '.'])
  const cipher = start('gpg', [...gpg, '--trust-model', 'always', '--recipient-file', keyFile, '--output', '-', '--encrypt'])
  tar.child.stdin.end()
  await Promise.all([
    pipeline(tar.child.stdout, cipher.child.stdin),
    pipeline(cipher.child.stdout, tap, createWriteStream(archive, { flags: 'wx', mode: 0o600 })),
    tar.done,
    cipher.done,
  ])
  const written = hash.digest('hex')
  if ((await digestOf(archive)) !== written) throw new Error("l'archive relue n'est pas celle écrite")
  // Sans la clé privée, gpg nomme le destinataire puis sort à 2 : c'est attendu.
  const packets = await output('gpg', [...gpg, '--list-packets', archive], [0, 2])
  const named = [...packets.matchAll(/^:pubkey enc packet:.*keyid ([0-9A-F]{16})/gm)].map(([, id]) => id)
  if (named.length === 0 || !named.every((id) => recipients.includes(id))) throw new Error("l'archive relue n'est pas chiffrée vers la clé donnée")
  await rm(dir, { recursive: true, force: true })
  return written
}
