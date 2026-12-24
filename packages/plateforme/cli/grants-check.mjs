/**
 * grants check — compare les droits de la base sur `platform` à la table des droits du paquet (`droits/platform.json`,
 * `grants-table.mjs`), en lecture seule, sur la connexion du serveur (`PLATFORM_DATABASE_URL`, rôle `platform_app`,
 * qui lit les catalogues : `tests/integration/droits-controle.test.ts`), jamais celle du propriétaire. Elle liste les
 * droits manquants et en trop, et affiche le SQL qui les corrigerait, sans jamais le jouer : une table en retard sur la
 * base retirerait des droits en service (`docs/conception/base-et-portabilite.md` § Table des droits du paquet).
 *
 * Elle nomme aussi les objets de la table absents de la base (migrations du paquet à appliquer, jamais un `GRANT` qui
 * échouerait) et les prérequis manquants (`oto-platform db prepare`). Sous `platform_app`, l'historique des migrations
 * est d'ordinaire fermé : une migration plus récente qui ne change que les droits d'un objet connu se lit alors comme un
 * écart ; le rapport le dit, et le SQL porte l'avertissement.
 *
 * Codes de sortie : 0 conforme ; 1 droits en écart, objet absent ou prérequis manquant (et, avec `--strict`, droits
 * d'autres rôles) ; 3 base plus récente que la table (objet de `platform` que la table ne nomme pas, ou migration du
 * paquet postérieure à `derniere_migration` quand le rôle lit l'historique) : le SQL affiché ne se joue pas avant la
 * mise à jour du paquet ; 4 base illisible (injoignable, refus).
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import { droitsDe, ecarts, lireLesDroitsDans, objetsDe, refusDeLaTable, ROLES, ROLES_CONDITIONNELS, SCHEMA, sqlDesPrerequis, tableDesDroits } from './grants-table.mjs'
import { mask, urlPassword } from './masking.mjs'

export const SERVER_URL_VARIABLE = 'PLATFORM_DATABASE_URL'
export const CODES = { conforme: 0, ecarts: 1, plusRecente: 3, illisible: 4 }
/** Une base sur la même machine, seule jointe sans TLS : la règle de `server/sql.ts` pour la même URL. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
/** Modes de l'URL plus stricts que `require` : ils vérifient aussi le certificat, ils sont gardés. */
const VERIFYING_TLS = new Set(['verify-ca', 'verify-full'])

/** TLS de la connexion du serveur : aucun sur la machine locale, gardé s'il vérifie, exigé sinon. */
function tls(url) {
  try {
    const parsed = new URL(url)
    if (LOCAL_HOSTS.has(parsed.hostname)) return {}
    return VERIFYING_TLS.has(parsed.searchParams.get('sslmode') ?? '') ? {} : { ssl: 'require' }
  } catch {
    return { ssl: 'require' }
  }
}

/** La table livrée avec le paquet, voisine de `cli/`. */
const TABLE_DU_PAQUET = join(dirname(fileURLToPath(import.meta.url)), '../droits/platform.json')

/**
 * La table de l'historique des migrations, si le rôle de la session la lit ; `null` sinon (sous `platform_app`,
 * l'historique est fermé : seuls les objets inconnus disent alors une base plus récente).
 */
const SQL_DE_L_HISTORIQUE = `select case
  when not exists (select 1 from pg_catalog.pg_namespace where nspname = 'supabase_migrations') then null
  when not pg_catalog.has_schema_privilege('supabase_migrations', 'USAGE') then null
  else (select case when pg_catalog.has_table_privilege(c.oid, 'SELECT') then c.oid end
          from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'supabase_migrations' and c.relname = 'schema_migrations')
end as historique`

/** Les migrations de l'historique après `$1` ; le nom lu par `to_jsonb`, `null` si la colonne manque ou est vide. */
const SQL_DES_MIGRATIONS_POSTERIEURES = `select m.version::text as version, pg_catalog.to_jsonb(m) ->> 'name' as nom
  from supabase_migrations.schema_migrations m
 where m.version::text > $1
 order by m.version::text`
/** Le nom d'une migration du paquet : `vX_Y_Z` une fois publiée, `platform_<sujet>` sinon. Un autre nom est de l'hôte. */
const MIGRATION_DU_PAQUET = /^(v\d+_\d+_\d+|platform_.+)$/

