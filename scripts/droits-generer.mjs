#!/usr/bin/env node
/**
 * droits:generer — écrit `packages/plateforme/droits/platform.json`, la table des droits du paquet sur `platform`
 * (`packages/plateforme/cli/grants-table.mjs`), lue sur une base neuve migrée. Une migration qui change un droit, ou
 * qui s'ajoute, régénère le fichier dans sa pull request : `tests/integration/droits-du-paquet.test.ts` compare la base
 * de test au fichier, `tests/unit/droits-du-paquet.test.ts` sa dernière migration à celle du dépôt.
 *
 * Usage :
 *   pnpm droits:generer                   une base neuve `droits_<hasard>` sur le Postgres du poste (127.0.0.1:55432,
 *                                         démarré par `pnpm db:local`), préparée et migrée depuis `supabase/migrations/`
 *                                         comme celle de `pnpm verify`, lue, puis supprimée ;
 *   pnpm droits:generer --db-url <url>    la base donnée, neuve et migrée jusqu'à la dernière migration du dépôt
 *                                         (URL sans mot de passe, celui-ci dans PGPASSWORD).
 * Une base sans `supabase_auth_admin` (Postgres nu) ne dit rien de ses droits : la section `si_le_role_existe` du
 * fichier en place est gardée, et le script le dit. Pour la régénérer : une base où le rôle existe avant les
 * migrations (`create role supabase_auth_admin nologin noinherit`, comme `migrations/README.md` § « marquer la ligne
 * de base V1 appliquée »), jamais créé sur le Postgres partagé du poste. Code 1 sur une base en retard ou illisible.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import postgres from 'postgres'
import { adminDbUrl } from '../packages/plateforme/cli/admin-url.mjs'
import { derniereMigration, droitsDe, enJson, lireLesDroits, objetsDe, ROLES_CONDITIONNELS, tableDesDroits } from '../packages/plateforme/cli/grants-table.mjs'
import { sslOption } from '../packages/plateforme/cli/ssl-option.mjs'
import { connect, localUrls, migrateDatabase } from './lib/test-db-local.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const FICHIER = join(ROOT, 'packages/plateforme/droits/platform.json')
const print = (ligne) => console.log(ligne)

/** Lit la base de `url` : ses droits, et la plus récente des migrations de son historique (null sans historique). */
async function lire(url) {
  const sql = postgres(url, { max: 1, onnotice: () => {}, ...sslOption(url), connection: { application_name: 'oto-platform droits:generer' } })
  try {
    const droits = await lireLesDroits(sql)
    const [{ historique }] = await sql`select pg_catalog.to_regclass('supabase_migrations.schema_migrations') is not null as historique`
    const [derniere] = historique ? await sql`select version::text as version from supabase_migrations.schema_migrations order by version desc limit 1` : []
    return { ...droits, version: derniere?.version ?? null }
  } finally {
    await sql.end({ timeout: 5 })
  }
}

/** Crée une base neuve sur le Postgres du poste, la migre, la lit, puis la supprime. */
async function lireUneBaseNeuve() {
  const nom = `droits_${randomBytes(4).toString('hex')}`
  const serveur = connect(localUrls(ROOT, 'postgres').admin)
  try {
    await serveur.unsafe(`create database "${nom}"`)
  } finally {
    await serveur.end({ timeout: 5 })
  }
  try {
    print(`base ${nom} : créée, migrations en cours`)
    await migrateDatabase(ROOT, localUrls(ROOT, nom).admin, print)
    return await lire(localUrls(ROOT, nom).admin)
  } finally {
    const nettoyage = connect(localUrls(ROOT, 'postgres').admin)
    await nettoyage.unsafe(`drop database if exists "${nom}" with (force)`).finally(() => nettoyage.end({ timeout: 5 }))
    print(`base ${nom} : supprimée`)
  }
}

/** La section conditionnelle du fichier en place, gardée pour un rôle absent de la base lue. */
function sectionsGardees(absents) {
  if (!absents.length || !existsSync(FICHIER)) return {}
  const enPlace = JSON.parse(readFileSync(FICHIER, 'utf8')).si_le_role_existe ?? {}
  return Object.fromEntries(absents.filter((role) => role in enPlace).map((role) => [role, enPlace[role]]))
}

async function main() {
  const { values } = parseArgs({ options: { 'db-url': { type: 'string' } } })
  const derniere = derniereMigration(readdirSync(join(ROOT, 'packages/plateforme/migrations')))
  let lu
  if (values['db-url'] !== undefined) {
    const adresse = adminDbUrl({ flag: values['db-url'], env: {} })
    if ('problem' in adresse) throw new Error(adresse.problem)
    lu = await lire(adresse.url)
  } else {
    lu = await lireUneBaseNeuve()
  }
  if (lu.version !== null && lu.version !== derniere.slice(0, 14)) {
    throw new Error(`la base lue s'arrête à la migration ${lu.version}, le dépôt à ${derniere} : une base neuve et migrée est attendue`)
  }
  if (lu.version === null) print("base sans historique de migrations (supabase_migrations) : sa fraîcheur n'est pas contrôlée")
  const table = tableDesDroits(lu.lignes, { derniereMigration: derniere })
  const absents = ROLES_CONDITIONNELS.filter((role) => !lu.conditionnels.includes(role))
  const gardees = sectionsGardees(absents)
  table.si_le_role_existe = { ...table.si_le_role_existe, ...gardees }
  for (const role of absents) {
    print(`${role} absent de la base lue : ${role in gardees ? 'sa section du fichier en place est gardée' : 'aucune section'} (voir l'en-tête de ce script)`)
  }
  mkdirSync(dirname(FICHIER), { recursive: true })
  writeFileSync(FICHIER, enJson(table))
  const droits = droitsDe(table, { conditionnels: ROLES_CONDITIONNELS }).length
  print(`${relative(ROOT, FICHIER).replaceAll('\\', '/')} : ${droits} droit(s) sur ${objetsDe(table).length} objet(s), jusqu'à ${derniere}`)
}

try {
  await main()
} catch (erreur) {
  console.error(`droits:generer : ${erreur?.message ?? erreur}`)
  process.exitCode = 1
}
