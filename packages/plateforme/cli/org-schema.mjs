/**
 * La base que lit un export est celle que la carte décrit (`org-map.mjs`) : une table ou une colonne que personne n'a
 * rangée partirait en silence, ou manquerait sans être dite. Lu dans le catalogue de la base, avant tout contenu.
 */
import { EXPORTED, LEFT, OWN } from './org-map.mjs'
import { OrgExportRefusal } from './org-scope.mjs'
import { NOT_DELETED } from './org-tables.mjs'

/** @param {import('postgres').Sql} sql */
export async function checkSchema(sql) {
  const rows = await sql`
    select c.relname as name, array_agg(a.attname::text) as columns
      from pg_catalog.pg_class c join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
     where c.relnamespace = 'platform'::regnamespace and c.relkind in ('r', 'p') group by c.relname`
  const found = new Map(rows.map((row) => [row.name, new Set(row.columns)]))
  const placed = new Set([...EXPORTED.map((table) => table.name), ...Object.keys(LEFT), ...Object.keys(NOT_DELETED)])
  const problems = [
    ...[...found.keys()].filter((name) => !placed.has(name)).map((name) => `table inconnue ${name}`),
    ...[...placed].filter((name) => !found.has(name)).map((name) => `table absente ${name}`),
  ]
  for (const { name, columns, excluded } of [...EXPORTED, ...OWN]) {
    const real = found.get(name)
    if (!real) continue
    const known = new Set([...columns, ...Object.keys(excluded)])
    problems.push(...[...real].filter((column) => !known.has(column)).map((column) => `colonne inconnue ${name}.${column}`))
    problems.push(...[...known].filter((column) => !real.has(column)).map((column) => `colonne absente ${name}.${column}`))
  }
  if (problems.length > 0) {
    throw new OrgExportRefusal(`la base n'est pas celle que ce paquet connaît, rien n'est lu : ${problems.sort().slice(0, 10).join(', ')} ; mettez le paquet et la base à la même version`)
  }
}
