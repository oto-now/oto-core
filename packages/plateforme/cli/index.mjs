/**
 * oto-platform — la ligne de commande du paquet, pour l'application hôte qui l'installe : copie
 * et contrôle des migrations du schéma `platform` (ADR-006), préparation d'une base (ADR-012 § 1),
 * bundle du widget avec les vues de l'ERP (story widgets-dans-la-conversation), secret et réglages d'un
 * compte réel de connecteur et rechiffrement du coffre après une rotation (connecteurs-et-comptes), purge du journal et des retours au-delà de la rétention de l'hôte
 * (pseudonymisation), purge des fichiers en transit échus (fichiers-et-stockage), email groupé des commentaires
 * (parcours 5.4), lecture du journal des accords (connecteurs-et-comptes), suppression, export et import d'une organisation (administration-et-cellule), contrôle des droits du paquet en base
 * (base-et-portabilite, `grants check`, codes propres : `grants-check.mjs`), dépôt des effacements hors de la base et leur
 * rejeu après une restauration (base-et-portabilite).
 *
 * `run(argv)` rend le code de sortie : 0 succès, 1 copie ou migration refusée, préparation, build, envoi ou suppression
 * en échec, 2 usage incorrect. Appelée par `bin.mjs` (le `bin` du paquet) et par les scripts `migrations:sync`
 * et `check:migrations` du dépôt.
 */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { adminDbUrl } from './admin-url.mjs'
import { ERASURES_COMMANDS, ERASURES_OPTIONS, erasuresProblem, runErasures } from './erasures-command.mjs'
import { checkMigrations } from './migrations-check.mjs'
import { sqlFiles, syncMigrations } from './migrations-sync.mjs'
import { taskDbUrl } from './server-task.mjs'
import { USAGE } from './usage.mjs'

// Les migrations embarquées, voisines de cli/ dans le paquet installé.
const PACKAGE_MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url))

const OPTIONS = {
  from: { type: 'string' },
  to: { type: 'string' },
  file: { type: 'string', multiple: true },
  tags: { type: 'string' },
  json: { type: 'boolean' },
  'db-url': { type: 'string' },
  views: { type: 'string' },
  out: { type: 'string' },
  account: { type: 'string' },
  setting: { type: 'string', multiple: true },
  'journal-days': { type: 'string' },
  'feedback-days': { type: 'string' },
  'usage-months': { type: 'string' },
  org: { type: 'string' },
  by: { type: 'string' },
  email: { type: 'string' },
  reason: { type: 'string' },
  person: { type: 'string' },
  connector: { type: 'string' },
  yes: { type: 'boolean' },
  'without-storage': { type: 'boolean' },
  'accept-unrevoked': { type: 'boolean' },
  namespace: { type: 'string' },
  version: { type: 'string', multiple: true },
  place: { type: 'string' },
  origin: { type: 'string', multiple: true },
  strict: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  'private-space': { type: 'string' },
  contact: { type: 'string' },
  request: { type: 'string' },
  'public-key': { type: 'string' },
  'lift-block': { type: 'boolean' },
  in: { type: 'string' },
  prefix: { type: 'string' },
  name: { type: 'string' },
  admin: { type: 'string', multiple: true },
  declaration: { type: 'string' },
  apply: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  ...ERASURES_OPTIONS,
}
// Options de chaque sous-commande : celle d'une autre y est une option inconnue.
const COMMANDS = {
  migrations: { sync: ['from', 'to'], check: ['file', 'tags', 'json'], apply: ['db-url'] },
  db: { prepare: ['db-url'] },
  widgets: { build: ['views', 'out'] },
  accounts: { secret: ['db-url', 'account', 'setting'], reseal: ['db-url', 'yes'] },
  journal: { purge: ['db-url', 'journal-days', 'feedback-days', 'usage-months'] },
  transit: { purge: ['db-url'] },
  storage: { check: ['origin'] },
  comments: { notify: ['db-url'] },
  origins: { forget: ['db-url', 'org', 'yes'] },
  agreements: { read: ['db-url', 'by', 'person', 'org', 'connector'], count: ['db-url', 'by', 'connector', 'version'] },
  org: {
    delete: ['db-url', 'org', 'by', 'yes', 'without-storage', 'accept-unrevoked'],
    export: ['db-url', 'org', 'out', 'by', 'public-key', 'reason', 'request', 'contact', 'private-space', 'dry-run', 'without-storage'],
    import: ['db-url', 'in', 'org', 'prefix', 'name', 'admin', 'by', 'yes', 'without-storage'],
  },
  access: { open: ['db-url', 'org', 'email', 'reason', 'by', 'yes'], allow: ['db-url', 'org', 'request', 'by', 'yes'], date: ['db-url', 'by', 'yes'], leave: ['db-url', 'email', 'by', 'yes'], 'own-org': ['db-url', 'org', 'lift-block', 'by', 'yes'], count: ['db-url'] },
  'private-connector': { 'purge-version': ['db-url', 'org', 'namespace', 'version', 'place', 'by', 'yes'] },
  connectors: { activate: ['db-url', 'org', 'by', 'declaration', 'apply'] },
  grants: { check: ['strict'] },
  erasures: ERASURES_COMMANDS,
}

