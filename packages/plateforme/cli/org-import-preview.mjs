/**
 * Ce qu'`org import` dit d'un dossier avant toute écriture : chaque ligne passe une première fois par le même travail
 * que l'import (`rowLoader`), sans que rien ne parte ; ce qui l'arrêterait l'arrête ici. En chemin se relèvent les droits
 * que le dossier donne et les connecteurs privés qu'il apporte, contrôlés comme à leur enregistrement.
 */
import { tableFile } from './org-folder.mjs'
import { OrgImportRefusal } from './org-import-read.mjs'
import { arrangeNodes, LOADED } from './org-import-rows.mjs'

/** Les niveaux qui changent quelque chose, du plus fort au moins fort. */
const LEVELS = /** @type {const} */ ({ manage: 'gestion', sensitive: 'écriture et envois', write: 'écriture' })
/** Contenus nommés au plus sur une ligne, et problèmes d'une définition. */
const SHOWN = 10

/**
 * @typedef {import('./org-import-rows.mjs').Loaded} Loaded
 * @typedef {ReturnType<typeof import('./org-import-rows.mjs').rowLoader>} Loader
 * @typedef {{ who: string, level: keyof typeof LEVELS, contents: string[], more: number }} Right
 * @typedef {{ namespace: string, hosts: string[], removed: boolean, problems: string[] }} PrivateConnector
 */

/** Un texte du dossier, sur une ligne et sans caractère de commande : il s'affiche dans un terminal. */
const plain = (/** @type {unknown} */ text) => String(text).replace(/\p{C}+/gu, ' ').slice(0, 120)

/** Le contrôle d'un connecteur privé, assemblé par `widgets/build.mjs` et livré dans le paquet. */
async function definitionCheck() {
  // Le chemin en variable : le fichier n'existe qu'une fois le paquet construit.
  const file = './private-connector-check.generated.mjs'
  try {
    return await import(file)
  } catch (error) {
    if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error
    throw new Error('le contrôle des connecteurs privés manque au paquet : lancer pnpm widgets:build')
  }
}

/** L'hôte d'une adresse, ou l'adresse illisible telle quelle. */
const hostOf = (/** @type {string} */ address) => plain(URL.canParse(address) ? new URL(address).host : address)

/**
 * Le connecteur, ses hôtes et ce que l'enregistrement refuserait de sa version servie.
 * @param {{ id: string, namespace: string, version: number, removed_at: string | null }} row
 * @param {Map<string, any>} documents  par identifiant et version
 * @param {Set<string>} reserved
 * @returns {Promise<PrivateConnector>}
 */
async function judgeConnector(row, documents, reserved) {
  const document = documents.get(`${row.id} ${row.version}`)
  if (document === undefined) throw new OrgImportRefusal('private_connectors : la version servie d’un connecteur manque au dossier')
  const { addressesOf, privateConnectorProblems } = await definitionCheck()
  const connector = document?.connector && typeof document.connector === 'object' ? document.connector : {}
  const hosts = [...new Set(addressesOf(connector).map((/** @type {[string, string]} */ [, address]) => hostOf(address)))]
  const removed = row.removed_at !== null && row.removed_at !== undefined
  const about = { namespace: plain(row.namespace), hosts, removed }
  if (removed) return { ...about, problems: [] }
  const found = (await privateConnectorProblems(document, reserved)).map((/** @type {{ code: string, path: string }} */ { code, path }) => plain(path ? `${code} (${path})` : code))
  // Un enregistrement range une définition sous le nom qu'elle porte.
  const elsewhere = connector.name === row.namespace ? [] : ['private_connector_namespace_mismatch (connector.name)']
  return { ...about, problems: [...elsewhere, ...found] }
}

/** Ce que l'aperçu retient des lignes, table par table. */
function noticing(/** @type {Map<string, { email: string }>} */ people) {
  const names = { teams: new Map(), accounts: new Map() }
  /** @type {Map<string, { who: string, level: keyof typeof LEVELS, on: { node?: string, account?: string }[] }>} */
  const rules = new Map()
  const connectors = /** @type {any[]} */ ([])
  const documents = new Map()
  let secondFactor = false
  const subject = (/** @type {any} */ row) => {
    if (row.subject_org) return 'toute l’organisation'
    if (row.subject_team_id) return `équipe « ${names.teams.get(row.subject_team_id)} »`
    return people.get(row.subject_user_id)?.email ?? ''
  }
  /** @type {Record<string, (row: any, line: string) => void>} */
  const see = {
    teams: (row) => names.teams.set(row.id, plain(row.name)),
    accounts: (row) => names.accounts.set(row.id, plain(row.label)),
    second_factor_orgs: () => (secondFactor = true),
    private_connectors: (row) => connectors.push(row),
    private_connector_versions: (row, line) => documents.set(`${row.private_connector_id} ${row.version}`, JSON.parse(line).document),
    access_rules: (row) => {
      if (!Object.hasOwn(LEVELS, row.level)) return
      const key = `${row.level} ${row.subject_org ? 'org' : (row.subject_team_id ?? row.subject_user_id)}`
      const rule = rules.get(key) ?? { who: subject(row), level: row.level, on: [] }
      rule.on.push(row.node_id ? { node: row.node_id } : { account: row.account_id })
      rules.set(key, rule)
    },
  }
  return { see, names, rules, connectors, documents, hasSecondFactor: () => secondFactor }
}