/**
 * Les migrations de l'historique après la dernière de la table : celles du paquet (`recentes`, `null` si l'historique
 * n'est pas lu), et celles sans nom, dont on ne sait pas dire l'origine (`sansNom`). Celles de l'hôte ne comptent pas.
 */
async function migrationsPosterieures(tx, table) {
  const [{ historique }] = await tx.unsafe(SQL_DE_L_HISTORIQUE)
  if (!historique) return { recentes: null, sansNom: [] }
  const lignes = await tx.unsafe(SQL_DES_MIGRATIONS_POSTERIEURES, [table.derniere_migration.slice(0, 14)])
  return {
    recentes: lignes.filter((ligne) => MIGRATION_DU_PAQUET.test(ligne.nom ?? '')).map((ligne) => ligne.version),
    sansNom: lignes.filter((ligne) => !ligne.nom).map((ligne) => ligne.version),
  }
}

/** Les colonnes de `platform`, avec ou sans droit propre, au format de `droitsDe` : `colonne <table>(<colonne>)`. */
const SQL_DES_COLONNES = `select 'colonne ' || n.nspname || '.' || c.relname || '(' || t.attname || ')' as colonne
  from pg_catalog.pg_attribute t
  join pg_catalog.pg_class c on c.oid = t.attrelid
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
 where n.nspname = '${SCHEMA}' and c.relkind in ('r', 'p', 'v', 'm', 'f') and t.attnum > 0 and not t.attisdropped`

/** L'objet d'un droit écrit par `droitsDe` : `<sorte> <objet>`, ou `colonne <table>(<colonne>)`. */
const objetDuDroit = (droit) => droit.slice(0, droit.lastIndexOf(' : '))
/** L'objet que la table des droits nomme pour lui : la table d'une colonne, sinon lui-même. */
const objetNomme = (objet) => (objet.startsWith('colonne ') ? `table ${objet.slice('colonne '.length, objet.lastIndexOf('('))}` : objet)

/**
 * Sépare les droits manquants d'un objet (ou d'une colonne) absent de la base : le donner échouerait, l'objet vient
 * d'une migration du paquet pas encore appliquée. Sans le schéma, lui seul est nommé.
 */
function separerLesAbsents(manquants, objetsAbsents, colonnes) {
  const absents = new Set(objetsAbsents)
  for (const droit of manquants) {
    const objet = objetDuDroit(droit)
    if (objet.startsWith('colonne ') && !absents.has(objetNomme(objet)) && !colonnes.has(objet)) absents.add(objet)
  }
  const schema = `schema ${SCHEMA}`
  return {
    absents: absents.has(schema) ? [schema] : [...absents].sort(),
    manquants: manquants.filter((droit) => !absents.has(objetDuDroit(droit)) && !absents.has(objetNomme(objetDuDroit(droit)))),
  }
}

/** Les droits du paquet donnés à un rôle hors de la table : ni ses rôles, ni ses rôles conditionnels, ni le propriétaire. */
const autreRole = (ligne) => ligne.role && !ROLES.includes(ligne.role) && !ROLES_CONDITIONNELS.includes(ligne.role)

/** Un droit de la base au format de `droitsDe` : `<sorte> <objet>[(<colonne>)] : <rôle> <privilège>`. */
function droitDeLaLigne(ligne) {
  const privilege = ligne.option ? `${ligne.privilege} WITH GRANT OPTION` : ligne.privilege
  return ligne.sorte === 'colonne' ? `colonne ${ligne.objet}(${ligne.colonne}) : ${ligne.role} ${privilege}` : `${ligne.sorte} ${ligne.objet} : ${ligne.role} ${privilege}`
}

/**
 * Le contrôle, dans la transaction `tx` (lecture seule chez l'appelant) : ce que la base porte au regard de `table`.
 * @param {import('postgres').TransactionSql} tx
 * @param {object} table la table des droits, de forme vérifiée (`refusDeLaTable`)
 * @param {{ strict?: boolean }} [options]
 */
