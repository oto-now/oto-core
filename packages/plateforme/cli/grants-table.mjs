/**
 * La table des droits du paquet (`droits/platform.json`) : ce que les migrations accordent sur le schéma `platform`
 * aux rôles du paquet, lu dans les ACL d'une base neuve et migrée (`nspacl`, `relacl`, `attacl`, `proacl`, une ACL
 * absente lue à son défaut, `acldefault`), sans les droits du propriétaire, puis écrit dans un ordre stable. Ce que ça
 * permet : contrôler tous les droits du paquet, et non quelques droits clés, et qu'un droit ajouté par une migration
 * se lise en clair dans le diff de la table. Document : `docs/conception/base-et-portabilite.md` § Table des droits du
 * paquet.
 *
 * Module pur, sans dépendance : la lecture prend le client postgres.js de l'appelant. Le générateur
 * (`scripts/droits-generer.mjs`), le test d'égalité (`tests/integration/droits-du-paquet.test.ts`) et le contrôle de
 * l'hôte (`oto-platform grants check`, `grants-check.mjs`) s'en servent ; aucune commande ne rejoue la table.
 */

export const FORMAT = 1
export const PAQUET = '@otomata_tech/oto_platform'
export const SCHEMA = 'platform'
/** Les bénéficiaires de la table : les rôles sans connexion du paquet, et `PUBLIC` (une fonction créée s'exécute par lui). */
export const ROLES = ['PUBLIC', 'anon', 'authenticated', 'platform_server']
/** Les rôles qu'un hôte porte ou non (Supabase) : les migrations ne leur accordent un droit que s'ils existent. */
export const ROLES_CONDITIONNELS = ['supabase_auth_admin']
/** Les sections d'objets, chacune `objet → rôle → privilèges` ; `tables` porte aussi les droits de colonnes. */
export const SECTIONS = ['schemas', 'tables', 'sequences', 'fonctions']

/**
 * Ce que `oto-platform db prepare` (ou l'hôte Supabase) pose et que les migrations supposent : vérifié, jamais rejoué
 * par la table. `platform_app` ne reçoit aucun droit direct sur `platform`.
 */
export const PREREQUIS = {
  appartenances: [
    { role: 'platform_app', membre_de: 'anon' },
    { role: 'platform_app', membre_de: 'authenticated' },
    { role: 'platform_app', membre_de: 'platform_server' },
    { role: 'platform_server', membre_de: 'authenticated' },
  ],
  usages: [
    { role: 'anon', schema: 'auth' },
    { role: 'anon', schema: 'extensions' },
    { role: 'authenticated', schema: 'auth' },
    { role: 'authenticated', schema: 'extensions' },
  ],
}

const SECTION_DE = { schema: 'schemas', table: 'tables', colonne: 'tables', sequence: 'sequences', fonction: 'fonctions' }

/**
 * Une ligne par droit d'un bénéficiaire autre que le propriétaire (`sorte`, `objet`, `colonne`, `role`, `privilege`,
 * `option`), et une ligne sans rôle pour un objet qui n'en porte aucun : la table nomme chaque objet de `platform`.
 * Les signatures de fonction sont celles de `regprocedure` sous un `search_path` vide (`lireLesDroits`) : types de
 * `pg_catalog` nus, tout autre schéma écrit (`extensions.ltree`), quel que soit le `search_path` de l'hôte.
 */
