/**
 * Ce qu'un export lit (`org-export.mjs`) : les pages et les comptes dont le contenu part, jugés sur leur propriétaire
 * EFFECTIF, puis les lignes de chaque table qui les suivent. Le propriétaire se calcule ici, par un SQL propre à la
 * commande : `platform.node_owner` filtre par les organisations de l'appelant et ne rend rien sur une connexion
 * d'administration, ce qui ferait passer le Privé pour du partagé.
 */
import { exportedAddresses } from './org-addresses.mjs'
import { EXPORTED, GROUPED, ONLY, OWN } from './org-map.mjs'
import { ownColumns, ownRows } from './org-own.mjs'
import { orgRowsWhere } from './org-tables.mjs'

/** Niveaux remontés au plus : un arbre plus profond, ou une boucle, laisse le nœud sans propriétaire, et arrête l'export. */
const MAX_DEPTH = 200

/** Un refus dit à l'opérateur. */
export class OrgExportRefusal extends Error {}

/**
 * @typedef {import('postgres').Sql} Sql
 * @typedef {{ org: string, nodes: string[], accounts: string[], person: string | null, member?: boolean, addresses: Record<string, string>, known: string[], read?: Record<string, string> }} Scope
 *   les pages et les comptes dont le contenu part, la personne d'un espace privé, les pages dont l'adresse change dans
 *   l'export (`org-addresses.mjs`), et celles dont le nom peut se dire ; `member` : la personne est encore membre ;
 *   `read` : ce qu'elle lit encore parmi ses favoris et les fils que son assistant a reçus (`readBy`)
 * @typedef {import('./org-map.mjs').ExportedTable} ExportedTable
 */

/**
 * Le propriétaire effectif de chaque page : le sien, ou celui de l'ancêtre le plus proche qui en porte un.
 * @param {Sql} sql
 * @param {string} org
 * @returns {Promise<{ id: string, parent_id: string | null, path: string, owner: string | null, person: string | null }[]>}
 */
export function effectiveOwners(sql, org) {
  return sql`
    with recursive climb as (
      select n.id, n.parent_id, n.owner_kind, n.owner_user_id, 0 as hops from platform.nodes n where n.org_id = ${org}
      union all
      select c.id, p.parent_id, p.owner_kind, p.owner_user_id, c.hops + 1
        from climb c join platform.nodes p on p.id = c.parent_id and p.org_id = ${org}
       where c.owner_kind is null and c.hops < ${MAX_DEPTH}
    )
    select n.id, n.parent_id, n.path, c.owner_kind as owner, c.owner_user_id as person
      from platform.nodes n left join climb c on c.id = n.id and c.owner_kind is not null
     where n.org_id = ${org}`
}

/** Les tables dont une personne reçoit ses propres lignes, qui ne suivent aucun contenu. */
const OWN_LINES = ['feedback', 'journal', ...OWN.map((table) => table.name)]

/** À qui est un contenu : `null` pour l'organisation ou une équipe, une personne pour le Privé ; sinon, l'export s'arrête. */
function personOf(/** @type {{ owner: string | null, person: string | null }} */ { owner, person }, /** @type {string} */ what) {
  if (owner === 'org' || owner === 'team') return null
  if (owner === 'user' && person) return person
  throw new OrgExportRefusal(`le propriétaire d'${what} ne se calcule pas : rien n'est exporté, son contenu pourrait être privé`)
}

/**
 * Le partage d'une organisation : ce qui est à elle ou à ses équipes, et le Privé de chaque personne.
 * @param {Sql} sql
 * @param {string} org
 * @returns {Promise<{ shared: Scope, spaces: Map<string, Scope>, left: { nodes: number, accounts: number } }>}
 */