// Les tâches planifiées sous le rôle du serveur (`server-task.mjs`) : leur adresse est d'abord PLATFORM_DATABASE_URL.
const SERVER_TASKS = new Set(['journal purge', 'transit purge', 'comments notify'])

/** Usage incorrect : le problème nommé sur stderr, puis l'usage, code 2. */
class UsageError extends Error {}

/** Nomme l'option en cause d'une erreur de `parseArgs`, dont le message est en anglais. */
function usageErrorOf(error) {
  if (error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
    const option = error.message.match(/'(-[^'\s]*)'/)?.[1]
    return new UsageError(option ? `option inconnue « ${option} »` : 'option inconnue')
  }
  if (error.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
    const option = error.message.match(/--[\w-]+/)?.[0]
    if (!option) return new UsageError('option sans valeur')
    const takesNoValue = OPTIONS[option.slice(2)]?.type === 'boolean'
    return new UsageError(takesNoValue ? `l'option « ${option} » ne prend pas de valeur` : `l'option « ${option} » attend une valeur`)
  }
  return error
}

function parse(argv, env) {
  let parsed
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, strict: true, allowPositionals: true })
  } catch (error) {
    throw usageErrorOf(error)
  }
  const { values, positionals } = parsed
  if (values.help) return { help: true }
  const [command, subcommand, ...rest] = positionals
  if (!command) throw new UsageError('commande manquante')
  if (!Object.hasOwn(COMMANDS, command)) throw new UsageError(`commande inconnue « ${command} »`)
  const subcommands = COMMANDS[command]
  const names = Object.keys(subcommands).join(' ou ')
  if (!subcommand) throw new UsageError(`sous-commande manquante après « ${command} » (${names})`)
  if (!Object.hasOwn(subcommands, subcommand)) throw new UsageError(`sous-commande inconnue « ${subcommand} »`)
  // Seule `connectors activate` prend un argument : le nom du connecteur.
  const [connector, extra] = command === 'connectors' ? rest : [undefined, ...rest]
  if (extra !== undefined) throw new UsageError(`argument en trop « ${extra} »`)
  for (const [name, value] of Object.entries(values)) {
    if (!subcommands[subcommand].includes(name)) throw new UsageError(`option « --${name} » inconnue de « ${command} ${subcommand} »`)
    if (value === '' || (Array.isArray(value) && value.includes(''))) throw new UsageError(`l'option « --${name} » attend une valeur`)
  }
  if (values.tags !== undefined && !values.tags.split(',').every((tag) => tag.trim())) throw new UsageError(`l'option « --tags » attend des étiquettes séparées par des virgules`)
  if (command === 'accounts' && subcommand === 'secret' && !values.account) throw new UsageError('« accounts secret » attend --account <id>')
  if (command === 'origins' && !values.org) throw new UsageError('« origins forget » attend --org <slug>')
  if (command === 'agreements' && subcommand === 'count' && (!values.by || !values.connector || values.version?.length !== 1)) {
    throw new UsageError('« agreements count » attend --by <email>, --connector <nom> et --version <version courante>, une fois')
  }
  if (command === 'agreements' && subcommand === 'read' && (!values.by || !(values.person || values.org))) throw new UsageError('« agreements read » attend --by <email>, et --person <email ou id> ou --org <slug ou id>')
  if (command === 'org' && !values.org) throw new UsageError(`« org ${subcommand} » attend --org <slug>`)
  if (command === 'org' && values.yes && !values.by) throw new UsageError(`« org ${subcommand} --yes » attend --by <email>`)
  if (command === 'org' && subcommand === 'import' && (!values.in || !values.prefix)) throw new UsageError('« org import » attend --in <dossier> et --prefix <préfixe>')
  if (command === 'access' && subcommand === 'open' && (!values.org || !values.email || !values.reason?.trim())) throw new UsageError('« access open » attend --org <slug>, --email <collègue> et --reason <motif>')
  if (command === 'access' && subcommand === 'allow' && (!values.org || !values.request?.trim())) throw new UsageError('« access allow » attend --org <slug> et --request <référence de la demande écrite du client>')
  if (command === 'access' && subcommand === 'leave' && !values.email) throw new UsageError('« access leave » attend --email <collègue qui part>')
  if (command === 'access' && subcommand === 'own-org' && !values.org) throw new UsageError('« access own-org » attend --org <slug>')
  if (command === 'access' && values.yes && !values.by) throw new UsageError(`« access ${subcommand} --yes » attend --by <email>`)
  if (command === 'private-connector' && (!values.org || !values.namespace || !values.version)) {
    throw new UsageError('« private-connector purge-version » attend --org <slug>, --namespace <custom_…> et --version <n>')
  }
  if (command === 'private-connector' && values.yes && !values.by) throw new UsageError('« private-connector purge-version --yes » attend --by <email>')
  if (command === 'connectors' && !(connector && values.org && values.by && values.declaration)) throw new UsageError('« connectors activate » attend <nom>, --org <slug>, --by <email> et --declaration <module>')
  if (command === 'storage' && !values.origin?.every((origin) => URL.canParse(origin) && new URL(origin).origin === origin)) throw new UsageError('« storage check » attend --origin <https://adresse de l’application>, sans chemin ni barre finale')
  const problem = command === 'erasures' ? erasuresProblem(subcommand, values) : null
  if (problem) throw new UsageError(problem)
  if (command === 'widgets' && (!values.views || !values.out)) throw new UsageError('« widgets build » attend --views <dossier> et --out <fichier>')
  // Une commande à connexion d'administration : celle qui admet --db-url (`admin-url.mjs`), sauf les tâches du serveur.
  if (!subcommands[subcommand].includes('db-url')) return { command, subcommand, ...values }
  const task = SERVER_TASKS.has(`${command} ${subcommand}`)
  const address = task ? taskDbUrl({ flag: values['db-url'], env }) : adminDbUrl({ flag: values['db-url'], env })
  if ('problem' in address) throw new UsageError(`« ${command} ${subcommand} » : ${address.problem}`)
  return { command, subcommand, ...values, ...(command === 'connectors' ? { connector } : {}), dbUrl: address.url, dbRole: address.role, notice: address.notice }
}

