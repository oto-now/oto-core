#!/usr/bin/env node
/**
 * reunir-migrations — avant le tag `vX.Y.Z`, réunit les migrations ajoutées depuis le tag précédent en un seul
 * `<horodatage>_vX_Y_Z.sql` (database-patterns.md § Règles, fiche D124), mentions de retrait recopiées dans son en-tête
 * (`scripts/lib/reunion-des-migrations.mjs`).
 *
 * Usage : `node scripts/reunir-migrations.mjs --version X.Y.Z --horodatage AAAAMMJJHHMMSS <fichier.sql> …`, chaque
 * fichier nommé dans `packages/plateforme/migrations`. Écrit le fichier réuni dans `packages/plateforme/migrations` et
 * sa copie dans `supabase/migrations`, retire les parties des deux dossiers, puis contrôle les migrations du paquet
 * (`oto-platform migrations check`, fichier réuni compris). Refuse, sans rien écrire, une partie dont la copie de `supabase/migrations`
 * diffère. La table des droits du paquet (`packages/plateforme/droits/platform.json`) prend pour `derniere_migration` le
 * fichier réuni : la réunion ne change aucun droit, seulement le nom de la dernière migration.
 *
 * Les notes (`packages/plateforme/migrations/notes/`) ne sont pas touchées : celle du fichier réuni s'écrit à la main, d'après
 * celles des parties, que le script nomme. Son contrôle final ne lit donc que le SQL ; `pnpm check:migrations` refuse
 * jusqu'à ce que la note soit écrite et celles des parties retirées.
 */
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { derniereMigration, enJson } from '../packages/plateforme/cli/grants-table.mjs'
import { run } from '../packages/plateforme/cli/index.mjs'
import { sqlFiles } from '../packages/plateforme/cli/migrations-sync.mjs'
import { reunirMigrations } from './lib/reunion-des-migrations.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PACKAGE = join(ROOT, 'packages/plateforme/migrations')
const HOST = join(ROOT, 'supabase/migrations')
const DROITS = join(ROOT, 'packages/plateforme/droits/platform.json')

const { values, positionals } = parseArgs({
  options: { version: { type: 'string' }, horodatage: { type: 'string' } },
  allowPositionals: true,
})
if (!values.version || !/^\d{14}$/.test(values.horodatage ?? '') || !positionals.length) {
  console.error('Usage : node scripts/reunir-migrations.mjs --version X.Y.Z --horodatage AAAAMMJJHHMMSS <fichier.sql> …')
  process.exit(2)
}
const parts = positionals.map((name) => {
  const file = join(PACKAGE, name)
  if (!existsSync(file)) throw new Error(`${name} : absent de packages/plateforme/migrations`)
  const sql = readFileSync(file, 'utf8')
  const copy = join(HOST, name)
  if (existsSync(copy) && readFileSync(copy, 'utf8') !== sql) throw new Error(`${name} : la copie de supabase/migrations diffère`)
  return { name, sql }
})
const merged = reunirMigrations({ version: values.version, parts })
const name = `${values.horodatage}_v${values.version.replaceAll('.', '_')}.sql`
for (const dir of [PACKAGE, HOST]) {
  writeFileSync(join(dir, name), merged)
  for (const part of parts) rmSync(join(dir, part.name), { force: true })
}
console.log(`${name} : ${parts.length} migration(s) réunie(s)`)
if (existsSync(DROITS)) {
  const droits = JSON.parse(readFileSync(DROITS, 'utf8'))
  droits.derniere_migration = derniereMigration(readdirSync(PACKAGE))
  writeFileSync(DROITS, enJson(droits))
  console.log(`packages/plateforme/droits/platform.json : derniere_migration ${droits.derniere_migration}`)
}
process.exitCode = await run(['migrations', 'check', ...sqlFiles(PACKAGE).flatMap((file) => ['--file', join(PACKAGE, file)])])
const noteDe = (fichier) => `packages/plateforme/migrations/notes/${fichier.replace(/\.sql$/, '.md')}`
console.log(`Reste à faire : écrire ${noteDe(name)}, d'après ces notes, à retirer ensuite :\n${parts.map((part) => noteDe(part.name)).join('\n')}`)