export async function splitScopes(sql, org) {
  const owned = {
    nodes: { what: 'une page', rows: await effectiveOwners(sql, org) },
    accounts: { what: 'un compte', rows: await sql`select id, owner_kind as owner, owner_user_id as person from platform.accounts where org_id = ${org}` },
  }
  const empty = (/** @type {string | null} */ person = null) => ({ org, person, nodes: /** @type {string[]} */ ([]), accounts: /** @type {string[]} */ ([]), addresses: {}, known: /** @type {string[]} */ ([]) })
  const shared = empty()
  const spaces = new Map()
  const people = { nodes: new Set(), accounts: 0 }
  for (const kind of /** @type {const} */ (['nodes', 'accounts'])) {
    for (const row of owned[kind].rows) {
      const person = personOf(/** @type {any} */ (row), owned[kind].what)
      if (person && !spaces.has(person)) spaces.set(person, empty(person))
      const scope = person ? spaces.get(person) : shared
      scope[kind].push(row.id)
      if (person && kind === 'nodes') people.nodes.add(person)
      if (person && kind === 'accounts') people.accounts += 1
    }
  }
  // Une personne connaît les dossiers partagés au-dessus de ses pages, jamais le dossier privé d'une autre.
  for (const scope of [shared, ...spaces.values()]) {
    scope.known = scope === shared ? shared.nodes : [...shared.nodes, ...scope.nodes]
    scope.addresses = exportedAddresses(owned.nodes.rows, new Set(scope.known))
  }
  return { shared, spaces, left: { nodes: people.nodes.size, accounts: people.accounts } }
}

/** La condition d'une colonne suivie : son contenu part. */
function followed(/** @type {Sql} */ sql, /** @type {string} */ column, /** @type {string} */ kind, /** @type {Scope} */ scope) {
  const at = sql`t.${sql(column)}`
  if (kind === 'nodes') return sql`${at} = any(${scope.nodes}::uuid[])`
  if (kind === 'accounts') return sql`${at} = any(${scope.accounts}::uuid[])`
  // Un fichier que sa table laisse (`ONLY`) ne se désigne pas non plus.
  const only = ONLY[kind]
  return sql`${at} in (select f.id from ${sql(`platform.${kind}`)} f where f.node_id = any(${scope.nodes}::uuid[]) ${only ? sql`and f.${sql(only.column)} = ${only.value}` : sql``})`
}

/** Assez de personnes différentes dans chaque total pour qu'aucune ne s'y reconnaisse (`GROUPED`). */
function enoughPeople(/** @type {Sql} */ sql, /** @type {ExportedTable} */ table, /** @type {Scope} */ scope) {
  const { by, atLeast } = GROUPED[table.name]
  const group = (/** @type {string} */ from) => by.map((column) => sql`${sql(from)}.${sql(column)}`).reduce((list, one) => sql`${list}, ${one}`)
  return sql`and (${group('t')}) in (
    select ${group('v')} from ${sql(`platform.${table.name}`)} v where v.org_id = ${scope.org}
     group by ${group('v')} having count(distinct v.user_id) >= ${atLeast})`
}

/** Une ligne du journal qui n'est pas « commencé » (`server/journal-marks.ts`). */
const finished = (/** @type {Sql} */ sql, /** @type {string} */ line) => sql`${sql(line)}.method !~ ':started$'`

/** L'adresse d'une page dans l'export. `id`, `path` : ses colonnes. */
const addressOf = (/** @type {Sql} */ sql, /** @type {Scope} */ scope, /** @type {any} */ id, /** @type {any} */ path) => sql`coalesce(${sql.json(scope.addresses)}::jsonb ->> ${id}::text, ${path})`

/**
 * Ce que trois tables demandent de plus. Un geste a deux lignes au journal, « commencé » puis son issue, reliées par un
 * repère : la première ne part que si rien ne l'achève, comme à l'écran « Usage » (`isShownLine`). Un lien mène quelque part, et une seule fois par bloc : celui d'une
 * adresse ancienne et celui de la nouvelle donnent la même ligne. Une ancienne adresse ne nomme que des dossiers dont
 * l'adresse entière se dit, et la page par son nom d'aujourd'hui : rien d'autre ne dit si elle était alors privée.
 * @type {Record<string, (sql: Sql, scope: Scope) => any>}
 */