export async function controler(tx, table, { strict = false } = {}) {
  const { lignes, conditionnels } = await lireLesDroitsDans(tx)
  const reelle = tableDesDroits(lignes, { derniereMigration: table.derniere_migration })
  const droits = ecarts(droitsDe(table, { conditionnels }), droitsDe(reelle, { conditionnels }))
  const objets = ecarts(objetsDe(table), objetsDe(reelle))
  const colonnes = new Set((await tx.unsafe(SQL_DES_COLONNES)).map((ligne) => ligne.colonne))
  const { absents, manquants } = separerLesAbsents(droits.manquants, objets.manquants, colonnes)
  const { enTrop } = droits
  const inconnus = objets.enTrop
  const autres = strict ? lignes.filter(autreRole).map(droitDeLaLigne).sort() : []
  const prerequis = (await tx.unsafe(sqlDesPrerequis(table.prerequis))).filter((ligne) => !ligne.tenu).map((ligne) => ligne.prerequis)
  const { recentes, sansNom } = await migrationsPosterieures(tx, table)
  const enEcart = [manquants, enTrop, autres, absents, prerequis].some((liste) => liste.length > 0)
  const plusRecente = inconnus.length > 0 || (recentes?.length ?? 0) > 0
  const code = plusRecente ? CODES.plusRecente : enEcart ? CODES.ecarts : CODES.conforme
  return { code, manquants, enTrop, autres, absents, prerequis, inconnus, recentes, sansNom, droits: droitsDe(table, { conditionnels }).length }
}

/** Un identifiant SQL : nu s'il est simple, sinon entre guillemets. */
const ident = (nom) => (/^[a-z_][a-z0-9_]*$/.test(nom) ? nom : `"${nom.replaceAll('"', '""')}"`)
/** Un nom qualifié `schéma.objet`, chaque partie en identifiant. */
const qualifie = (nom) => {
  const point = nom.indexOf('.')
  return `${ident(nom.slice(0, point))}.${ident(nom.slice(point + 1))}`
}
const CIBLE = { schema: (objet) => `SCHEMA ${ident(objet)}`, table: (objet) => `TABLE ${qualifie(objet)}`, sequence: (objet) => `SEQUENCE ${qualifie(objet)}`, fonction: (objet) => `FUNCTION ${objet}` }

/** L'instruction qui donne (`GRANT`) ou retire (`REVOKE`) un droit écrit comme `droitsDe` l'écrit. */
export function instruction(droit, donner) {
  const separateur = droit.lastIndexOf(' : ')
  const [sorte, ...reste] = droit.slice(0, separateur).split(' ')
  const objet = reste.join(' ')
  const [role, ...mots] = droit.slice(separateur + 3).split(' ')
  const option = mots.join(' ').endsWith(' WITH GRANT OPTION')
  const privilege = option ? mots.slice(0, -3).join(' ') : mots.join(' ')
  const qui = role === 'PUBLIC' ? 'PUBLIC' : ident(role)
  let cible = `${privilege} ON ${CIBLE[sorte]?.(objet) ?? ''}`
  if (sorte === 'colonne') {
    const parenthese = objet.lastIndexOf('(')
    cible = `${privilege} (${ident(objet.slice(parenthese + 1, -1))}) ON TABLE ${qualifie(objet.slice(0, parenthese))}`
  }
  return donner ? `GRANT ${cible} TO ${qui}${option ? ' WITH GRANT OPTION' : ''};` : `REVOKE ${cible} FROM ${qui};`
}

/** Le SQL de correction : les retraits d'abord, puis les droits à donner. */
export const sqlDeCorrection = ({ manquants, enTrop, autres }) => [...[...enTrop, ...autres].map((droit) => instruction(droit, false)), ...manquants.map((droit) => instruction(droit, true))]

/** Pourquoi le contrôle ne sait pas si la base est plus récente que la table ; `null` s'il le sait. */
function fraicheurInconnue({ recentes, sansNom }, table) {
  if (recentes === null) return 'historique des migrations non lu (absent, ou fermé à ce rôle)'
  return sansNom.length ? `migration(s) sans nom dans l'historique après ${table.derniere_migration} : ${sansNom.join(', ')}` : null
}

/** Ce qu'il faut savoir avant de jouer le SQL de correction, en commentaires SQL : le SQL se copie avec eux. */
function avertissements(resultat, table) {
  const inconnue = fraicheurInconnue(resultat, table)
  const lignes = ['-- SQL de correction, affiché et jamais joué : à relire, puis à jouer sous le propriétaire des tables.']
  if (resultat.code === CODES.plusRecente) lignes.push('-- ATTENTION : la base est plus récente que la table, ce SQL retirerait des droits en service. Mettez le paquet à jour avant.')
  else if (inconnue) {
    lignes.push(
      `-- ATTENTION : ${inconnue}. Vérifiez d'abord, sous le propriétaire, que la base n'est pas plus récente que ${table.derniere_migration} : sinon ce SQL retirerait des droits en service.`,
      `--   select version, name from supabase_migrations.schema_migrations where version > '${table.derniere_migration.slice(0, 14)}' order by version;`,
    )
  }
  if (resultat.absents.length) lignes.push("-- Appliquez d'abord les migrations du paquet : des objets de la table manquent à la base.")
  return lignes
}