export const SQL_DES_DROITS = `with objets (sorte, objet, colonne, acl, proprietaire) as (
  select 'schema', n.nspname::text, null::text, coalesce(n.nspacl, pg_catalog.acldefault('n', n.nspowner)), n.nspowner
    from pg_catalog.pg_namespace n
   where n.nspname = '${SCHEMA}'
  union all
  select case c.relkind when 'S' then 'sequence' else 'table' end, n.nspname || '.' || c.relname, null,
         coalesce(c.relacl, pg_catalog.acldefault(case c.relkind when 'S' then 's' else 'r' end::"char", c.relowner)), c.relowner
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = '${SCHEMA}' and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
  union all
  select 'colonne', n.nspname || '.' || c.relname, t.attname::text, t.attacl, c.relowner
    from pg_catalog.pg_attribute t
    join pg_catalog.pg_class c on c.oid = t.attrelid
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = '${SCHEMA}' and c.relkind in ('r', 'p', 'v', 'm', 'f') and t.attnum > 0 and not t.attisdropped and t.attacl is not null
  union all
  select 'fonction', p.oid::pg_catalog.regprocedure::text, null, coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner)), p.proowner
    from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = '${SCHEMA}'
)
select o.sorte, o.objet, o.colonne,
       case when a.grantee = 0 then 'PUBLIC' else r.rolname::text end as role,
       a.privilege_type::text as privilege, a.is_grantable as option
  from objets o
  left join lateral pg_catalog.aclexplode(o.acl) a on a.grantee <> o.proprietaire
  left join pg_catalog.pg_roles r on r.oid = a.grantee`

/**
 * Les droits de `platform` lus dans la transaction `tx` (client postgres.js), et les rôles conditionnels qui y existent.
 * Les catalogues seuls : tout rôle les lit, `platform_app` compris.
 * @returns {Promise<{ lignes: object[], conditionnels: string[] }>}
 */
export async function lireLesDroitsDans(tx) {
  await tx.unsafe("set local search_path = ''")
  const lignes = await tx.unsafe(SQL_DES_DROITS)
  const presents = await tx.unsafe('select rolname::text as role from pg_catalog.pg_roles where rolname = any ($1::text[])', [ROLES_CONDITIONNELS])
  return { lignes: [...lignes], conditionnels: presents.map((ligne) => ligne.role).sort() }
}

/** `lireLesDroitsDans`, dans une transaction en lecture seule sur la base de `sql`. */
export const lireLesDroits = (sql) => sql.begin('read only', lireLesDroitsDans)

const ajouter = (liste, valeur) => (liste.includes(valeur) ? liste : liste.push(valeur))

/** Les sections vides d'objets, pour une table ou un rôle conditionnel. */
const sectionsVides = () => Object.fromEntries(SECTIONS.map((section) => [section, {}]))

/** Range un droit dans `sections` : `objet → rôle → [privilèges]`, et pour une colonne `objet → colonnes → rôle → privilège → [colonnes]`. */
function ranger(sections, ligne, privilege) {
  const objet = (sections[SECTION_DE[ligne.sorte]][ligne.objet] ??= {})
  if (ligne.sorte !== 'colonne') return ajouter((objet[ligne.role] ??= []), privilege)
  const parPrivilege = ((objet.colonnes ??= {})[ligne.role] ??= {})
  ajouter((parPrivilege[privilege] ??= []), ligne.colonne)
}

/**
 * La table des droits à partir des lignes de `SQL_DES_DROITS` : chaque objet de `platform` nommé, les droits de
 * `ROLES` dans les sections, ceux de `ROLES_CONDITIONNELS` sous `si_le_role_existe`, tout autre bénéficiaire ignoré.
 * Un droit transmissible (`with grant option`) se lit `<PRIVILÈGE> WITH GRANT OPTION`. Sortie canonique (`canonique`).
 * @param {object[]} lignes
 * @param {{ derniereMigration: string }} options
 */
export function tableDesDroits(lignes, { derniereMigration }) {
  const table = { format: FORMAT, paquet: PAQUET, derniere_migration: derniereMigration, roles: [...ROLES], ...sectionsVides(), si_le_role_existe: {}, prerequis: PREREQUIS }
  for (const ligne of lignes) {
    if (ligne.sorte !== 'colonne') table[SECTION_DE[ligne.sorte]][ligne.objet] ??= {}
    if (!ligne.role) continue
    const privilege = ligne.option ? `${ligne.privilege} WITH GRANT OPTION` : ligne.privilege
    if (ROLES.includes(ligne.role)) ranger(table, ligne, privilege)
    else if (ROLES_CONDITIONNELS.includes(ligne.role)) ranger((table.si_le_role_existe[ligne.role] ??= sectionsVides()), ligne, privilege)
  }
  for (const [role, sections] of Object.entries(table.si_le_role_existe)) {
    table.si_le_role_existe[role] = Object.fromEntries(Object.entries(sections).filter(([, objets]) => Object.keys(objets).length))
  }
  return canonique(table)
}