const NARROWED = {
  journal: (sql) => sql`and (${finished(sql, 't')} or t.args ? '_started' and t.args ->> '_started' not in (
      select f.args ->> '_started' from platform.journal f where ${finished(sql, 'f')} and f.args ? '_started'))`,
  links: (sql) => sql`and t.target_node_id is not null and not exists (
      select 1 from platform.links o where o.source_block_id = t.source_block_id and o.target_node_id = t.target_node_id
         and o.target_key is not distinct from t.target_key and o.id < t.id)`,
  node_aliases: (sql, scope) => sql`and exists (
      select 1 from platform.nodes n where n.id = t.node_id
         and regexp_replace(n.path, '^.*/', '') = regexp_replace(t.old_path, '^.*/', ''))
    and (t.old_path !~ '/' or exists (
      select 1 from platform.nodes p where p.org_id = t.org_id and p.path = regexp_replace(t.old_path, '/[^/]*$', '')
         and p.id = any(${scope.known}::uuid[]) and not ${sql.json(scope.addresses)}::jsonb ? p.id::text))`,
}

/**
 * Les lignes d'une table qui partent. Une ligne qui suit un contenu part si chaque contenu qu'elle désigne part, et si
 * elle en désigne un : sans aucun, rien ne dit à qui elle est. Des retours et du journal, une personne n'a que ses lignes.
 * @param {Sql} sql
 * @param {ExportedTable} table
 * @param {Scope} scope
 */
export function rowsWhere(sql, table, scope) {
  const follows = Object.entries(table.follows)
  const only = ONLY[table.name]
  const kept = follows.map(([column, kind]) => sql`(t.${sql(column)} is null or ${followed(sql, column, kind, scope)})`)
  const some = follows.map(([column]) => sql`t.${sql(column)} is not null`)
  return sql`
    ${orgRowsWhere(sql, /** @type {any} */ (table), scope.org)}
    ${only ? sql`and t.${sql(only.column)} = ${only.value}` : sql``}
    ${NARROWED[table.name]?.(sql, scope) ?? sql``}
    ${OWN.includes(table) ? ownRows(sql, table, scope.read) : sql``}
    ${table.name in GROUPED ? enoughPeople(sql, table, scope) : sql``}
    ${OWN_LINES.includes(table.name) && scope.person ? sql`and t.user_id = ${scope.person}` : sql``}
    ${kept.length > 0 ? sql`and ${kept.reduce((all, one) => sql`${all} and ${one}`)} and (${some.reduce((all, one) => sql`${all} or ${one}`)})` : sql``}`
}

/**
 * Les colonnes jugées du journal. `tool` et `called` (la fonction appelée) : un nom que le serveur connaît, et un appel
 * servi et achevé le prouve, comme `existingFunctions` ; un texte saisi à la place d'un nom n'a jamais été servi. `target` : ne reste
 * que si elle désignait, à la date de la ligne, une page exportée et elle seule (son adresse, ou une ancienne), sous
 * l'adresse que l'export lui donne ; une phrase cherchée, une page privée ou effacée n'y est pas. `is_error` : vide pour un
 * appel dont la fin n'est pas connue.
 * @param {Sql} sql
 * @param {Scope} scope
 */
function journalColumns(sql, scope) {
  return {
    is_error: sql`(case when ${finished(sql, 't')} then t.is_error end)`,
    target: sql`(select ${addressOf(sql, scope, sql`held.id`, sql`held.path`)} from (
        select min(a.id::text) as id, min(a.path) as path, min(a.since) as since, count(*) as holders, bool_and(a.id = any(${scope.nodes}::uuid[])) as kept
          from (select n.id, n.path, coalesce((select max(m.created_at) from platform.node_aliases m where m.node_id = n.id), n.created_at) as since
                  from platform.nodes n where n.org_id = ${scope.org} and n.path = t.target
                union all
                select o.node_id, m.path, o.created_at from platform.node_aliases o join platform.nodes m on m.id = o.node_id where o.org_id = ${scope.org} and o.old_path = t.target) a
      ) held where held.holders = 1 and held.kept and t.ts >= held.since)`,
    tool: sql`(case when t.tool in (select j.tool from platform.journal j where j.org_id = ${scope.org} and not j.is_error and ${finished(sql, 'j')}) then t.tool end)`,
    called: sql`(case when t.tool ~ '(^|_)(call|read|write)$' and t.target in (
        select j.target from platform.journal j
         where j.org_id = ${scope.org} and not j.is_error and ${finished(sql, 'j')} and j.tool ~ '(^|_)call$' and j.target ~ '^[a-z0-9_]+[.][a-z0-9_.]+$'
      ) then t.target end)`,
    ...(scope.person ? { args: ownRequest(sql, scope) } : {}),
  }
}

