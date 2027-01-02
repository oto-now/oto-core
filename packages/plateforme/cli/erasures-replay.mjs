/**
 * erasures replay — après la restauration d'une sauvegarde, refait les effacements et les retraits d'accès que la base
 * restaurée n'a pas (`base-et-portabilite.md` § Effacements gardés hors de la base), sur une connexion d'administration,
 * avant de rouvrir le service. Ce que la sauvegarde connaît déjà est dans sa table `erasures` : seuls les effacements du
 * stockage (`erasures-list.mjs`) qui n'y sont pas se refont, dans l'ordre de leur date, chacun dans sa transaction, où il
 * s'inscrit : relancée, la commande ne refait rien deux fois. Sans `--yes`, chaque geste est joué puis annulé : le compte
 * rendu dit ce qui se passerait, refus compris, et rend une empreinte. `--yes` rejoue d'abord à blanc, et ne fait rien si
 * l'empreinte n'est pas celle qui a été relue, ou si une organisation ou une personne à supprimer n'est pas nommée. Un
 * geste refusé est nommé avec quoi faire, n'arrête pas les autres, et reste à refaire (code 1). Une ligne à revoir à la main
 * l'est à chaque passage, tant que la base n'est pas dans l'état voulu ou que la personne ne l'a pas acquittée (`--reviewed`) :
 * la base ne reprend sa liste qu'au passage où rien n'est refusé ni à revoir.
 */
import { createHash } from 'node:crypto'
import postgres from 'postgres'
import { ReplayRefusal } from './erasures-gestures.mjs'
import { KINDS, reviewOf } from './erasures-kinds.mjs'
import { labelOf } from './erasures-labels.mjs'
import { daysOf, readList } from './erasures-list.mjs'
import { countsOf, lateLine, namesOf, nextLine, replayLines } from './erasures-report.mjs'
import { PREVIOUS_SIGNING_VARIABLE, SIGNING_VARIABLE, trustedKeys } from './erasures-seal.mjs'
import { idOf, setAside, skippedBefore } from './erasures-skips.mjs'
import { erasuresStore } from './erasures-store.mjs'
import { WITHOUT_CONNECTORS } from './live-grants.mjs'
import { mask, urlPassword } from './masking.mjs'
import { failureOf } from './not-migrated.mjs'
import { commandStore, deleteOrg, OrgDeleteRefusal, orgKeys, staffOf, sweepObjects } from './org-delete.mjs'
import { sslOption } from './ssl-option.mjs'

const DAY = /^\d{4}-\d{2}-\d{2}$/
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** À la même date, une personne puis une organisation passent en dernier : elles emportent ce que les autres refont. */
const LAST = ['person', 'org']

/**
 * @typedef {import('./erasures-seal.mjs').SealedErasure} SealedErasure
 * @typedef {import('./erasures-gestures.mjs').Outcome} Outcome
 * @typedef {import('./erasures-report.mjs').Label} Label
 * @typedef {import('./erasures-report.mjs').Replayed} Replayed
 */

/** La base où la commande tourne : son nom, sa liste, et si elle a changé d'endroit. */
async function whereAmI(sql) {
  const [here] = await sql`select current_database() as name, o.id, o.place = platform.erasures_place() as home from platform.erasures_origin o`
  if (!here) throw new Error("platform.erasures_origin est vide : la migration 20270102083000 ne l'a pas remplie")
  return here
}

/** Le premier jour à lire : le jour donné, ou celui du dernier effacement que la base connaît s'il est plus ancien. */
async function firstDay(sql, since) {
  const [{ latest }] = await sql`select to_char(max(at) at time zone 'UTC', 'YYYY-MM-DD') as latest from platform.erasures`
  return latest !== null && latest < since ? latest : since
}

/** Parmi ces identifiants, ceux que la base connaît. @param {string[]} ids */
async function knownOf(sql, ids) {
  const rows = await sql`select id::text from platform.erasures where id::text = any(${ids})`
  return new Set(rows.map(({ id }) => id))
}

