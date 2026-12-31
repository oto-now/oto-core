/**
 * La liste des effacements relue du stockage, avant tout rejeu (`base-et-portabilite.md` § Effacements gardés hors de la
 * base). Un effacement ne se croit que signé par l'hôte, venu de la liste attendue, daté du jour de sa clé, d'avant la perte,
 * et déposé avant elle. Un objet qui ne l'est pas arrête la commande, nommé avec sa raison : la personne le regarde, puis
 * l'écarte par `--skip`, un par un, ou tous ceux d'un même motif (`MOTIVES`). Toute clé à plusieurs versions est signalée ; la version signée est celle qui compte.
 */
import { isSealed } from './erasures-seal.mjs'
import { erasureKey } from './erasures-store.mjs'
import { KINDS } from './erasures-kinds.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const DAY_MS = 86_400_000
/** Clés lues ensemble. */
const BATCH = 8

/**
 * @typedef {import('./erasures-seal.mjs').SealedErasure} SealedErasure
 * @typedef {import('./erasures-store.mjs').StoredVersion} StoredVersion
 * @typedef {{ signing: string[], origin: string, until: number }} Trust  les secrets, la liste attendue, l'instant de la perte
 */

/** Les jours UTC à lire : de la veille de `since`, pour un effacement commencé avant minuit, au jour de la perte. */
export function daysOf(since, until) {
  const days = []
  for (let day = Date.parse(since) - DAY_MS; day <= until; day += DAY_MS) days.push(new Date(day).toISOString().slice(0, 10))
  return days
}

function parsed(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const isErasure = (value) =>
  value !== null &&
  typeof value === 'object' &&
  UUID.test(value.id) &&
  typeof value.at === 'string' &&
  !Number.isNaN(Date.parse(value.at)) &&
  value.subject !== null &&
  typeof value.subject === 'object'

export const hasFields = ({ kind, subject }) => {
  const fields = Object.hasOwn(KINDS, kind) ? KINDS[kind].fields : null
  return fields !== null && Object.keys(subject).length === Object.keys(fields).length && Object.entries(fields).every(([name, check]) => check(subject[name]))
}

/**
 * Les motifs qui s'écartent d'un mot : ce que l'hôte n'a pas signé, et ce qu'il a signé mais qui est daté ou déposé après la
 * perte. Les autres doutes se regardent un par un, ceux d'un autre secret (`OTHER_SECRET`) d'abord : ils sont peut-être vrais.
 */
export const MOTIVES = { unsigned: 'non signé(s) ou illisible(s)', late: 'postérieur(s) à --until' }

/** Bien formé, de cette liste, mais signé d'un secret que la commande n'a pas : l'ancien, ou un faux. */
export const OTHER_SECRET = "signé d'un autre secret, ou changé depuis"
const SIGNATURE = /^[0-9a-f]{64}$/

/**
 * Un doute. @typedef {{ reason: string, motive?: keyof typeof MOTIVES, erasure?: SealedErasure }} Doubt  `erasure` : l'effacement
 *   signé, daté ou déposé après la perte, à juger à la main
 */

/** Pourquoi un contenu ne se croit pas ; `null` : il se croit. @param {any} value @param {StoredVersion} stored @param {Trust} trust @returns {Doubt | null} */
function doubtOf(value, { key, modified }, { signing, origin, until }) {
  if (!isErasure(value)) return { reason: 'illisible', motive: 'unsigned' }
  if (!signing.some((secret) => isSealed(value, secret))) {
    const signed = SIGNATURE.test(value.signature) && value.origin === origin && key === erasureKey(value) && hasFields(value)
    return signed ? { reason: OTHER_SECRET } : { reason: "signature absente ou d'une autre liste", motive: 'unsigned' }
  }
  if (value.origin !== origin) return { reason: `d'une autre liste (${value.origin}) : mauvaise base, ou --list ${value.origin} si la sauvegarde est d'avant la liste` }
  if (key !== erasureKey(value)) return { reason: 'sa clé ne dit ni son jour ni son identifiant' }
  if (!hasFields(value)) return { reason: `nature ou identifiants inconnus de cette version (${value.kind})` }
  if (Date.parse(value.at) > until) return { reason: `daté d'après --until (${value.at})`, motive: 'late', erasure: value }
  if (Date.parse(modified) > until) return { reason: `déposé après --until (${modified})`, motive: 'late', erasure: value }
  return null
}

/** Une clé et ses versions : l'effacement cru, ou un doute ; et ce qui est à signaler. */
async function readKey(store, versions, trust) {
  const [{ key }] = versions
  const read = await Promise.all(versions.filter(({ deleted }) => !deleted).map(async (stored) => ({ stored, value: parsed(await store.read(stored)) })))
  const judged = read.map(({ stored, value }) => ({ value, doubt: doubtOf(value, stored, trust) }))
  const trusted = judged.filter(({ doubt }) => doubt === null)
  const contents = new Set(trusted.map(({ value }) => value.signature))
  const others = versions.length - trusted.length
  const remark = versions.length > 1 ? `${key} : ${versions.length} versions, ${others === 0 ? 'toutes signées' : `dont ${others} écartée(s)`}` : null
  if (contents.size === 1) return { erasure: trusted[0].value, remark }
  if (contents.size > 1) return { doubt: { key, reason: 'plusieurs contenus signés' }, remark }
  // De plusieurs versions, le doute qui en dit le plus : une version signée ne se cache pas derrière une qui ne l'est pas.
  const doubts = judged.flatMap(({ doubt }) => (doubt ? [doubt] : []))
  const telling = doubts.find(({ motive }) => !motive) ?? doubts.find(({ motive }) => motive === 'late') ?? doubts[0]
  return { doubt: { key, ...(telling ?? { reason: 'supprimé du stockage' }) }, remark }
}

/**
 * Les effacements du stockage, crus, et les doutes.
 * @param {import('./erasures-store.mjs').ErasuresStore} store
 * @param {string[]} days
 * @param {Trust} trust
 * @returns {Promise<{ erasures: SealedErasure[], doubts: ({ key: string } & Doubt)[], remarks: string[] }>}
 */
export async function readList(store, days, trust) {
  /** @type {Map<string, StoredVersion[]>} */
  const byKey = new Map()
  for (const day of days) {
    for (const stored of await store.versions(day)) byKey.set(stored.key, [...(byKey.get(stored.key) ?? []), stored])
  }
  const keys = [...byKey.values()]
  const read = []
  for (let at = 0; at < keys.length; at += BATCH) read.push(...(await Promise.all(keys.slice(at, at + BATCH).map((versions) => readKey(store, versions, trust)))))
  return {
    erasures: read.flatMap(({ erasure }) => (erasure ? [erasure] : [])),
    doubts: read.flatMap(({ doubt }) => (doubt ? [doubt] : [])),
    remarks: read.flatMap(({ remark }) => (remark ? [remark] : [])),
  }
}