/**
 * Ce qu'une personne a demandé, dans son archive seulement : les arguments de ses propres lignes, que l'écran
 * « Usage » lui montre tant qu'elle est membre ; ici, sur toute la durée gardée. Partie, elle ne lit plus rien de
 * l'organisation : ses lignes restent, sans eux. Un appel que le serveur de l'hôte a fait en son nom (`callFunction`) garde
 * sa ligne, sans eux : elle ne l'a pas écrit et l'écran ne le montre pas. Sans ce que le serveur ajoute à une ligne (clés
 * `_…` : l'effet, le prêteur du compte, le coût), ni le code de la conversation, ni la phrase de `context` et les mots de
 * `find`, qu'une ancienne ligne porte encore et que l'écran tait (`withoutRequest`), ni le début d'une demande coupée.
 * `org-write.mjs` y rejoue le masquage du serveur (`secret-args.mjs`).
 */
function ownRequest(/** @type {Sql} */ sql, /** @type {Scope} */ scope) {
  if (!scope.member) return sql`null::jsonb`
  const request = sql`(case substring(t.tool from '(?:^|_)(context|find)$') when 'context' then 'phrase' when 'find' then 'query' end)`
  return sql`(case when jsonb_typeof(t.args) = 'object' and not (t.tool = 'call' and t.method in ('api', 'api:started')) then (
      select coalesce(jsonb_object_agg(a.key, a.value), '{}'::jsonb) from jsonb_each(t.args) a
       where case when t.args ? '_truncated' then a.key = '_truncated' else (a.key !~ '^_' or a.key = '_withheld') and a.key <> 'ctx' and a.key is distinct from ${request} end) end)`
}

/**
 * Une provenance sans le code de la conversation (`ctx`) ni le logiciel employé (`host`), que l'écran ne montre pas ou
 * qui disent l'appareil d'une personne : à plat pour un bloc, colonne par colonne pour une ligne de tableau. Une colonne
 * nommée `ctx` ou `host` reste : sa valeur est un objet, jamais un texte.
 */
const provenanceOf = (/** @type {Sql} */ sql, /** @type {any} */ value) => sql`(
  select coalesce(jsonb_object_agg(p.key, case when jsonb_typeof(p.value) = 'object' then p.value - 'ctx' - 'host' else p.value end), '{}'::jsonb)
    from jsonb_each(${value}) p where p.key not in ('ctx', 'host') or jsonb_typeof(p.value) = 'object')`

/** Les blocs recopiés par une version, chacun avec sa provenance ainsi réduite. */
const versionBlocks = (/** @type {Sql} */ sql) => sql`(
  select coalesce(jsonb_agg(case when jsonb_typeof(b.value -> 'provenance') = 'object'
           then jsonb_set(b.value, '{provenance}', ${provenanceOf(sql, sql`b.value -> 'provenance'`)}) else b.value end order by b.rank), '[]'::jsonb)
    from jsonb_array_elements(t.blocks) with ordinality as b(value, rank))`

/** Les colonnes que l'export ne rend pas telles quelles, table par table. @type {Record<string, (sql: Sql, scope: Scope) => Record<string, any>>} */
const JUDGED = {
  journal: journalColumns,
  usage_ledger: (sql) => ({ quantity: settledQuantity(sql) }),
  blocks: (sql) => ({ provenance: provenanceOf(sql, sql`t.provenance`) }),
  // Un rang sauté dirait qu'une source a été laissée.
  citations: (sql) => ({ position: sql`(row_number() over (partition by t.node_id, t.state order by t.position))` }),
  node_versions: (sql) => ({ blocks: versionBlocks(sql) }),
}

/** La quantité d'un appel en cours est la réserve que l'instance a prise, pas une consommation : elle n'est pas dite. */
const settledQuantity = (/** @type {Sql} */ sql) => sql`(case when t.state = 'settled' then t.quantity end)`

