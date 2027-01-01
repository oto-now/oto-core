/**
 * Les lignes d'un import d'organisation : un identifiant neuf pour chaque contenu, les personnes rapprochées, et ce que
 * chaque ligne devient. Une référence à un contenu que le dossier ne porte pas arrête l'import : un fichier venu du
 * dehors désignerait sinon une page ou un compte d'une autre organisation.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { PEOPLE, tableFile } from './org-folder.mjs'
import { OrgImportRefusal, UUID } from './org-import-read.mjs'
import { EXPORTED } from './org-map.mjs'

export const LOADED = EXPORTED.filter((table) => !table.load.left)
const PRIVATE_CONNECTOR = /^custom_[0-9a-f]{8}$/
/** Tout ce qui peut être un identifiant du dossier, où qu'il soit dans une ligne : colonne, contenu, provenance. */
const IDENTIFIERS = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|\b(?:custom|sim)_[0-9a-f]{8}\b/g
/** Les réglages d'une organisation qui entrent ; l'entrée ouverte à un domaine d'adresses se rouvre par un administrateur. */
const SETTINGS = ['domains', 'routing']
/** Contenus d'un dossier au plus : leurs identifiants tiennent en mémoire. */
const ROWS_MAX = 3_000_000
/** Objets et listes l'un dans l'autre, au plus : bien au-delà de ce qu'une page porte. */
const DEPTH_MAX = 100
const NEW_KEY = { uuid: () => randomUUID(), sim: () => `sim_${randomBytes(4).toString('hex')}` }
const KEY_SHAPE = { uuid: UUID, sim: /^sim_[0-9a-f]{8}$/ }

/**
 * @typedef {import('./org-map.mjs').ExportedTable} ExportedTable
 * @typedef {{ line: string, over: Record<string, any> }} Loaded  la ligne aux identifiants neufs, et les colonnes changées
 * @typedef {Awaited<ReturnType<typeof import('./org-import-read.mjs').openFolder>>} Folder
 */

/** @param {string} line @param {string} name */
function parsed(line, name) {
  try {
    const row = JSON.parse(line)
    if (row && typeof row === 'object' && !Array.isArray(row)) return row
  } catch {
    // Dit plus bas, comme toute ligne qui n'est pas un objet.
  }
  throw new OrgImportRefusal(`${name} : une ligne n'est pas un enregistrement JSON`)
}

/** Une valeur dont les objets et les listes s'emboîtent au plus `left` fois. */
function shallow(/** @type {any} */ value, /** @type {number} */ left) {
  if (value === null || typeof value !== 'object') return true
  return left > 0 && Object.values(value).every((inner) => shallow(inner, left - 1))
}

/**
 * Une ligne aux identifiants neufs. Le remplacement porte sur la valeur lue, texte et noms de champs, quelle que soit la
 * façon dont le fichier l'écrit ; un nombre que JavaScript arrondirait garde ses chiffres.
 * @param {string} line @param {(text: string) => string} rename
 */
function renamedLine(line, rename) {
  const value = JSON.parse(line, (/** @type {string} */ _key, /** @type {any} */ one, /** @type {any} */ { source }) => {
    if (typeof one === 'string') return rename(one)
    if (typeof one === 'number') return String(one) === source ? one : /** @type {any} */ (JSON).rawJSON(source)
    if (one === null || typeof one !== 'object' || Array.isArray(one) || /** @type {any} */ (JSON).isRawJSON(one)) return one
    return Object.keys(one).some((name) => rename(name) !== name) ? Object.fromEntries(Object.entries(one).map(([name, inner]) => [rename(name), inner])) : one
  })
  return JSON.stringify(value)
}

/** Les enregistrements d'un fichier du dossier, l'un après l'autre. */
export async function* rowsOf(/** @type {Folder} */ folder, /** @type {string} */ name) {
  for await (const page of folder.pages(name)) for (const line of page) yield parsed(line, name)
}

