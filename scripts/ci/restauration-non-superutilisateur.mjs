// Restauration d'une base migrée par un rôle qui n'est pas superutilisateur (`docs/conception/base-et-portabilite.md`,
// § Conception) : `pg_dump` du schéma `platform` de la base migrée, puis `pg_restore` dans une base neuve, préparée par
// `oto-platform db prepare` (schémas `auth` et `extensions`, extensions installées), par un rôle de connexion sans
// `SUPERUSER`, propriétaire de la base, qui a l'usage des schémas `auth` et `extensions` (ce qu'un hébergeur donne à son
// rôle propriétaire). La première erreur de `pg_restore` arrête le script (`--exit-on-error`) ; puis la base restaurée
// doit porter autant de fonctions, de relations et de policies dans `platform` que la base d'origine, et
// `platform.lexicon_fix` s'y exécuter sous ce rôle, dans une session qui n'a pas chargé `pg_trgm`. Sans ce passage, une
// fonction qui pose un paramètre de `pg_trgm` dans son en-tête (`set "pg_trgm.similarity_threshold"`) ne se voyait qu'à
// la restauration : Postgres ne rejoue la clause, pour un tel rôle, que si la session a chargé la bibliothèque.
// Usage : `DB_URL=<url d'administration de la base migrée, sans mot de passe> node scripts/ci/restauration-non-superutilisateur.mjs`
// depuis la racine ; `PG_EXEC` préfixe `psql`, `pg_dump` et `pg_restore` (`docker exec -i <conteneur>` dans le job
// `bare-postgres`, où les binaires sont ceux du serveur). Le rôle et la base `restauration` sont recréés au départ, retirés
// à la fin.
// Code de sortie 1 au premier écart.
import { spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import path from "node:path"

const ROOT = path.resolve(import.meta.dirname, "../..")
const NAME = "restauration"

if (!process.env.DB_URL) throw new Error("DB_URL : l'URL d'administration de la base migrée")
const source = new URL(process.env.DB_URL)
const prefix = (process.env.PG_EXEC ?? "").split(/\s+/).filter(Boolean)

/** L'URL de `database` sur le même serveur, sous `user`, mêmes paramètres (`sslmode`). */
function at(database, user) {
  const url = new URL(source)
  url.pathname = `/${database}`
  url.username = user
  return url.toString()
}

/** Un binaire client de Postgres, par le préfixe ; `input` sur son entrée standard ; rend sa sortie standard. */
function client(binary, args, input) {
  const [command, ...rest] = [...prefix, binary, ...args]
  const result = spawnSync(command, rest, { input, maxBuffer: 1024 ** 3 })
  if (result.error) throw result.error
  if (result.status !== 0) {
    process.stderr.write(result.stderr)
    throw new Error(`${binary} : code ${result.status}`)
  }
  return result.stdout
}

const psql = (url, sql) => client("psql", ["--no-psqlrc", "-v", "ON_ERROR_STOP=1", "-At", "-d", url, "-c", sql]).toString().trim()

const COUNTS = `select (select count(*) from pg_catalog.pg_proc where pronamespace = 'platform'::regnamespace)
  || ' fonctions, ' || (select count(*) from pg_catalog.pg_class where relnamespace = 'platform'::regnamespace)
  || ' relations, ' || (select count(*) from pg_catalog.pg_policy p join pg_catalog.pg_class c on c.oid = p.polrelid
                         where c.relnamespace = 'platform'::regnamespace) || ' policies'`

psql(source.toString(), `drop database if exists ${NAME} with (force)`)
psql(source.toString(), `drop role if exists ${NAME}`)
psql(source.toString(), `create role ${NAME} login nosuperuser nocreatedb nocreaterole`)
psql(source.toString(), `create database ${NAME} owner ${NAME}`)

// Le mot de passe ne sert qu'à créer `platform_app` s'il manque ; le rôle est propre au serveur, déjà créé ici.
const prepare = spawnSync(process.execPath, [path.join(ROOT, "packages/plateforme/cli/bin.mjs"), "db", "prepare", "--db-url", at(NAME, source.username)], {
  stdio: "inherit",
  env: { ...process.env, PLATFORM_APP_PASSWORD: process.env.PLATFORM_APP_PASSWORD ?? randomBytes(16).toString("hex") },
})
if (prepare.status !== 0) throw new Error(`db prepare : code ${prepare.status}`)
psql(at(NAME, source.username), `grant usage on schema auth, extensions to ${NAME}`)
const superuser = psql(at(NAME, NAME), "select rolsuper from pg_catalog.pg_roles where rolname = current_user")
if (superuser !== "f") throw new Error(`le rôle ${NAME} devait ne pas être superutilisateur (rolsuper = ${superuser})`)

const dump = client("pg_dump", ["--format=custom", "--schema=platform", "-d", source.toString()])
client("pg_restore", ["--no-owner", "--exit-on-error", "-d", at(NAME, NAME)], dump)
console.log(`pg_restore par ${NAME} (non superutilisateur) : sans erreur`)

const [before, after] = [psql(source.toString(), COUNTS), psql(at(NAME, NAME), COUNTS)]
if (before !== after) throw new Error(`base restaurée incomplète : ${after}, contre ${before} dans la base d'origine`)
console.log(`platform restauré : ${after}`)

// Une session neuve, qui n'a pas chargé `pg_trgm` : la fonction pose son seuil avant son premier opérateur.
const fixed = psql(at(NAME, NAME), "select coalesce(platform.lexicon_fix(gen_random_uuid(), 'bonjourr'), 'null')")
if (fixed !== "null") throw new Error(`lexicon_fix sur une organisation vide : ${fixed}, attendu null`)
console.log("lexicon_fix s'exécute sous le rôle restaurateur")

// Rien ne reste sur le serveur : les suites qui suivent dans le job ne voient ni ce rôle ni cette base.
psql(source.toString(), `drop database ${NAME} with (force)`)
psql(source.toString(), `drop role ${NAME}`)
