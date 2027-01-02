/**
 * Les tâches planifiées du paquet sous le rôle du serveur (`journal purge`, `transit purge`, `comments notify`) : elles se
 * connectent par la connexion du serveur de l'hôte (`PLATFORM_DATABASE_URL`, rôle `platform_app`) et chaque transaction devient
 * `platform_server` sans personne, comme `withRunnerSession` (`server/sql.ts`) ; elles n'y appellent que les fonctions
 * qui leur sont accordées (migrations `20261229193100` et `20270102060700`). Ce que ça empêche : que l'hôte laisse l'URL
 * du propriétaire des tables, qui ne sert qu'aux migrations, dans l'environnement de ses tâches. L'adresse d'administration
 * (`PLATFORM_ADMIN_DATABASE_URL`, ou `--db-url`) reste admise sans elle, le temps que l'hôte change d'URL, et la
 * commande le dit.
 */
import { ADMIN_URL_VARIABLE, adminDbUrl } from './admin-url.mjs'
import { sslOption } from './ssl-option.mjs'

export const SERVER_URL_VARIABLE = 'PLATFORM_DATABASE_URL'

/** Les claims d'une session du serveur sans personne : `auth.uid()` nul, comme `withRunnerSession`. */
const RUNNER_CLAIMS = JSON.stringify({ role: 'platform_server' })
/** L'attente d'un verrou, celle des sessions du serveur (`LOCK_TIMEOUT` de `server/sql.ts`) : une tâche n'attend pas sans fin. */
const LOCK_TIMEOUT = '8s'
/** Une base sur la même machine, seule jointe sans TLS : la règle de `server/sql.ts` pour la même URL. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
/** Modes de l'URL plus stricts que `require` : ils vérifient aussi le certificat, ils sont gardés. */
const VERIFYING_TLS = new Set(['verify-ca', 'verify-full'])

/**
 * L'adresse d'une tâche : `PLATFORM_DATABASE_URL` (rôle `server`) ; sans elle, l'adresse d'administration
 * (`adminDbUrl`, rôle `admin`), avec l'avertissement à écrire. `--db-url` avec `PLATFORM_DATABASE_URL` : refusé, sans
 * choix silencieux ; `PLATFORM_ADMIN_DATABASE_URL` avec elle : ignorée, et dit.
 * @param {{ flag: string | undefined, env: Record<string, string | undefined> }} options
 * @returns {{ url: string, role: 'server' | 'admin', notice?: string } | { problem: string }}
 */
export function taskDbUrl({ flag, env }) {
  const server = env[SERVER_URL_VARIABLE]?.trim() ? env[SERVER_URL_VARIABLE] : undefined
  // Un mot de passe en argument se refuse d'abord, quelle que soit l'autre adresse : seul ce refus est possible ici.
  const flagged = flag === undefined ? null : adminDbUrl({ flag, env: {} })
  if (flagged && 'problem' in flagged) return flagged
  if (server !== undefined && flag !== undefined) {
    return { problem: `deux adresses de base : ${SERVER_URL_VARIABLE} et --db-url ; la tâche tourne sous ${SERVER_URL_VARIABLE}, retirez --db-url` }
  }
  if (server !== undefined) {
    const notice = env[ADMIN_URL_VARIABLE]?.trim()
      ? `avertissement : ${ADMIN_URL_VARIABLE} n'est plus lue par cette tâche, qui tourne sous ${SERVER_URL_VARIABLE} : retirez-la de son environnement`
      : undefined
    return { url: server, role: 'server', ...(notice ? { notice } : {}) }
  }
  const admin = adminDbUrl({ flag, env })
  if ('problem' in admin) {
    const none = flag === undefined && !env[ADMIN_URL_VARIABLE]?.trim()
    return none ? { problem: `adresse de la base absente : ${SERVER_URL_VARIABLE} (la connexion du serveur de l'hôte, rôle platform_app) dans l'environnement` } : admin
  }
  return {
    url: admin.url,
    role: 'admin',
    notice: `avertissement : la tâche tourne sur la connexion d'administration, dépréciée pour elle : posez ${SERVER_URL_VARIABLE} dans son environnement, puis retirez-en l'adresse du propriétaire`,
  }
}

/**
 * La règle TLS de la connexion : celle de `server/sql.ts` sous le rôle du serveur (TLS hors de la machine locale, même
 * si l'URL dit `sslmode=disable`), celle de l'outillage sur la connexion d'administration (`ssl-option.mjs`).
 * @param {string} url
 * @param {'server' | 'admin'} role
 * @returns {{ ssl?: 'require' }}
 */
function tlsOf(url, role) {
  if (role === 'admin') return sslOption(url)
  try {
    const parsed = new URL(url)
    if (LOCAL_HOSTS.has(parsed.hostname)) return {}
    return VERIFYING_TLS.has(parsed.searchParams.get('sslmode') ?? '') ? {} : { ssl: 'require' }
  } catch {
    return { ssl: 'require' }
  }
}

/**
 * La connexion d'une tâche : une seule, sans requête préparée sous le rôle du serveur (le pooler de l'hôte en mode
 * transaction ne les garde pas, comme pour `server/sql.ts`).
 * @param {typeof import('postgres').default} connect
 * @param {{ url: string, role: 'server' | 'admin', name: string }} options
 */
export function connectTask(connect, { url, role, name }) {
  return connect(url, { max: 1, ...(role === 'server' ? { prepare: false } : {}), ...tlsOf(url, role), connection: { application_name: name } })
}

/**
 * Le geste d'une tâche, dans sa transaction : sous le rôle du serveur, elle devient `platform_server` sans personne
 * (`set_config` en local : le pooler rend la connexion sans la remettre à zéro) et borne l'attente d'un verrou ; sur la connexion d'administration,
 * le propriétaire exécute les mêmes fonctions.
 * @param {import('postgres').Sql} sql
 * @param {'server' | 'admin'} role
 * @returns {<T>(fn: (tx: import('postgres').TransactionSql) => Promise<T>) => Promise<T>}
 */
export function taskSession(sql, role) {
  return (fn) =>
    sql.begin(async (tx) => {
      if (role === 'server') {
        await tx`select pg_catalog.set_config('role', 'platform_server', true), pg_catalog.set_config('request.jwt.claims', ${RUNNER_CLAIMS}, true), pg_catalog.set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`
      }
      return fn(tx)
    })
}
