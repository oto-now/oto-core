// Les lignes d'une organisation que l'export lit, table par table (`orgRowsSql`), à part de la carte
// (`org-transfer.mjs`, au plafond de lignes d'ESLint), qui les réexporte : par organisation, le filtre propre à une table
// (`only`, `present`), et les lignes d'un connecteur privé écartées (`notPrivate`).
import { TABLES } from './org-transfer.mjs'

/**
 * La clé interne d'un connecteur privé (`server/private-connectors/served.ts`, `PRIVATE_KEY`), en expression de Postgres.
 * Ses comptes et ses activations ne s'exportent pas (`notPrivate`) : sur l'hôte cible, la définition réenregistrée tire
 * une autre clé, que ces lignes ne retrouveraient jamais, et un nom absent de `platform.connectors` y est refusé
 * (`23503`). Le transfert d'une organisation qui a des connecteurs privés reste à concevoir.
 */
export const PRIVATE_CONNECTOR_KEY = '^custom_[0-9a-f]{8}$'

/**
 * Le filtre des lignes d'un connecteur privé (`notPrivate`) : par la clé du connecteur, ou par le compte, un compte nul
 * gardé.
 * @param {import('postgres').Sql} sql
 * @param {import('./org-transfer.mjs').TableSpec} spec
 */
function notPrivateSql(sql, spec) {
  if (spec.notPrivate === 'connector') return sql` and connector !~ ${PRIVATE_CONNECTOR_KEY}`
  if (spec.notPrivate !== 'account_id') return sql``
  return sql` and not exists (select 1 from platform.accounts a where a.id = account_id and a.connector ~ ${PRIVATE_CONNECTOR_KEY})`
}

/**
 * Les lignes d'une organisation dans une table de la carte, en SQL, sur la connexion d'administration
 * (E01-S10, AC-f4) : par `org_id` (`id` pour `orgs`) ; pour une table rattachée à son parent, par les
 * lignes parentes de l'organisation, lues dans la même requête. La colonne qui rattache une table à son
 * organisation ne se lit qu'ici (E01-S08, M15b-1). L'export le lit (`scripts/org-export.mjs`), avec le
 * test qui compte les lignes de la carte (`tests/integration/org-transfer.test.ts`) ; sa forme PostgREST,
 * `orgRows`, est partie avec la face PostgREST du test d'isolation (E01-S10 f2, M47). Chaque identifiant
 * vient de la carte, jamais du fichier ni d'un argument.
 * @param {import('postgres').Sql} sql  connexion d'administration
 * @param {import('./org-transfer.mjs').TableSpec} spec
 * @param {string} orgId
 * @returns {import('postgres').PendingQuery<any>}  un fragment de `where`
 */
export function orgRowsSql(sql, spec, orgId) {
  // E10-S02 (AC-e4) : le filtre propre à une table (`only`), lu par l'export et par le compte d'AC1.
  const kept = sql`${spec.only ? sql` and ${sql(spec.only.column)} = ${spec.only.value}` : sql``}${spec.present ? sql` and ${sql(spec.present)} is not null` : sql``}${notPrivateSql(sql, spec)}`
  if (!spec.parent) return sql`${sql(spec.name === 'orgs' ? 'id' : 'org_id')} = ${orgId}${kept}`
  const parent = TABLES.find((candidate) => candidate.name === spec.parent?.table)
  if (!parent) throw new Error(`Table parente absente de la carte : ${spec.parent.table}.`)
  return sql`${sql(spec.parent.column)} in (select "id" from ${sql(`platform.${parent.name}`)} where ${orgRowsSql(sql, parent, orgId)})${kept}`
}