/** Les trois commandes d'une organisation, chargées à la demande comme `db prepare` : le pilote Postgres et le client du stockage ne servent qu'ici. */
async function runOrg(options) {
  const { org: slug, by, out, reason, request, 'public-key': publicKey } = options
  const common = {
    dbUrl: options.dbUrl,
    withoutStorage: options['without-storage'] === true,
    env: process.env,
    print: (line) => console.log(line),
    printError: (line) => console.error(line),
  }
  if (options.subcommand === 'export') {
    const { orgExportCommand } = await import('./org-export.mjs')
    return orgExportCommand({ ...common, request: { slug, out, by, reason, request, publicKey, contact: options.contact, privateSpace: options['private-space'], dryRun: options['dry-run'] === true } })
  }
  if (options.subcommand === 'import') {
    const { orgImportCommand } = await import('./org-import.mjs')
    return orgImportCommand({ ...common, request: { dir: options.in, slug, prefix: options.prefix, name: options.name, admins: options.admin, by, apply: options.yes === true } })
  }
  const { orgDeleteCommand } = await import('./org-delete.mjs')
  return orgDeleteCommand({ ...common, org: slug, by, yes: options.yes === true, acceptUnrevoked: options['accept-unrevoked'] === true })
}

export async function run(argv) {
  let options
  try {
    options = parse(argv, process.env)
  } catch (error) {
    if (!(error instanceof UsageError)) throw error
    console.error(`oto-platform : ${error.message}\n\n${USAGE}`)
    return 2
  }
  if (options.help) {
    console.log(USAGE)
    return 0
  }
  if (options.notice) console.error(`${options.command} ${options.subcommand} : ${options.notice}`)
  if (options.command === 'db') {
    // Chargé à la demande : le pilote Postgres ne sert qu'ici, pas à la copie ni au contrôle.
    const { prepareDatabase } = await import('./db-prepare.mjs')
    return prepareDatabase({ dbUrl: options.dbUrl, password: process.env.PLATFORM_APP_PASSWORD, print: (line) => console.log(line), printError: (line) => console.error(line) })
  }
  if (options.command === 'migrations' && options.subcommand === 'apply') {
    // Chargé à la demande, comme `db prepare` : le pilote Postgres ne sert qu'ici.
    const { applyMigrations } = await import('./migrations-apply.mjs')
    return applyMigrations({ dbUrl: options.dbUrl, from: PACKAGE_MIGRATIONS, print: (line) => console.log(line), printError: (line) => console.error(line) })
  }
  if (options.command === 'accounts' && options.subcommand === 'reseal') {
    // Chargé à la demande, comme `db prepare` : le pilote Postgres ne sert qu'ici. Une ligne : le fichier est au plafond.
    const { resealCommand } = await import('./account-reseal.mjs')
    return resealCommand({ dbUrl: options.dbUrl, yes: options.yes === true, env: process.env, print: (line) => console.log(line), printError: (line) => console.error(line) })
  }
  if (options.command === 'accounts') {
    // Chargé à la demande, comme `db prepare` : le pilote Postgres ne sert qu'ici.
    const { readStdin, setAccountSecretCommand } = await import('./account-secret.mjs')
    return setAccountSecretCommand({
      dbUrl: options.dbUrl,
      account: options.account,
      settings: options.setting ?? [],
      env: process.env,
      readSecret: () => readStdin(),
      print: (line) => console.log(line),
      printError: (line) => console.error(line),
    })
  }
  if (options.command === 'journal') {
    // Chargé à la demande, comme `db prepare` : le pilote Postgres ne sert qu'ici.
    const { purgeCommand } = await import('./purge.mjs')
    return purgeCommand({
      dbUrl: options.dbUrl,
      role: options.dbRole,
      journalDays: options['journal-days'],
      feedbackDays: options['feedback-days'],
      usageMonths: options['usage-months'],
      print: (line) => console.log(line),
      printError: (line) => console.error(line),
    })
  }
  if (options.command === 'transit') {
    // Chargé à la demande, comme `db prepare` : le pilote Postgres et le client du stockage ne servent qu'ici.
    const { transitPurgeCommand } = await import('./transit-purge.mjs')
    return transitPurgeCommand({ dbUrl: options.dbUrl, role: options.dbRole, env: process.env, print: (line) => console.log(line), printError: (line) => console.error(line) })
  }
  if (options.command === 'storage') {
    const { storageCheckCommand } = await import('./storage-check.mjs')
    return storageCheckCommand({ origins: options.origin, env: process.env, print: (line) => console.log(line), printError: (line) => console.error(line) })
  }
  if (options.command === 'comments') {
    // Chargé à la demande, comme `db prepare` : le pilote Postgres et le client SMTP ne servent qu'ici.
    const { commentsNotifyCommand } = await import('./comments-notify.mjs')
    return commentsNotifyCommand({
      dbUrl: options.dbUrl,
      role: options.dbRole,
      env: process.env,
      print: (line) => console.log(line),
      printError: (line) => console.error(line),
    })
  }
  if (options.command === 'origins') {
    // Chargé à la demande, comme `db prepare` : le pilote Postgres ne sert qu'ici.
    const { readStdin } = await import('./account-secret.mjs')
    const { originsForgetCommand } = await import('./origins-forget.mjs')
    return originsForgetCommand({
      dbUrl: options.dbUrl,
      org: options.org,
      yes: options.yes === true,
      readName: () => readStdin(),
      print: (line) => console.log(line),
      printError: (line) => console.error(line),
    })
  }
  if (options.command === 'agreements' && options.subcommand === 'count') {
    const { agreementsCountCommand } = await import('./agreements-count.mjs')
    const { dbUrl, by, connector, version } = options
    return agreementsCountCommand({ dbUrl, by, connector, version: version[0], print: (line) => console.log(line), printError: (line) => console.error(line) })
  }
  if (options.command === 'agreements') {
    // Chargé à la demande, comme `db prepare` : le pilote Postgres ne sert qu'ici.
    const { agreementsReadCommand } = await import('./agreements-read.mjs')
    const { dbUrl, by, person, org, connector } = options
    return agreementsReadCommand({ dbUrl, by, person, org, connector, print: (line) => console.log(line), printError: (line) => console.error(line) })
  }
  if (options.command === 'org') return runOrg(options)
  if (options.command === 'access') {
    // Chargé à la demande, comme `db prepare` : le pilote Postgres ne sert qu'ici.
    const { accessCommand } = await import('./platform-access.mjs')
    return accessCommand({ ...options, yes: options.yes === true, print: (line) => console.log(line), printError: (line) => console.error(line) })
  }
  if (options.command === 'private-connector') {
    // Chargé à la demande, comme `db prepare` : le pilote Postgres ne sert qu'ici.
    const { privateConnectorPurgeCommand } = await import('./private-connector-purge.mjs')
    return privateConnectorPurgeCommand({
      dbUrl: options.dbUrl,
      org: options.org,
      namespace: options.namespace,
      version: options.version,
      place: options.place,
      by: options.by,
      yes: options.yes === true,
      print: (line) => console.log(line),
      printError: (line) => console.error(line),
    })
  }
  if (options.command === 'connectors') {
    // Chargé à la demande, comme `db prepare` : le pilote Postgres ne sert qu'ici.
    const { connectorsActivateCommand } = await import('./connectors-activate.mjs')
    return connectorsActivateCommand({ ...options, apply: options.apply === true, print: (line) => console.log(line), printError: (line) => console.error(line) })
  }
  if (options.command === 'grants') {
    // La connexion du serveur, jamais celle du propriétaire : le contrôle ne fait que lire (`grants-check.mjs`).
    const dbUrl = process.env.PLATFORM_DATABASE_URL?.trim()
    if (!dbUrl) {
      console.error(`oto-platform : « grants check » : adresse de la base absente : PLATFORM_DATABASE_URL (la connexion du serveur de l'hôte, rôle platform_app) dans l'environnement\n\n${USAGE}`)
      return 2
    }
    const { grantsCheckCommand } = await import('./grants-check.mjs')
    return grantsCheckCommand({ dbUrl, strict: options.strict === true, print: (line) => console.log(line), printError: (line) => console.error(line) })
  }
  if (options.command === 'erasures') return runErasures(options)
  if (options.command === 'widgets') {
    const { buildWidgets } = await import('./widgets.mjs')
    return buildWidgets({ views: options.views, out: options.out, print: (line) => console.log(line), printError: (line) => console.error(line) })
  }
  if (options.subcommand === 'sync') {
    return syncMigrations({ from: options.from ?? PACKAGE_MIGRATIONS, to: options.to ?? 'supabase/migrations' })
  }
  const files = options.file ?? sqlFiles(PACKAGE_MIGRATIONS).map((file) => join(PACKAGE_MIGRATIONS, file))
  const tags = options.tags?.split(',').map((tag) => tag.trim())
  const notes = options.file ? null : join(PACKAGE_MIGRATIONS, 'notes')
  return checkMigrations({ files, notes, tags, json: options.json === true })
}