/** Les effacements crus que la base ne connaît pas, dans l'ordre où les refaire. @param {SealedErasure[]} erasures */
async function missingOf(sql, erasures) {
  const known = await knownOf(sql, erasures.map(({ id }) => id))
  const order = (one, other) => Date.parse(one.at) - Date.parse(other.at) || LAST.indexOf(one.kind) - LAST.indexOf(other.kind)
  return { known: known.size, missing: erasures.filter(({ id }) => !known.has(id)).sort(order) }
}

/** L'effacement inscrit dans la base restaurée, avec sa date d'origine : il ne se refera plus. */
const settle = (sql, { id, kind, subject, at }) => sql`
  insert into platform.erasures (id, kind, subject, at, sent_at)
  values (${id}, ${kind}, ${sql.json(subject)}, ${at}::text::timestamptz, now()) on conflict (id) do nothing`

/** Annule la transaction d'un essai à blanc. */
class DryRun extends Error {}

/**
 * Les autorisations que tiennent chez un tiers les comptes d'une organisation ou d'une personne : supprimés sans les révoquer,
 * ils les laisseraient vivantes. Même règle, à blanc compris, que `org delete` et l'oubli d'une personne : refusé, sauf accord.
 * Rend ce qui s'ajoute à la note de la ligne. @param {number} held @param {boolean} accepted
 */
function grantsNote(held, accepted) {
  if (held === 0) return ''
  if (accepted) return ` ; ${held} autorisation(s) chez un tiers, laissée(s) sans révocation`
  throw new ReplayRefusal(`ses comptes tiennent ${held} autorisation(s) chez un tiers, que cette commande ne révoque pas : passer par deleteOrganization ou forgetPerson (/operator), puis relancer ; ou les laisser, par --accept-unrevoked, si elles ont été révoquées avant la perte`)
}

/** De qui les comptes partent avec cet effacement ; `null` : d'aucun. @returns {import('./live-grants.mjs').Doomed | null} */
const doomedBy = ({ kind, subject }) => (kind === 'person' ? { personId: subject.user_id } : kind === 'account' ? { accountId: subject.id } : null)

/** Un compte supprimé seul se refait : le service avait demandé la révocation avant de le supprimer. Ce qu'il tient se dit. */
const accountNote = 'il tient une autorisation chez un tiers, laissée sans révocation : à retirer chez lui si elle ne l\'a pas été avant la perte'

/** Refait un effacement ordinaire dans sa transaction, ou relit ce qui est à revoir ; à blanc, l'annule. */
async function replayRow(sql, erasure, { apply, reviewed, acceptUnrevoked }) {
  let outcome
  await sql
    .begin(async (tx) => {
      const doomed = doomedBy(erasure)
      const { held } = doomed ? await WITHOUT_CONNECTORS.survey(tx, doomed) : { held: 0 }
      outcome = (await reviewOf(tx, erasure, reviewed.includes(erasure.id))) ?? (await KINDS[erasure.kind].redo(tx, erasure.subject, erasure.at))
      if (outcome.state === 'done' && held > 0) outcome.note = erasure.kind === 'account' ? accountNote : `${outcome.note}${grantsNote(held, acceptUnrevoked)}`
      if (!apply) throw new DryRun()
      if (outcome.state !== 'review' && !outcome.unsettled) await settle(tx, erasure)
    })
    .catch((error) => {
      if (!(error instanceof DryRun)) throw error
    })
  return outcome
}

/**
 * Une organisation déjà partie de la base : ses fichiers ont pu rester, si le stockage est tombé pendant sa suppression.
 * @returns {Promise<Outcome>}
 */
async function sweepGoneOrg(sql, store, id, apply) {
  if (!store) {
    const [{ count }] = await sql`select count(*)::int as count from platform.file_removals where org_id = ${id}`
    if (count > 0) throw new ReplayRefusal(`${count} fichier(s) d'elle restent à retirer du stockage : relancer avec les variables PLATFORM_STORAGE_*, sans --without-storage`)
    return { state: 'absent' }
  }
  const objects = apply ? await sweepObjects(store, id) : (await orgKeys(store, id)).length
  return objects === 0 ? { state: 'absent' } : { state: 'done', note: `déjà partie de la base, ${objects} fichier(s) restés au stockage`, confirm: id }
}

