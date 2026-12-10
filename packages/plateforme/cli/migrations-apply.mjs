/**
 * migrations apply — applique les migrations du paquet à une base, sans la CLI Supabase (ADR-006 § 4 ;
 * `docs/conception/moteur-hors-next.md`).
 *
 * Ce que ça empêche : qu'un hôte sans la CLI Supabase (serveur Node, Postgres managé) doive écrire son propre lanceur, ou
 * appliquer les fichiers à la main, sans historique ni garde contre un second passage.
 *
 * L'historique est celui que tient la CLI Supabase, `supabase_migrations.schema_migrations` (version, nom, instructions) :
 * un hôte qui a déjà appliqué les migrations par `supabase db push` ne rejoue rien, `platform.applied_migrations()` et
 * `admin_cell` lisent ce que cette commande écrit, et l'hôte peut passer d'un lanceur à l'autre. La table est créée si
 * elle manque, dans la forme de la CLI. Les versions de l'hôte (ses propres migrations) y restent, ignorées.
 *
 * Une seule connexion : la bibliothèque que charge la première migration (`pg_trgm`) sert aux suivantes, comme sous la
 * CLI. Chaque fichier en attente, dans l'ordre de son nom, part dans sa transaction avec sa ligne d'historique : un échec
 * l'annule entièrement, ceux d'avant restent appliqués, et un nouveau passage reprend au fichier en échec. Entre deux
 * fichiers, `reset all` : un `set` d'un fichier ne passe pas au suivant. Un verrou consultatif refuse un second lanceur
 * pendant le premier. Une base qui porte déjà le schéma `platform` sans aucune version du paquet dans l'historique
 * (migrations appliquées sous d'autres noms, ou à la main) est refusée : rejouer la ligne de base n'y a pas de sens, et
 * l'adoption d'un tel historique reste une décision de l'hôte.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postgres from 'postgres'
import { mask, urlPassword } from './masking.mjs'
import { clean, splitStatements } from './migrations-check.mjs'
import { sqlFiles } from './migrations-sync.mjs'
import { sslOption } from './ssl-option.mjs'

/** L'historique dans la forme que lui donne la CLI Supabase ; rien n'est changé à une table déjà là. */
export const HISTORY_DDL = [
  'create schema if not exists supabase_migrations',
  'create table if not exists supabase_migrations.schema_migrations (version text not null primary key)',
  'alter table supabase_migrations.schema_migrations add column if not exists statements text[]',
  'alter table supabase_migrations.schema_migrations add column if not exists name text',
]

/** Le verrou consultatif du lanceur : une clé fixe, tirée de son nom. */
export const LOCK = "select pg_catalog.pg_try_advisory_lock(pg_catalog.hashtext('oto-platform migrations apply')) as locked"
const UNLOCK = "select pg_catalog.pg_advisory_unlock(pg_catalog.hashtext('oto-platform migrations apply'))"

/** Version et nom d'un fichier de migration, comme les lit la CLI Supabase : `<chiffres>_<nom>.sql`. */
const MIGRATION_FILE = /^(\d+)_(.*)\.sql$/

/**
 * Les fichiers à appliquer, dans l'ordre : ceux dont la version manque à l'historique. Refus nommé (`problem`) d'un
 * fichier sans version, d'une version portée par deux fichiers, ou d'une base qui porte `platform` sans aucune version
 * du paquet dans l'historique.
 * @param {{ files: string[], applied: Iterable<string>, platformExists: boolean }} state
 * @returns {{ pending: { file: string, version: string, name: string }[], present: number } | { problem: string }}
 */