/** Un identifiant neuf pour la clé d'une ligne (un seul pour les deux états d'un bloc) et pour le nom interne d'un connecteur privé. */
function keepKey(/** @type {ExportedTable} */ table, /** @type {any} */ row, /** @type {{ ids: Map<string, string>, held: Set<string>, keys: Set<string> }} */ { ids, held, keys }) {
  const sort = /** @type {'uuid' | 'sim'} */ (table.newKey)
  if (!KEY_SHAPE[sort].test(row.id)) throw new OrgImportRefusal(`${table.name} : un identifiant n'en est pas un`)
  // Un bloc a une ligne par état sous le même identifiant ; partout ailleurs, il ne sert qu'une fois.
  const seen = table.key.length > 1 ? `${row.id} ${row[table.key[1]]}` : row.id
  if (keys.has(seen)) throw new OrgImportRefusal(`${table.name} : un identifiant est répété`)
  keys.add(seen)
  held.add(row.id)
  if (!ids.has(row.id)) ids.set(row.id, NEW_KEY[sort]())
  if (ids.size > ROWS_MAX) throw new OrgImportRefusal(`le dossier porte trop de contenus : ${ROWS_MAX} au plus`)
  if (table.name !== 'private_connectors') return
  if (!PRIVATE_CONNECTOR.test(row.name)) throw new OrgImportRefusal('private_connectors : un nom interne n’en est pas un')
  if (ids.has(row.name)) throw new OrgImportRefusal('private_connectors : un nom interne est répété')
  ids.set(row.name, `custom_${randomBytes(4).toString('hex')}`)
}

/**
 * Première lecture du dossier : ses identifiants, chacun avec le sien, neuf, les adresses de ses membres, leur rôle, et
 * combien d'équipes chacun dirige.
 * @param {Folder} folder
 */
export async function readIdentifiers(folder) {
  /** @type {Map<string, string>} */
  const ids = new Map()
  /** @type {Record<string, Set<string>>} */
  const held = {}
  /** @type {Map<string, { admin: boolean, leads: number }>} */
  const members = new Map()
  for (const table of LOADED) {
    held[table.name] = new Set()
    const keys = table.key.length > 1 ? new Set() : held[table.name]
    if (!table.newKey && table.name !== 'members' && table.name !== 'team_members') continue
    for await (const row of rowsOf(folder, tableFile(table.name))) {
      if (table.name === 'members') members.set(row.user_id, { admin: row.role === 'admin', leads: 0 })
      const lead = table.name === 'team_members' && row.role === 'lead' && members.get(row.user_id)
      if (lead) lead.leads += 1
      if (table.newKey) keepKey(table, row, { ids, held: held[table.name], keys })
    }
  }
  if (held.orgs.size !== 1) throw new OrgImportRefusal('le dossier porte une organisation, et une seule')
  /** @type {Map<string, string>} */
  const addresses = new Map()
  for await (const { id, adresse } of rowsOf(folder, PEOPLE)) {
    if (members.has(id) && typeof adresse === 'string') addresses.set(id, adresse.trim().toLowerCase())
  }
  return { ids, held, members, addresses }
}

/**
 * Le travail d'une ligne. `people` : l'identifiant, ici, de chaque membre rapproché ; `connectors` : ceux de l'instance ;
 * `admins` : les adresses que l'opérateur nomme administrateurs ; `now` : l'heure de la base, celle de l'import.
 * @param {{ folder: Folder, ids: Map<string, string>, held: Record<string, Set<string>>, people: Map<string, { id: string, email: string }>,
 *   connectors: Set<string>, admins: Set<string>, now: string, org: { id: string, slug: string, prefix: string, name?: string } }} context
 */