/** Refait la suppression d'une organisation, par `deleteOrg` : son stockage, puis sa base en une transaction. @returns {Promise<Outcome>} */
async function replayOrg(sql, bucket, erasure, { apply, by, acceptUnrevoked }) {
  const { id } = erasure.subject
  const [org] = await sql`select slug, created_at > ${erasure.at}::text::timestamptz as newer from platform.orgs where id = ${id}`
  let outcome = { state: 'newer' }
  if (!org) outcome = await sweepGoneOrg(sql, bucket(), id, apply)
  else if (!org.newer) {
    const { held } = await WITHOUT_CONNECTORS.survey(sql, { orgId: id })
    const left = grantsNote(held, acceptUnrevoked)
    const { org: gone, rows, objects } = await deleteOrg({ sql, store: bucket() }, { slug: org.slug, by, apply, acceptUnrevoked })
    outcome = { state: 'done', note: `${gone.slug}, « ${gone.name} » : ${rows.members} membre(s), ${rows.nodes} contenu(s), ${objects} fichier(s) au stockage${left}`, confirm: org.slug }
  }
  if (apply) await settle(sql, erasure)
  return outcome
}

/** Une panne de la connexion ou du stockage arrête la commande ; le refus d'un geste, non. */
const isRefusal = (error) => error instanceof ReplayRefusal || error instanceof OrgDeleteRefusal || /^(22|23|P0)/.test(error?.code ?? '')

/** Le sujet d'un effacement ; sans sujet commun à d'autres, lui-même. */
const topicOf = ({ id, kind, subject }) => KINDS[kind].topic?.(subject) ?? id

/** Un effacement ; `replaced` : un geste plus récent, du même sujet, compte à sa place. @returns {Promise<Outcome>} */
async function replayOne({ sql, bucket }, erasure, { replaced, ...request }) {
  const { apply } = request
  if (!replaced) return erasure.kind === 'org' ? replayOrg(sql, bucket, erasure, request) : replayRow(sql, erasure, request)
  if (apply) await settle(sql, erasure)
  return { state: 'absent', note: 'un geste plus récent le remplace' }
}

/**
 * Tous les effacements, dans l'ordre. Du même sujet, seul le dernier compte ; de même date, une règle remplacée par exemple, chacun.
 * `labels` : ce que chacun désigne, relu avant tout geste ; une fois refait, la base ne le dit plus.
 * `waiting` : ce que l'essai à blanc a laissé, à revoir, ou refusé pour une organisation ou une personne, donc jamais nommée par
 * `--confirm` : un geste d'avant a pu lever le doute ou le refus en route, ils attendent une relecture. @param {Map<string, Label>} labels
 */
async function replayAll(deps, missing, labels, { waiting = new Map(), ...request }) {
  const last = new Map(missing.map((erasure) => [topicOf(erasure), Date.parse(erasure.at)]))
  /** @type {Replayed[]} */
  const replayed = []
  for (const erasure of missing) {
    const label = labels.get(erasure.id)
    const replaced = (last.get(topicOf(erasure)) ?? 0) > Date.parse(erasure.at)
    const left = waiting.get(erasure.id)
    if (left) {
      replayed.push({ erasure, label, ...left })
      continue
    }
    try {
      replayed.push({ erasure, label, ...(await replayOne(deps, erasure, { ...request, replaced })) })
    } catch (error) {
      if (!isRefusal(error)) throw error
      replayed.push({ erasure, label, state: 'refused', note: error.message })
    }
  }
  return replayed
}

/** Ce que `--yes` exige : l'empreinte relue, et chaque organisation ou personne nommée, sans les redire. */
function refuseUnread(replayed, print, { expect, confirm }) {
  if (expect !== print) throw new ReplayRefusal(`rien n'est refait : --expect ${expect} n'est pas l'empreinte d'aujourd'hui (${print}). Relancez sans --yes et relisez`)
  const names = namesOf(replayed)
  const extra = confirm.filter((name) => !names.has(name))
  if (extra.length > 0) throw new ReplayRefusal(`rien n'est refait : --confirm ${extra.join(', ')} : ni organisation ni personne à supprimer`)
  const left = [...names].filter((name) => !confirm.includes(name)).length
  if (left > 0) throw new ReplayRefusal(`rien n'est refait : ${left} organisation(s) ou personne(s) à supprimer ne sont pas nommées par --confirm. Relancez sans --yes et relisez`)
}