export function applyPlan({ files, applied, platformExists }) {
  const done = new Set(applied)
  const migrations = []
  const seen = new Map()
  for (const file of [...files].sort()) {
    const match = MIGRATION_FILE.exec(file)
    if (!match) return { problem: `${file} : nom sans version (<horodatage>_<nom>.sql attendu)` }
    const [, version, name] = match
    if (seen.has(version)) return { problem: `${seen.get(version)} et ${file} portent la même version ${version}` }
    seen.set(version, file)
    migrations.push({ file, version, name })
  }
  const present = migrations.filter(({ version }) => done.has(version)).length
  if (platformExists && present === 0 && migrations.length > 0) {
    return {
      problem:
        "le schéma platform existe déjà, mais l'historique supabase_migrations.schema_migrations ne porte aucune version du paquet " +
        '(migrations appliquées sous d\'autres noms, ou à la main) : rien n\'est appliqué, l\'historique est à reprendre à la main',
    }
  }
  return { pending: migrations.filter(({ version }) => !done.has(version)), present }
}

/** Les instructions d'un fichier, sans commentaire seul ni point-virgule, comme la CLI les garde dans l'historique. */
export function statementsOf(text) {
  const { text: cleaned, dollarRanges } = clean(text)
  return splitStatements(cleaned, dollarRanges)
    .map(({ offset, body }) => text.slice(offset, offset + body.length).trim())
    .filter((statement) => clean(statement).text.trim() !== '')
}

/**
 * Applique les migrations de `from` (les fichiers `.sql`). `connect` : le client postgres.js (remplacé par les tests).
 * Rend le code de sortie : 0 base à jour, 1 refus ou échec (message sur `printError`).
 * @param {{ dbUrl: string, from: string, print: (line: string) => void, printError: (line: string) => void,
 *   connect?: typeof postgres }} options
 */
export async function applyMigrations({ dbUrl, from, print, printError, connect = postgres }) {
  const secrets = [urlPassword(dbUrl)]
  const say = (line) => print(mask(line, secrets))
  const sql = connect(dbUrl, {
    max: 1,
    ...sslOption(dbUrl),
    onnotice: () => {},
    connection: { application_name: 'oto-platform migrations apply' },
  })
  let current = null
  try {
    const [{ locked }] = await sql.unsafe(LOCK)
    if (!locked) {
      printError('migrations apply : une autre application des migrations tient la base ; rien n\'est appliqué')
      return 1
    }
    await sql.begin(async (tx) => {
      for (const statement of HISTORY_DDL) await tx.unsafe(statement)
    })
    const applied = (await sql.unsafe('select version from supabase_migrations.schema_migrations')).map((row) => String(row.version))
    const [{ platform }] = await sql.unsafe("select pg_catalog.to_regnamespace('platform') is not null as platform")
    const plan = applyPlan({ files: sqlFiles(from), applied, platformExists: platform })
    if ('problem' in plan) {
      printError(`migrations apply : ${plan.problem}`)
      return 1
    }
    for (const migration of plan.pending) {
      current = migration.file
      const text = readFileSync(join(from, migration.file), 'utf8')
      await sql.unsafe('reset all')
      await sql.begin(async (tx) => {
        await tx.unsafe(text).simple()
        await tx.unsafe('insert into supabase_migrations.schema_migrations (version, name, statements) values ($1, $2, $3)', [
          migration.version,
          migration.name,
          statementsOf(text),
        ])
      })
      say(`appliquée  ${migration.file}`)
    }
    current = null
    say(`migrations apply : ${plan.pending.length} appliquée(s), ${plan.present} déjà présente(s).`)
    return 0
  } catch (error) {
    const message = `${error?.message ?? error}`
    const where = current ? `${current} annulée : ` : ''
    // Un Postgres sans TLS coupe la poignée de main, dans un message qui ne dit pas quoi faire.
    const hint = sslOption(dbUrl).ssl && /\b(TLS|SSL)\b/.test(message) ? ' (TLS exigé : ?sslmode=disable dans l\'URL pour un Postgres sans TLS)' : ''
    printError(mask(`migrations apply : ${where}${message}${hint}`, secrets))
    return 1
  } finally {
    // Le verrou tombe avec la connexion ; le rendre avant dit à un second lanceur que la base est libre plus tôt.
    await sql.unsafe(UNLOCK).catch(() => {})
    await sql.end({ timeout: 5 }).catch((error) => printError(mask(`migrations apply : connexion mal fermée : ${error?.message ?? error}`, secrets)))
  }
}
