/**
 * Les tables d'une organisation pour sa suppression (`administration-et-cellule.md` § Suppression d'une organisation),
 * tirées de la carte commune (`org-map.mjs`) : chaque table de `platform` qui tient l'organisation, par `org_id` (`id`
 * pour `orgs`) ou par sa ligne parente, avec ce que la suppression en fait ; les autres tables, avec la raison qui les
 * laisse. La suite `tests/integration/suppression-organisation.test.ts` confronte la carte au catalogue de la base et
 * sème une ligne dans chaque table : une table ajoutée à `platform` y échoue tant qu'elle n'est pas rangée.
 */
import { EXPORTED, LEFT } from './org-map.mjs'

/**
 * @typedef {object} OrgTable
 * @property {string} name
 * @property {{ table: string, column: string } | null} parent  rattachement d'une table sans `org_id`
 * @property {'deleted' | 'anonymized' | 'kept'} fate  supprimée (cascade depuis `orgs` ; `file_removals`, sans clé, par la
 *   commande), anonymisée et gardée, ou gardée telle quelle jusqu'à son terme (`OUTLIVING`)
 */

/**
 * Les tables dont les lignes restent après l'organisation. `admin_journal`, décision d'Alexis : la trace de l'équipe
 * plateforme reste, sans ce qui nomme le contenu de l'organisation. `terms_agreements` : la preuve des accords donnés
 * avant un branchement survit à l'organisation, cinq ans après le débranchement ; `account_share_proofs` : les partages d'un
 * compte supprimé, aussi longtemps que cette preuve.
 * @type {Record<string, 'anonymized' | 'kept'>}
 */
const OUTLIVING = { admin_journal: 'anonymized', terms_agreements: 'kept', account_share_proofs: 'kept' }

/** @type {OrgTable[]} */
export const ORG_TABLES = [...EXPORTED, ...Object.keys(LEFT).map((name) => ({ name, parent: null }))].map(({ name, parent }) => ({
  name,
  parent,
  fate: OUTLIVING[name] ?? 'deleted',
}))

/** Les tables de `platform` qui ne tiennent aucune organisation, et pourquoi la suppression les laisse. */
export const NOT_DELETED = {
  platform_staff: "l'équipe plateforme de la cellule, sans organisation",
  identities:
    "le lien d'une personne à son émetteur, sans organisation : une personne membre d'une autre organisation ou de l'équipe plateforme en a besoin ; l'oublier est forget_user",
  former_platform_staff: "qui a quitté l'équipe plateforme, sans organisation ; l'oublier est forget_user",
  staff_closed_connectors: "les connecteurs dont les comptes d'un client sont fermés à l'équipe plateforme, sans organisation",
  connectors: "la liste des connecteurs de l'hôte, sans organisation",
  confirmation_uses:
    "les jetons de confirmation déjà pris : des empreintes, un état et des dates, sans personne ni organisation, effacés après une heure",
  terms_texts: "le texte exact des versions acceptées avant un branchement, sans personne ni organisation",
  erasures:
    "la liste des effacements, identifiants techniques et dates seuls : elle garde celui de l'organisation supprimée, pour que la restauration d'une sauvegarde ne la fasse pas revenir",
  erasures_origin: "l'identifiant de la liste des effacements de la base, sans organisation",
  hosted_releases:
    "les identifiants chez le tiers libérés, en attente de suppression chez le tiers par l'hôte : ceux des comptes de l'organisation supprimée y entrent, et y restent jusqu'à leur suppression chez le tiers",
}

/**
 * Les lignes de l'organisation dans une table de la carte, en SQL : par `org_id` (`id` pour `orgs`), ou par les lignes
 * parentes de l'organisation. Chaque identifiant vient de la carte, jamais d'un argument.
 * @param {import('postgres').Sql} sql
 * @param {OrgTable} table
 * @param {string} orgId
 * @returns {import('postgres').PendingQuery<any>}  un fragment de `where`
 */
export function orgRowsWhere(sql, table, orgId) {
  if (table.parent) return sql`${sql(table.parent.column)} in (select "id" from ${sql(`platform.${table.parent.table}`)} where "org_id" = ${orgId})`
  return sql`${sql(table.name === 'orgs' ? 'id' : 'org_id')} = ${orgId}`
}

/**
 * Le nombre de lignes de l'organisation dans chaque table de la carte, en une requête.
 * @param {import('postgres').Sql} sql
 * @param {string} orgId
 * @returns {Promise<Record<string, number>>}
 */
export async function countOrgRows(sql, orgId) {
  const counts = ORG_TABLES.map(
    (table) => sql`(select count(*)::int from ${sql(`platform.${table.name}`)} where ${orgRowsWhere(sql, table, orgId)}) as ${sql(table.name)}`,
  )
  const [row] = await sql`select ${counts.reduce((list, count) => sql`${list}, ${count}`)}`
  return row
}