/** Une ligne acquittée doit être de celles à revoir. @param {SealedErasure[]} missing @param {string[]} reviewed */
function refuseUnknownReviews(missing, reviewed) {
  const unknown = reviewed.filter((id) => !missing.some((erasure) => erasure.id === id && KINDS[erasure.kind].review))
  if (unknown.length > 0) throw new ReplayRefusal(`--reviewed : aucune ligne à revoir au n° ${unknown.join(', ')}`)
}

/**
 * Rien n'est plus refusé ni à revoir : ce qui attendait encore une relecture est réglé, la base est désormais celle de la
 * liste, et `erasures send` y dépose de nouveau.
 */
const adopt = (sql, list, replayed) =>
  sql.begin(async (tx) => {
    for (const { erasure, unsettled } of replayed) if (unsettled) await settle(tx, erasure)
    await tx`update platform.erasures_origin set id = ${list}, place = platform.erasures_place()`
  })

/** Où la commande est, avant toute lecture du stockage. */
const placeLines = (here, host, list) => [
  `erasures replay : base ${here.name} sur ${host}, liste ${list}.`,
  here.home
    ? "  Même endroit qu'à la naissance de sa liste : une base en service, ou une sauvegarde restaurée dans la même base ou suivie de la migration. Vérifiez que c'est bien celle à refaire."
    : "  Cette base a changé d'endroit depuis la naissance de sa liste : une sauvegarde restaurée, ou une copie.",
]

/**
 * Le service. `bucket` : le stockage des fichiers, demandé seulement si une organisation est à supprimer. `announce` reçoit
 * le compte rendu à blanc, avant toute écriture.
 * @param {{ sql: import('postgres').Sql, store: import('./erasures-store.mjs').ErasuresStore, bucket: () => any, signing: string[], announce: (lines: string[]) => void }} deps
 * @param {{ since: string, until: number, host: string, origin?: string, skip: string[], reviewed: string[], apply: boolean, by?: string, expect?: string, confirm: string[], acceptUnrevoked: boolean }} request
 * @returns {Promise<{ known: number, replayed: Replayed[], print: string }>}
 */
export async function replayErasures({ sql, store, bucket, signing, announce }, { since, until, host, origin, skip, reviewed, apply, by, expect, confirm, acceptUnrevoked }) {
  const staff = apply ? await staffOf(sql, by ?? '') : null
  const here = await whereAmI(sql)
  const list = origin ?? here.id
  announce(placeLines(here, host, list))
  const read = await readList(store, daysOf(await firstDay(sql, since), until), { signing, origin: list, until })
  announce(read.remarks.map((remark) => `  à savoir : ${remark}`))
  const aside = setAside(read, skip, await skippedBefore(sql, list, until), await knownOf(sql, read.doubts.map(({ key }) => idOf(key))))
  const { known, missing } = await missingOf(sql, aside.erasures)
  refuseUnknownReviews(missing, reviewed)
  const labels = new Map()
  for (const erasure of [...missing, ...aside.late.map((one) => one.erasure)]) labels.set(erasure.id, await labelOf(sql, erasure))
  const planned = await replayAll({ sql, bucket }, missing, labels, { apply: false, reviewed, acceptUnrevoked })
  const late = aside.late.map((one) => lateLine(one, labels.get(one.erasure.id)))
  const lines = [...aside.lines, ...late, ...replayLines({ known, replayed: planned }, false)]
  const print = createHash('sha256').update(JSON.stringify([here.name, host, list, read.remarks, lines])).digest('hex').slice(0, 16)
  if (!apply) {
    announce(lines)
    return { known, replayed: planned, print }
  }
  refuseUnread(planned, print, { expect, confirm })
  // Au journal avant le premier geste : une panne en route laisse la trace de ce qui a été lancé, et de ce qui a été écarté.
  const args = { since, until: new Date(until).toISOString(), origin: list, ...aside.trace, reviewed, accept_unrevoked: acceptUnrevoked, planned: countsOf(planned) }
  await sql`insert into platform.admin_journal ${sql({ user_id: staff, method: 'cli', tool: 'erasures', op: 'replay', target: `erasures:${print}`, args: sql.json(args) })}`
  const waits = ({ erasure, state }) => state === 'review' || (state === 'refused' && LAST.includes(erasure.kind))
  const waiting = new Map(planned.filter(waits).map(({ erasure, state, note }) => [erasure.id, { state, note }]))
  const replayed = await replayAll({ sql, bucket }, missing, labels, { apply: true, waiting, by, reviewed, acceptUnrevoked })
  const { refused, review } = countsOf(replayed)
  if (refused + review === 0) await adopt(sql, list, replayed)
  announce([...replayLines({ known, replayed }, true), ...(review > 0 ? ['  Service à garder fermé : réglez chaque ligne à revoir, ou acquittez-la par --reviewed <n°>, puis relancez.'] : [])])
  return { known, replayed, print }
}