/** Le décompte d'un contrôle, sur une ligne : les droits toujours, le reste s'il y en a. */
function decompte({ manquants, enTrop, autres, absents, prerequis }) {
  const parties = [`${manquants.length} droit(s) manquant(s)`, `${enTrop.length} en trop`]
  if (autres.length) parties.push(`${autres.length} donné(s) à d'autres rôles`)
  if (absents.length) parties.push(`${absents.length} objet(s) absent(s)`)
  if (prerequis.length) parties.push(`${prerequis.length} prérequis manquant(s)`)
  return `grants check : ${parties.join(', ')}.`
}

/** Les lignes du rapport d'un contrôle. */
export function rapport(resultat, table) {
  const { code, manquants, enTrop, autres, absents, prerequis, inconnus, recentes, droits } = resultat
  const lignes = []
  const inconnue = fraicheurInconnue(resultat, table)
  const reserve = inconnue ? [`grants check : ${inconnue} : une base plus récente que la table peut passer inaperçue.`] : []
  if (code === CODES.conforme) return [`grants check : conforme à la table des droits (${droits} droit(s), jusqu'à ${table.derniere_migration}).`, ...reserve]
  if (code === CODES.plusRecente) {
    const raisons = [...(inconnus.length ? [`objet(s) que la table ne nomme pas : ${inconnus.join(', ')}`] : []), ...(recentes?.length ? [`migration(s) du paquet après ${table.derniere_migration} : ${recentes.join(', ')}`] : [])]
    lignes.push(`grants check : la base est plus récente que la table des droits (${raisons.join(' ; ')}) : mettez le paquet à jour avant de corriger quoi que ce soit.`)
  } else lignes.push(...reserve)
  lignes.push(decompte(resultat))
  for (const manque of prerequis) lignes.push(`prérequis manquant  ${manque}`)
  if (prerequis.length) lignes.push('  → se pose par « oto-platform db prepare »')
  for (const objet of absents) lignes.push(`objet absent  ${objet}`)
  if (absents.length) lignes.push('  → appliquez les migrations du paquet (« oto-platform migrations apply » ou « supabase db push »), puis relancez le contrôle')
  for (const droit of manquants) lignes.push(`manquant  ${droit}`)
  for (const droit of enTrop) lignes.push(`en trop   ${droit}`)
  for (const droit of autres) lignes.push(`autre rôle  ${droit}`)
  const sql = sqlDeCorrection(resultat)
  if (sql.length) lignes.push(...avertissements(resultat, table), ...sql)
  return lignes
}

/** La table livrée, ou le problème. */
function tableLue(fichier) {
  try {
    const table = JSON.parse(readFileSync(fichier, 'utf8'))
    const refus = refusDeLaTable(table)
    return refus.length ? { probleme: refus.join(' ; ') } : { table }
  } catch (error) {
    return { probleme: error?.message ?? String(error) }
  }
}

/**
 * La commande. `table` : une table déjà lue (tests), sinon celle du paquet. Rend le code de sortie (`CODES`).
 * @param {{ dbUrl: string, strict?: boolean, table?: object, print: (line: string) => void, printError: (line: string) => void, connect?: typeof postgres }} options
 */
export async function grantsCheckCommand({ dbUrl, strict = false, table, print, printError, connect = postgres }) {
  const lue = table ? { table } : tableLue(TABLE_DU_PAQUET)
  if (lue.probleme) {
    printError(`grants check : table des droits illisible : ${lue.probleme}`)
    return CODES.illisible
  }
  const secrets = [urlPassword(dbUrl)]
  const sql = connect(dbUrl, { max: 1, prepare: false, ...tls(dbUrl), onnotice: () => {}, connection: { application_name: 'oto-platform grants check' } })
  try {
    const resultat = await sql.begin('read only', (tx) => controler(tx, lue.table, { strict }))
    for (const ligne of rapport(resultat, lue.table)) print(ligne)
    return resultat.code
  } catch (error) {
    printError(mask(`grants check : base illisible : ${error?.message ?? error}`, secrets))
    return CODES.illisible
  } finally {
    await sql.end({ timeout: 5 }).catch(() => {})
  }
}