const ORDRE = ['format', 'paquet', 'derniere_migration', 'roles', ...SECTIONS, 'si_le_role_existe', 'prerequis']
const parCodes = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
/** L'ordre des clés d'un objet : celui des codes (indépendant de la langue du poste), `colonnes` après les rôles. */
const parCles = (a, b) => (a === 'colonnes') - (b === 'colonnes') || parCodes(a, b)

/** Clés triées, listes de textes triées et sans doublon. */
function trie(valeur) {
  if (Array.isArray(valeur)) return valeur.every((item) => typeof item === 'string') ? [...new Set(valeur)].sort(parCodes) : valeur.map(trie)
  if (!valeur || typeof valeur !== 'object') return valeur
  return Object.fromEntries(Object.keys(valeur).sort(parCles).map((cle) => [cle, trie(valeur[cle])]))
}

/** La table dans son ordre canonique : les clés de premier niveau dans l'ordre du format, tout le reste trié. */
export function canonique(table) {
  const triee = trie(table)
  const cles = [...ORDRE.filter((cle) => cle in triee), ...Object.keys(triee).filter((cle) => !ORDRE.includes(cle))]
  return Object.fromEntries(cles.map((cle) => [cle, cle === 'roles' || cle === 'prerequis' ? table[cle] : triee[cle]]))
}

/**
 * Le texte du fichier : la table canonique, deux espaces ; une liste de privilèges et un prérequis sur une ligne, une
 * colonne par ligne (un droit de colonne ajouté se lit seul dans le diff).
 */
export function enJson(table) {
  return `${JSON.stringify(canonique(table), null, 2)
    .replace(/\[\s*("[A-Z][A-Z ]*"(?:,\s*"[A-Z][A-Z ]*")*)\s*\]/g, (_, items) => `[${items.split(/,\s*/).join(', ')}]`)
    .replace(/\{\s*("[a-z_]+": "[a-z_]+"(?:,\s*"[a-z_]+": "[a-z_]+")*)\s*\}/g, (_, items) => `{ ${items.split(/,\s*/).join(', ')} }`)}\n`
}

const sorteDe = (section) => (section === 'schemas' ? 'schema' : section.slice(0, -1))

/** Les droits d'un objet, un texte par droit : `<sorte> <objet>[(<colonne>)] : <rôle> <privilège>`. */
function droitsDeLObjet(sorte, objet, parRole) {
  const surLObjet = Object.entries(parRole)
    .filter(([role]) => role !== 'colonnes')
    .flatMap(([role, privileges]) => privileges.map((privilege) => `${sorte} ${objet} : ${role} ${privilege}`))
  const surLesColonnes = Object.entries(parRole.colonnes ?? {}).flatMap(([role, parPrivilege]) =>
    Object.entries(parPrivilege).flatMap(([privilege, colonnes]) => colonnes.map((colonne) => `colonne ${objet}(${colonne}) : ${role} ${privilege}`)),
  )
  return [...surLObjet, ...surLesColonnes]
}

/** Les droits d'un jeu de sections, un texte par droit. */
const droitsDesSections = (sections) =>
  SECTIONS.flatMap((section) => Object.entries(sections[section] ?? {}).flatMap(([objet, parRole]) => droitsDeLObjet(sorteDe(section), objet, parRole)))

/**
 * Les droits de la table, un texte par droit, triés : ceux des sections, et ceux de `si_le_role_existe` pour les
 * rôles de `conditionnels` seulement (ceux qui existent sur la base comparée).
 * @param {object} table
 * @param {{ conditionnels?: string[] }} [options]
 */