export function rowLoader({ folder, ids, held, people, connectors, admins, now, org }) {
  const renamed = new Map([...ids, ...[...people].map(([from, to]) => /** @type {const} */ ([from, to.id]))])
  const rename = (/** @type {string} */ text) => text.replace(IDENTIFIERS, (id) => renamed.get(id) ?? id)
  /** @type {Record<string, Set<string>>} */
  const skipped = Object.fromEntries(LOADED.map((table) => [table.name, new Set()]))
  /** Les connecteurs privés dont la définition est refusée ici (`org-import-preview.mjs`). @type {Set<string>} */
  const refused = new Set()
  const before = new Date(Date.parse(now) - 1).toISOString()

  /** Ce qu'une table change à ses lignes ; `null` : la ligne n'entre pas. @type {Record<string, (row: any) => Record<string, any> | null>} */
  const RULES = {
    orgs: (row) => {
      const settings = Object.fromEntries(Object.entries(row.settings ?? {}).filter(([setting]) => SETTINGS.includes(setting)))
      // Datée de son arrivée : `comments notify` tient pour déjà vu tout commentaire plus ancien que son organisation.
      return { created_at: now, slug: org.slug, prefix: org.prefix, flags: {}, settings, ...(org.name ? { name: org.name } : {}) }
    },
    teams: () => ({ root_node_id: null, lead_user_id: null }),
    // L'adresse est celle que l'instance connaît, jamais celle du dossier ; le rôle, celui que l'opérateur donne.
    members: (row) => ({ email: people.get(row.user_id)?.email, role: admins.has(people.get(row.user_id)?.email ?? '') ? 'admin' : 'member', default_team_id: null, last_sign_in_at: null }),
    accounts: (row) => (connects(row) ? { status: 'disabled', status_reason: 'Importé : saisir une clé pour l’ouvrir.', ...shared(row) } : null),
    private_connectors: (row) => ({ removed_at: refused.has(row.id) ? now : row.removed_at }),
    connector_activations: (row) => (connects(row) ? { state: 'inactive' } : null),
    sim_outbox: (row) => (connects(row) ? {} : null),
    nodes: (row) => shared(row),
    // Un dossier d'avant la mémoire de la file ne porte pas le compte, que la base exige.
    blocks: (row) => ({ unwritten_claims: row.unwritten_claims ?? 0 }),
    files: (row) => (folder.hasObject(row.id) ? {} : null),
    // Une personne qui n'est pas ici n'est pas mentionnée.
    comments: (row) => ({ ...(Date.parse(row.created_at) < Date.parse(now) ? {} : { created_at: before }), mentions: (Array.isArray(row.mentions) ? row.mentions : []).flatMap((/** @type {any} */ who) => people.get(who)?.id ?? []) }),
    node_shares: (row) => ({ revoked_at: row.revoked_at ?? now }),
    // Le bloc d'un fil a pu être effacé depuis : le fil garde une ancre, qui ne désigne rien.
    comment_threads: (row) => ({ block_id: row.block_id === null ? null : held.blocks.has(row.block_id) ? ids.get(row.block_id) : randomUUID() }),
  }
  /** Le connecteur existe ici, ou le dossier l'apporte. Un connecteur privé d'ailleurs serait celui d'une autre organisation. */
  const connects = (/** @type {any} */ row) => {
    if (PRIVATE_CONNECTOR.test(row.connector) && !ids.has(row.connector)) throw new OrgImportRefusal('le dossier désigne un connecteur privé qu’il ne porte pas')
    return connectors.has(row.connector) || ids.has(row.connector)
  }
  const shared = (/** @type {any} */ row) => {
    if (row.owner_kind === 'user') throw new OrgImportRefusal('le dossier porte un contenu privé : un export d’organisation n’en a pas')
    return {}
  }

  /** Une référence : la sienne, neuve ; `undefined` si ce qu'elle désigne n'entre pas. */
  function reference(/** @type {ExportedTable} */ table, /** @type {string} */ column, /** @type {any} */ value) {
    const target = table.refs[column]
    if (!held[target]?.has(value)) throw new OrgImportRefusal(`${table.name}.${column} désigne un contenu que le dossier ne porte pas`)
    return skipped[target].has(value) ? undefined : ids.get(value)
  }

  /** @param {ExportedTable} table @param {any} row @returns {Record<string, any> | null} */
  function overrides(table, row) {
    const rule = RULES[table.name]?.(row) ?? (RULES[table.name] ? null : {})
    if (!rule) return null
    /** @type {Record<string, any>} */
    const over = {}
    for (const column of table.people) {
      if (row[column] === null || row[column] === undefined) continue
      over[column] = people.get(row[column])?.id ?? null
      if (over[column] === null && table.load.skip?.includes(column)) return null
    }
    for (const column of Object.keys(table.refs)) {
      if (column in rule || row[column] === null || row[column] === undefined) continue
      over[column] = reference(table, column, row[column])
      if (over[column] === undefined) return null
    }
    return { ...over, ...rule }
  }

  return {
    skipped,
    refused,
    /** @param {ExportedTable} table @param {string} line @returns {{ row: any, loaded: Loaded | null }} */
    load(table, line) {
      const row = parsed(line, table.name)
      if (!shallow(row, DEPTH_MAX)) throw new OrgImportRefusal(`${table.name} : une ligne emboîte trop d'objets ou de listes, ${DEPTH_MAX} niveaux au plus`)
      const over = overrides(table, row)
      if (!over && table.newKey) skipped[table.name].add(row.id)
      return { row, loaded: over ? { line: renamedLine(line, rename), over } : null }
    },
  }
}