/** Les règles d'un sujet, ses contenus nommés : l'adresse d'une page, le libellé d'un compte. @returns {Right[]} */
function rightsOf(/** @type {ReturnType<typeof noticing>} */ { rules, names }, /** @type {{ row: any, loaded: Loaded }[]} */ nodes) {
  const paths = new Map(nodes.map(({ row, loaded }) => [row.id, plain(loaded.over.path ?? row.path)]))
  const order = Object.keys(LEVELS)
  return [...rules.values()]
    .sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level) || (a.who < b.who ? -1 : 1))
    .map(({ who, level, on }) => {
      const contents = on.map(({ node, account }) => (node ? String(paths.get(node)) : `compte « ${names.accounts.get(account)} »`)).sort()
      return { who, level, contents: contents.slice(0, SHOWN), more: Math.max(0, contents.length - SHOWN) }
    })
}

/** Chaque ligne du dossier, table par table, dans l'ordre de l'import. */
async function* everyLine(/** @type {import('./org-import-rows.mjs').Folder} */ folder) {
  for (const table of LOADED) for await (const page of folder.pages(tableFile(table.name))) for (const line of page) yield { table, line }
}

/**
 * Le passage à blanc : toutes les lignes, dans l'ordre de l'import. Un connecteur privé que l'enregistrement refuserait
 * est noté dans `loader.refused` : il arrive retiré.
 * @param {{ folder: import('./org-import-rows.mjs').Folder, loader: Loader, people: Map<string, { id: string, email: string }>, connectors: Set<string> }} context
 */
export async function previewRows({ folder, loader, people, connectors }) {
  const noticed = noticing(people)
  /** @type {{ row: any, loaded: Loaded }[]} */
  const nodes = []
  for await (const { table, line } of everyLine(folder)) {
    const { row, loaded } = loader.load(table, line)
    if (!loaded) continue
    noticed.see[table.name]?.(row, loaded.line)
    // Des pages, seule leur place se garde ici.
    if (table.name === 'nodes') nodes.push({ row: { id: row.id, parent_id: row.parent_id, path: row.path }, loaded: { line: '', over: { id: row.id } } })
  }
  arrangeNodes(nodes)
  const privateConnectors = []
  for (const row of noticed.connectors) {
    const judged = await judgeConnector(row, noticed.documents, connectors)
    if (judged.problems.length > 0) loader.refused.add(row.id)
    privateConnectors.push(judged)
  }
  return { rights: rightsOf(noticed, nodes), secondFactor: noticed.hasSecondFactor(), privateConnectors }
}

/** @param {Awaited<ReturnType<typeof previewRows>>} preview @returns {string[]} */
export function previewLines({ rights, secondFactor, privateConnectors }) {
  const some = (/** @type {string[]} */ items, /** @type {number} */ more) => `${items.join(', ')}${more > 0 ? ` et ${more} autre(s)` : ''}`
  return [
    rights.length > 0 ? '  droits que donnent les règles du dossier :' : '  droits : aucune règle de gestion ni d’écriture',
    ...rights.map(({ who, level, contents, more }) => `    ${who} : ${LEVELS[level]} sur ${some(contents, more)}`),
    `  second facteur : ${secondFactor ? 'exigé' : 'non exigé'}`,
    ...connectorLines(privateConnectors),
  ]
}

/** Les connecteurs privés du dossier : leur nom, leurs hôtes, et ce que leur contrôle a donné. */
export function connectorLines(/** @type {PrivateConnector[]} */ connectors) {
  return connectors.map(({ namespace, hosts, removed, problems }) => {
    const more = problems.length - SHOWN
    const state = removed ? 'retiré' : problems.length === 0 ? 'définition acceptée' : `définition refusée, il arrive retiré : ${problems.slice(0, SHOWN).join(', ')}${more > 0 ? ` et ${more} autre(s)` : ''}`
    return `  connecteur privé ${namespace} (${hosts.length > 0 ? hosts.join(', ') : 'aucun hôte'}) : ${state}`
  })
}