/** Une table dont seul un total part (`GROUPED`) : une ligne par groupe, sans rien de ce qui a été additionné. */
function groupedLines(/** @type {Sql} */ sql, /** @type {ExportedTable} */ table, /** @type {Scope} */ scope) {
  const { by, sum } = GROUPED[table.name]
  const group = by.map((column) => sql`t.${sql(column)}`).reduce((list, one) => sql`${list}, ${one}`)
  return sql`
    select to_json(r)::text as line
      from (select ${group}, sum(t.${sql(sum)}) as ${sql(sum)} from ${sql(`platform.${table.name}`)} t
             where ${rowsWhere(sql, table, scope)} group by ${group} order by ${group}) r`
}

/**
 * La lecture d'une table : une ligne JSON par enregistrement, écrite par la base (dates et nombres sans perte), dans
 * l'ordre de sa clé.
 * @param {Sql} sql
 * @param {ExportedTable} table
 * @param {Scope} scope
 * @returns {import('postgres').PendingQuery<{ line: string }[]>}
 */
export function tableLines(sql, table, scope) {
  if (table.name in GROUPED) return groupedLines(sql, table, scope)
  const judged = OWN.includes(table) ? ownColumns(sql, table, scope.read) : (JUDGED[table.name]?.(sql, scope) ?? {})
  const values = table.columns.map((column) => {
    if (table.name === 'nodes' && column === 'path') return sql`${addressOf(sql, scope, sql`t.id`, sql`t.path`)} as path`
    if (column === 'target_path') return sql`${addressOf(sql, scope, sql`t.target_node_id`, sql`(select n.path from platform.nodes n where n.id = t.target_node_id)`)} as target_path`
    if (column in judged) return sql`${/** @type {any} */ (judged)[column]} as ${sql(column)}`
    if (table.cut.includes(column)) return sql`case when t.${sql(column)} = any(${scope[table.refs[column] === 'accounts' ? 'accounts' : 'nodes']}::uuid[]) then t.${sql(column)} end as ${sql(column)}`
    return sql`t.${sql(column)}`
  })
  // Écrites en plus des colonnes de la table : la fonction appelée, et, dans l'archive d'une personne, sa demande, l'adresse et le titre d'un contenu (`OWN`).
  for (const added of ['called', 'args', 'path', 'title']) if (added in judged) values.push(sql`${/** @type {any} */ (judged)[added]} as ${sql(added)}`)
  const order = [...(table.columns.includes('ts') ? ['ts'] : []), ...table.key].map((column) => sql`t.${sql(column)}`)
  return sql`
    select to_json(r)::text as line
      from (select ${values.reduce((list, one) => sql`${list}, ${one}`)} from ${sql(`platform.${table.name}`)} t
             where ${rowsWhere(sql, table, scope)} order by ${order.reduce((list, one) => sql`${list}, ${one}`)}) r`
}

/**
 * Le nombre de lignes de chaque table qui partent.
 * @param {Sql} sql
 * @param {ExportedTable[]} tables
 * @param {Scope} scope
 * @returns {Promise<Record<string, number>>}
 */
export async function countLines(sql, tables, scope) {
  const counts = {}
  for (const table of tables) {
    const counted = GROUPED[table.name] ? sql`count(distinct (${GROUPED[table.name].by.map((column) => sql`t.${sql(column)}`).reduce((list, one) => sql`${list}, ${one}`)}))` : sql`count(*)`
    const [row] = await sql`select ${counted}::int as count from ${sql(`platform.${table.name}`)} t where ${rowsWhere(sql, table, scope)}`
    counts[table.name] = row.count
  }
  return counts
}

/** Les tables d'un dossier privé : celles qui suivent un contenu, sans les consultations, puis les retours, le journal et les tables propres à sa personne. */
export const PRIVATE_TABLES = [...EXPORTED.filter((table) => OWN_LINES.includes(table.name) || (Object.keys(table.follows).length > 0 && !(table.name in GROUPED))), ...OWN]

/**
 * Les tables du dossier de l'organisation. Les retours n'y sont que si l'organisation les montre à ses administrateurs
 * (`orgs.flags.feedback_visible`) : sinon, eux-mêmes ne les lisent pas, et seul leur nombre se dit.
 * @param {{ flags: any }} org
 */
export function organisationTables(org) {
  return org.flags?.feedback_visible === true ? EXPORTED : EXPORTED.filter((table) => table.name !== 'feedback')
}