export function droitsDe(table, { conditionnels = [] } = {}) {
  const droits = droitsDesSections(table)
  for (const role of conditionnels) droits.push(...droitsDesSections(table.si_le_role_existe?.[role] ?? {}))
  return droits.sort(parCodes)
}

/** Les objets que la table nomme, un texte par objet : `<sorte> <objet>`. */
export function objetsDe(table) {
  return SECTIONS.flatMap((section) => Object.keys(table[section] ?? {}).map((objet) => `${sorteDe(section)} ${objet}`)).sort(parCodes)
}

/** Ce qui manque à `reel` par rapport à `attendu`, et ce qu'il porte en trop : deux listes de textes triées. */
export function ecarts(attendu, reel) {
  const dansReel = new Set(reel)
  const dansAttendu = new Set(attendu)
  return { manquants: attendu.filter((item) => !dansReel.has(item)), enTrop: reel.filter((item) => !dansAttendu.has(item)) }
}

/** La dernière migration du paquet parmi des noms de fichiers : `<horodatage>_<sujet>`, sans `.sql` ; `null` sans migration. */
export function derniereMigration(noms) {
  const migrations = noms.filter((nom) => /^\d{14}_[a-z0-9_]+\.sql$/.test(nom)).sort(parCodes)
  return migrations.length ? migrations.at(-1).slice(0, -'.sql'.length) : null
}

/** Les motifs de refus d'une table lue d'un fichier ; vide si sa forme est celle du format 1. */
export function refusDeLaTable(table) {
  if (!table || typeof table !== 'object' || Array.isArray(table)) return ['la table des droits doit être un objet']
  if (table.format !== FORMAT) return [`format ${JSON.stringify(table.format)} inconnu : ${FORMAT} attendu`]
  const refus = []
  if (table.paquet !== PAQUET) refus.push(`paquet « ${table.paquet} » : ${PAQUET} attendu`)
  if (!/^\d{14}_[a-z0-9_]+$/.test(String(table.derniere_migration))) refus.push(`derniere_migration « ${table.derniere_migration} » : <horodatage>_<sujet> attendu`)
  for (const section of SECTIONS) if (!table[section] || typeof table[section] !== 'object') refus.push(`section « ${section} » absente`)
  const inconnus = Object.keys(table.si_le_role_existe ?? {}).filter((role) => !ROLES_CONDITIONNELS.includes(role))
  if (inconnus.length) refus.push(`si_le_role_existe : rôles hors de ${ROLES_CONDITIONNELS.join(', ')} : ${inconnus.join(', ')}`)
  return refus
}

const litteral = (texte) => `'${texte.replaceAll("'", "''")}'`

/**
 * Le contrôle des prérequis, en lecture seule : une ligne par prérequis (`prerequis`, `tenu`), faux sans lever si un
 * rôle ou un schéma manque.
 */
export function sqlDesPrerequis(prerequis = PREREQUIS) {
  const appartenances = prerequis.appartenances.map(({ role, membre_de: membre }) =>
    `select ${litteral(`${role} membre de ${membre}`)} as prerequis, case when pg_catalog.to_regrole(${litteral(role)}) is null or pg_catalog.to_regrole(${litteral(membre)}) is null then false else pg_catalog.pg_has_role(${litteral(role)}, ${litteral(membre)}, 'MEMBER') end as tenu`)
  const usages = prerequis.usages.map(({ role, schema }) =>
    `select ${litteral(`${role} USAGE sur ${schema}`)}, case when pg_catalog.to_regrole(${litteral(role)}) is null or pg_catalog.to_regnamespace(${litteral(schema)}) is null then false else pg_catalog.has_schema_privilege(${litteral(role)}, ${litteral(schema)}, 'USAGE') end`)
  return [...appartenances, ...usages].join('\nunion all\n')
}
