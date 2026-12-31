/**
 * Les objets douteux du stockage, écartés du rejeu : un par un, par leur clé, ou tous ceux d'un motif (`MOTIVES`). Un doute
 * que personne n'a écarté arrête la commande. Ce qui est écarté est inscrit au journal de l'équipe plateforme, et le reste
 * aux passages suivants pour la même liste et le même instant de la perte ; un autre `--until` en juge de nouveau.
 */
import { createHash } from 'node:crypto'
import { ReplayRefusal } from './erasures-gestures.mjs'
import { MOTIVES, OTHER_SECRET } from './erasures-list.mjs'
import { PREVIOUS_SIGNING_VARIABLE } from './erasures-seal.mjs'
import { erasureKey } from './erasures-store.mjs'

/** Doutes nommés au plus ; les autres sont comptés. */
const DOUBTS_SHOWN = 50

/** L'identifiant que dit une clé. */
export const idOf = (key) => key.slice(key.lastIndexOf('/') + 1).replace(/\.json$/, '')

/** Une clé telle que `erasures send` l'écrit : un jour et un identifiant. */
const KEY = /^erasures\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/

/** Une clé écartée, au journal : une autre forme peut porter un nom ou une adresse, seule son empreinte y entre. */
const traceOf = (key) => (KEY.test(key) ? key : `hors format, sha256 ${createHash('sha256').update(key).digest('hex')}`)

/**
 * @typedef {import('./erasures-seal.mjs').SealedErasure} SealedErasure
 * @typedef {{ key: string } & import('./erasures-list.mjs').Doubt} KeyDoubt
 * @typedef {{ skipped: string[], skipped_all: Record<string, number> }} Trace  ce que le journal garde
 */

/** Ce qu'un passage précédent a écarté, pour la même liste et la même perte. @returns {Promise<Trace>} */
export async function skippedBefore(sql, origin, until) {
  const [row] = await sql`
    select args from platform.admin_journal
     where method = 'cli' and tool = 'erasures' and op = 'replay' and args ->> 'origin' = ${origin} and args ->> 'until' = ${new Date(until).toISOString()}
     order by ts desc limit 1`
  return { skipped: row?.args.skipped ?? [], skipped_all: row?.args.skipped_all ?? {} }
}

/**
 * Ce qui est écarté, et ce qui ne l'est pas : `erasures` à refaire, `late` à juger à la main, `lines` pour l'écran, `trace`
 * pour le journal. Refuse un doute que personne n'a écarté, et une clé que le stockage n'a pas.
 * @param {{ erasures: SealedErasure[], doubts: KeyDoubt[] }} read
 * @param {string[]} skip  clés, ou motifs
 * @param {Trace} before
 * @param {Set<string>} known  les identifiants que la base connaît : un tel objet n'a rien à refaire, son doute n'arrête personne
 */
export function setAside({ erasures, doubts }, skip, before, known) {
  const motives = new Set([...Object.keys(before.skipped_all), ...skip.filter((one) => Object.hasOwn(MOTIVES, one))])
  const keys = skip.filter((one) => !Object.hasOwn(MOTIVES, one))
  const stored = new Set([...doubts.map(({ key }) => key), ...erasures.map(erasureKey)])
  const unknown = keys.filter((key) => !stored.has(key))
  if (unknown.length > 0) throw new ReplayRefusal(`--skip : aucun objet lu à ${unknown.join(', ')}`)
  const named = (key) => keys.includes(key) || before.skipped.includes(traceOf(key))
  const open = doubts.filter(({ key }) => !known.has(idOf(key)))
  const byMotive = open.filter(({ key, motive }) => !named(key) && motive !== undefined && motives.has(motive))
  refuse(open.filter((doubt) => !named(doubt.key) && !byMotive.includes(doubt)))
  const byKey = [...stored].filter(named).sort()
  const counts = Object.fromEntries([...motives].sort().map((motive) => [motive, byMotive.filter((doubt) => doubt.motive === motive).length]))
  return {
    erasures: erasures.filter((erasure) => !named(erasureKey(erasure))),
    late: byMotive.flatMap(({ erasure, reason }) => (erasure ? [{ erasure, reason }] : [])),
    lines: [...byKey.map((key) => `  écarté : ${key}`), ...Object.entries(counts).map(([motive, count]) => `  écartés ensemble : ${count} ${MOTIVES[motive]}`)],
    trace: { skipped: byKey.map(traceOf), skipped_all: counts },
  }
}

/** @param {KeyDoubt[]} doubts */
function refuse(doubts) {
  if (doubts.length === 0) return
  const shown = doubts.slice(0, DOUBTS_SHOWN).map(({ key, reason }) => `  ${key} : ${reason}`)
  const more = doubts.length > shown.length ? [`  et ${doubts.length - shown.length} autre(s)`] : []
  const groups = Object.entries(MOTIVES).flatMap(([motive, said]) => {
    const count = doubts.filter((doubt) => doubt.motive === motive).length
    return count > 0 ? [`  ${count} ${said} : --skip ${motive} les écarte ensemble`] : []
  })
  const other = doubts.filter(({ reason }) => reason === OTHER_SECRET).length
  if (other > 0) groups.push(`  ${other} ${OTHER_SECRET} : si le secret de signature a changé, relancez avec l'ancien dans ${PREVIOUS_SIGNING_VARIABLE} ; sinon, un par un par leur clé`)
  throw new ReplayRefusal([`${doubts.length} objet(s) douteux, rien n'est refait. Regardez chacun, puis écartez-le par --skip <clé> :`, ...shown, ...more, ...groups].join('\n'))
}