/** Ce qui ne va pas dans les options, ou `null`. */
function optionProblem({ since, until, origin }) {
  if (!DAY.test(since) || Number.isNaN(Date.parse(since))) return `--since attend le jour de la sauvegarde restaurée, AAAA-MM-JJ (« ${since.slice(0, 20)} »)`
  if (!INSTANT.test(until) || Number.isNaN(Date.parse(until)) || Date.parse(until) > Date.now()) return `--until attend l'instant de la perte, passé, avec son fuseau, 2027-01-31T08:30Z (« ${until.slice(0, 30)} »)`
  if (Date.parse(until) < Date.parse(since)) return '--until est avant --since'
  if (origin !== undefined && !UUID.test(origin)) return "--list attend l'identifiant d'une liste"
  return null
}

/**
 * La commande. `connect`, `store`, `bucket` : le client postgres.js et les deux stockages, à la place de ceux des
 * variables (tests). Rend le code de sortie : 0 tout est refait, ou le serait ; 1 un doute, un
 * refus, une panne, ou, avec `--yes`, une ligne qui reste à revoir.
 * @param {{ dbUrl: string, since: string, until: string, origin?: string, skip?: string[], reviewed?: string[], by?: string, yes: boolean, expect?: string, confirm?: string[],
 *   withoutStorage: boolean, acceptUnrevoked?: boolean, env: Record<string, string | undefined>, print: (line: string) => void, printError: (line: string) => void,
 *   connect?: typeof postgres, store?: import('./erasures-store.mjs').ErasuresStore, bucket?: any }} options
 */
export async function erasuresReplayCommand({ dbUrl, since, until, origin, skip = [], reviewed = [], by, yes, expect, confirm = [], withoutStorage, acceptUnrevoked = false, env, print, printError, connect = postgres, store, bucket }) {
  const secrets = [urlPassword(dbUrl), env.PLATFORM_ERASURES_SECRET_ACCESS_KEY, env.PLATFORM_ERASURES_ACCESS_KEY_ID, env[SIGNING_VARIABLE], env[PREVIOUS_SIGNING_VARIABLE], env.PLATFORM_STORAGE_SECRET_ACCESS_KEY, env.PLATFORM_STORAGE_ACCESS_KEY_ID]
  const problem = optionProblem({ since, until, origin })
  if (problem) {
    printError(`erasures replay : ${problem}`)
    return 1
  }
  const sql = connect(dbUrl, { max: 1, ...sslOption(dbUrl), connection: { application_name: 'oto-platform erasures replay' } })
  try {
    const files = () => (bucket === undefined ? commandStore(env, withoutStorage) : bucket)
    const deps = { sql, store: store ?? erasuresStore(env), bucket: files, signing: trustedKeys(env), announce: (/** @type {string[]} */ lines) => lines.forEach((line) => print(line)) }
    const report = await replayErasures(deps, { since, until: Date.parse(until), host: new URL(dbUrl).host, origin, skip, reviewed, apply: yes, by, expect, confirm, acceptUnrevoked })
    if (!yes) print(nextLine(report))
    const { refused, review } = countsOf(report.replayed)
    return refused > 0 || (yes && review > 0) ? 1 : 0
  } catch (error) {
    printError(mask(`erasures replay : ${failureOf(error)}`, secrets))
    return 1
  } finally {
    await sql.end({ timeout: 5 }).catch((error) => printError(mask(`erasures replay : connexion mal fermée : ${error?.message ?? error}`, secrets)))
  }
}