/**
 * Les pages, parents d'abord : un rang par profondeur. Une page dont le parent n'a pas été exporté (elle était rangée
 * sous une page privée) se range à la racine ; son adresse et celles de ses descendantes changent.
 * De chaque page, `row` ne porte que sa place : son identifiant, son parent, son adresse.
 * @param {{ row: { id: string, parent_id: string | null, path: string }, loaded: Loaded }[]} nodes
 * @returns {{ levels: Loaded[][], moved: number }}
 */
export function arrangeNodes(nodes) {
  const root = nodes.find(({ row }) => row.path === 'guide' && row.parent_id === null)
  if (!root) throw new OrgImportRefusal('nodes : la racine de l’organisation manque')
  const children = Map.groupBy(nodes.filter((node) => node !== root), ({ row }) => row.parent_id ?? null)
  const cut = children.get(null) ?? []
  // L'export lui a donné une adresse libre ; un dossier retouché peut en porter une déjà prise.
  const moving = new Set(cut)
  const taken = new Set(nodes.filter((node) => !moving.has(node)).map(({ row }) => row.path))
  /** Le dernier numéro donné à un même nom. @type {Map<string, number>} */
  const last = new Map()
  for (const node of cut) {
    const segment = String(node.row.path).split('/').at(-1) ?? ''
    let path = segment
    for (let n = (last.get(segment) ?? 1) + 1; taken.has(path); n += 1) {
      path = `${segment}_${n}`
      last.set(segment, n)
    }
    taken.add(path)
    Object.assign(node.loaded.over, { parent_id: root.loaded.over.id, path })
  }
  const levels = [[root.loaded]]
  let placed = 1
  let level = [...(children.get(root.row.id) ?? []), ...cut]
  while (level.length > 0) {
    levels.push(level.map(({ loaded }) => loaded))
    placed += level.length
    level = level.flatMap((parent) =>
      (children.get(parent.row.id) ?? []).map((node) => {
        if (parent.loaded.over.path) node.loaded.over.path = `${parent.loaded.over.path}/${String(node.row.path).split('/').at(-1)}`
        return node
      }),
    )
  }
  if (placed !== nodes.length) throw new OrgImportRefusal('nodes : des pages se rangent en boucle')
  return { levels, moved: cut.length }
}
