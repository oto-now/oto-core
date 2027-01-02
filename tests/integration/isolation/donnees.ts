// Données de la suite d'isolation (E09-S05), sur une vraie base : deux organisations semées par le
// script Démo en mode OIDC (`pnpm demo:seed --slug t<8 hex> --user <identifiant>`, H121, E11-S14), A et
// B, chacune avec sa personne administratrice passée au script comme personne E2E (`a` pour A, `b` pour B) ; les
// marqueurs de B (AC6, AC12) posés par le service `write` sous la session de `b`, le tableau et les
// lignes par les aides de `tests/helpers/plateforme.ts` (aucun service ne crée un tableau avant
// E07-S04) ; une ligne de B dans chaque table que le script ne remplit pas (AC3 : une table vide ne
// prouve rien) ; `c`, administratrice d'A et de B (le cas où seule l'adresse sépare, HN-E09S05-3) ; `p`,
// de l'équipe plateforme, avec un accès en cours à A seulement et un accès révoqué à B. La connexion
// d'administration sert ici seulement : préparation, relecture, nettoyage. Depuis E01-S10 f2, chaque
// personne lit et écrit `platform` par la face SQL sous son appelant (`clientOf`, `asCaller`), plus par
// PostgREST ; ses jetons ne servent qu'aux portes (`sessionOf`). Suite portable (E11-S14) : personnes sans
// compte, jetons signés localement (`tests/helpers/session-locale.ts`), aucun compte de Supabase Auth.
import { execFile } from "child_process"
import path from "path"
import { promisify } from "util"
import type { Json } from "../../../packages/plateforme/server/database"
import type { PlatformDb } from "../../../packages/plateforme/server/db"
import type { Tx } from "../../../packages/plateforme/server/sql"
import { resolveIdentity } from "../../../packages/plateforme/server/identity"
import { isJsonObject } from "../../../packages/plateforme/server/json"
import { writeNode } from "../../../packages/plateforme/server/nodes/write"
import { hex } from "../../helpers/plateforme"
import { packagePolicies, platformTables } from "../../helpers/platform-tables"
import { ERP_BINDING } from "../../helpers/private-connectors"
import { createLocalFixtures, type LocalFixtures } from "../../helpers/session-locale"
import { asCaller, testAdminSql, type SqlUser, type TestSql } from "../../helpers/sql"

const execFileAsync = promisify(execFile)
const SEED = path.resolve(__dirname, "../../../scripts/demo-seed.mjs")
// Un passage du script : 7,4 s mesurées le 2026-09-25 ; marge pour la machine partagée.
const SEED_TIMEOUT = 120_000
/** Posée, le script Démo passe en mode OIDC : sa seule présence compte, aucun émetteur n'est joint. */
const OIDC_ISSUER = "https://issuer.example.invalid/oidc"

/** Domaines de travail de B, autres que ceux du script Démo (AC8 : la liste d'A ne cite pas ceux de B). */
const DOMAINS_B = "logistics, delivery planning"

/**
 * La date des commentaires de B, plus ancienne que B : l'email groupé les laisse. La base est partagée, et le passage d'une
 * autre suite marquerait sinon comme envoyés ceux qui concernent `c` : B relue ne serait plus la même.
 */
const BEFORE_B = "2020-01-01T00:00:00Z"

/** Les marqueurs de B (AC6, AC12) : chemins, titres et mots qui n'existent que chez B. */
export const MARKERS = {
  folder: { path: "exploitation", title: "Exploitation" },
  page: { path: "zz_marqueur_delta", title: "ZZ Marqueur Delta", word: "zzdeltabloc" },
  procedure: { path: "exploitation/planifier_tournees", title: "Planifier les tournées de livraison", phrase: "Planifie les tournées de livraison" },
  table: { path: "exploitation/tournees", title: "Tournées de livraison", key: "T-001" },
  /** Une ligne de B au chemin commun aux deux organisations (le tableau du script Démo). */
  row: { table: "ventes/suivi_prospects", key: "zz-delta-only" },
} as const

/** Rattachement d'une table sans `org_id` à son organisation, par sa ligne parente (AC3). */
const PARENTS: Readonly<Record<string, { table: string; column: string }>> = {
  team_members: { table: "teams", column: "team_id" },
  invitation_teams: { table: "invitations", column: "invitation_id" },
  node_versions: { table: "nodes", column: "node_id" },
  node_drafts: { table: "nodes", column: "node_id" },
  node_origins: { table: "nodes", column: "node_id" },
  row_origins: { table: "blocks", column: "block_id" },
}

/**
 * Sans organisation : l'équipe plateforme, lue à part (AC5) ; les correspondances d'émetteur (E01-S11), lues par leur
 * personne ; les connecteurs de l'hôte, lus par tous (prise des connecteurs) ; les identifiants libérés en attente de
 * suppression chez le tiers, lus par le rôle du serveur seul (sièges des connecteurs).
 */
const WITHOUT_ORG: readonly string[] = ["platform_staff", "identities", "connectors", "hosted_releases", "staff_closed_connectors", "former_platform_staff", "confirmation_uses", "terms_texts", "erasures", "erasures_origin"]

export type Place = { id: string; slug: string; prefix: string; name: string; host: string; domains: string }
export type Who = "a" | "b" | "c" | "p"
export type Row = Record<string, unknown>
/** Une organisation et les ids de ses lignes parentes (`teams`, `nodes`), pour les tables qui s'y rattachent. */
export type Scope = { org: string; parents: Record<string, string[]> }

type Attachment =
  | { kind: "org"; column: string }
  | { kind: "parent"; column: string; parent: string }
  | { kind: "none" }
  | { kind: "unknown" }

/**
 * L'organisation d'une ligne (AC3) : `id` pour `orgs`, `org_id`, sinon sa ligne parente (`PARENTS`) ;
 * aucune pour les tables de `WITHOUT_ORG` (`platform_staff`, `identities`) ; inconnue pour toute autre table, que la suite nomme en échouant.
 */
function attachmentOf(table: string, columns: readonly string[]): Attachment {
  if (table === "orgs") return { kind: "org", column: "id" }
  if (columns.includes("org_id")) return { kind: "org", column: "org_id" }
  const parent = PARENTS[table]
  if (parent) return { kind: "parent", column: parent.column, parent: parent.table }
  return WITHOUT_ORG.includes(table) ? { kind: "none" } : { kind: "unknown" }
}

/** Clé d'une ligne, colonnes de sa clé primaire jointes. */
export const keyOf = (primaryKey: readonly string[], row: Row) => primaryKey.map((column) => String(row[column])).join("/")

export type Isolation = Awaited<ReturnType<typeof build>>

/**
 * Le script Démo sur `slug`, en mode OIDC : la personne passée par `--user` et son email comme personne E2E,
 * sans compte (l'environnement du processus l'emporte sur `.env.local`).
 */
async function seedDemo(slug: string, admin: SqlUser): Promise<void> {
  await execFileAsync(process.execPath, [SEED, "--slug", slug, "--user", admin.id], {
    timeout: SEED_TIMEOUT,
    env: { ...process.env, PLATFORM_OIDC_ISSUER: OIDC_ISSUER, E2E_USER_EMAIL: admin.email },
  })
}

/** `settings` d'une organisation, objet JSON ou rien. */
function settingsOf(value: Json | undefined): { [key: string]: Json | undefined } {
  return isJsonObject(value) ? { ...value } : {}
}

/**
 * A et B semées en même temps, chaque organisation enregistrée pour le nettoyage, script en échec
 * compris ; puis les domaines de travail de B changés : le script pose les mêmes aux deux.
 */
async function seedBoth(fx: LocalFixtures, admin: TestSql, admins: { a: SqlUser; b: SqlUser }): Promise<{ a: Place; b: Place }> {
  const slugs = { a: `t${hex(4)}`, b: `t${hex(4)}` }
  const seeded = await Promise.allSettled([seedDemo(slugs.a, admins.a), seedDemo(slugs.b, admins.b)])
  const orgs = await admin<{ id: string; slug: string; prefix: string; name: string; settings: Json }[]>`
    select id, slug, prefix, name, settings from platform.orgs where slug in ${admin([slugs.a, slugs.b])}`
  for (const org of orgs) fx.trackOrg(org.id)
  const failed = seeded.find((outcome) => outcome.status === "rejected")
  if (failed) throw failed.reason
  const place = (slug: string): Place => {
    const org = orgs.find((row) => row.slug === slug)
    if (!org) throw new Error(`organisation ${slug} absente après le script Démo`)
    return { id: org.id, slug, prefix: org.prefix, name: org.name, host: `${slug}.localhost`, domains: String(settingsOf(org.settings).domains ?? "") }
  }
  const b = place(slugs.b)
  const settings = { ...settingsOf(orgs.find((org) => org.id === b.id)?.settings), domains: DOMAINS_B }
  await admin`update platform.orgs set settings = ${admin.json(JSON.parse(JSON.stringify(settings)))} where id = ${b.id}`
  await admin`update platform.comments set created_at = ${BEFORE_B} where org_id = ${b.id}`
  return { a: place(slugs.a), b: { ...b, domains: DOMAINS_B } }
}

async function build(fx: LocalFixtures, admin: TestSql) {
  const [tables, people] = await Promise.all([
    platformTables(),
    Promise.all([
      fx.createUser({ fullName: "Alice Acme" }),
      fx.createUser({ fullName: "Bruno Delta" }),
      fx.createUser({ fullName: "Camille Deux" }),
      fx.createUser({ fullName: "Pia Plateforme" }),
    ]).then(([a, b, c, p]) => ({ a, b, c, p })),
  ])
  const schema = packagePolicies()
  const { a, b } = await seedBoth(fx, admin, people)

  await fx.addMember(a.id, people.c.id, { role: "admin", profile: { name: "Camille Deux" } })
  await fx.addMember(b.id, people.c.id, { role: "admin", profile: { name: "Camille Deux" } })
  await fx.makeStaff(people.p.id)
  await fx.grantPlatformAccess(a.id, people.p.id, people.p.id)

  const sessions = new Map<Who, Promise<{ accessToken: string }>>()
  /** Le jeton de la personne, signé localement : pour les portes (API, MCP), que l'API vérifie par `fx.verifyToken`. */
  const sessionOf = (who: Who) => {
    const known = sessions.get(who) ?? fx.sessionFor(people[who])
    sessions.set(who, known)
    return known
  }
  /** Le client du paquet de la personne, face SQL sous son appelant : ses lectures et écritures de `platform`, sous RLS. */
  const clientOf = (who: Who): PlatformDb => asCaller(people[who].id, people[who].email)

  const markers = await seedMarkers(fx, admin, { b, admin: people.b })
  const rows = await seedRows(fx, admin, { b, people })

  async function scopeOf(org: string): Promise<Scope> {
    const parentTables = [...new Set(Object.values(PARENTS).map((parent) => parent.table))]
    const read = await Promise.all(
      parentTables.map(async (table) => {
        const found = await admin<{ id: string }[]>`select id from ${admin(`platform.${table}`)} where org_id = ${org}`
        return [table, found.map((row) => String(row.id))] as const
      }),
    )
    return { org, parents: Object.fromEntries(read) }
  }

  const attachments = Object.fromEntries(Object.keys(tables).map((table) => [table, attachmentOf(table, tables[table].columns)]))

  /**
   * Les lignes de l'organisation dans une table, lues par `sql` (la connexion d'administration, ou la
   * transaction d'une personne) : par son rattachement (AC3). Table et colonnes : celles du projet.
   */
  function rowsOf(sql: Tx | TestSql, table: string, scope: Scope, columns: readonly string[]) {
    const attached = attachments[table]
    const from = sql`select ${sql([...columns])} from ${sql(`platform.${table}`)}`
    if (attached?.kind === "org") return sql<Row[]>`${from} where ${sql(attached.column)} = ${scope.org}`
    if (attached?.kind === "parent") {
      const parents = scope.parents[attached.parent] ?? []
      return sql<Row[]>`${from} where ${sql(attached.column)} = any(${parents}::uuid[])`
    }
    throw new Error(`${table} n'a pas d'organisation connue`)
  }

  /** Les tables du projet qui ont une organisation, dans l'ordre de la spécification. */
  const orgTables = Object.keys(tables).filter((table) => ["org", "parent"].includes(attachments[table].kind))

  /**
   * Les lignes de l'organisation, table par table, relues par la connexion d'administration et rangées par
   * clé : les colonnes que posent les migrations du paquet et que le projet sert (une colonne d'une
   * migration appliquée au projet mais pas encore sur `main` n'y entre pas).
   */
  async function snapshot(org: string): Promise<Record<string, Row[]>> {
    const scope = await scopeOf(org)
    const read = await Promise.all(
      orgTables.map(async (table) => {
        const known = new Set(tables[table].columns)
        const columns = (schema[table]?.columns ?? tables[table].columns).filter((column) => known.has(column))
        const found = await rowsOf(admin, table, scope, columns)
        const key = tables[table].primaryKey
        return [table, [...found].sort((left, right) => keyOf(key, left).localeCompare(keyOf(key, right)))] as const
      }),
    )
    return Object.fromEntries(read)
  }

  return {
    fx,
    admin,
    a,
    b,
    people,
    ids: { ...markers, ...rows },
    tables,
    schema,
    attachments,
    orgTables,
    sessionOf,
    clientOf,
    scopeOf,
    rowsOf,
    snapshot,
  }
}

/**
 * Les marqueurs de B : le dossier `exploitation`, la procédure et la page témoin écrits et publiés par
 * `writeNode` sous la session de `b` (une page qui porte le mot témoin et un lien vers le tableau :
 * une ligne `links`) ; le tableau `exploitation/tournees` et sa ligne par les aides ; la ligne
 * `zz-delta-only` dans le tableau du script Démo ; un brouillon ouvert sur la page témoin, avec un
 * bloc `draft` ajouté (AC11).
 */
async function seedMarkers(fx: LocalFixtures, admin: TestSql, of: { b: Place; admin: SqlUser }) {
  const { b } = of
  const db = asCaller(of.admin.id, of.admin.email)
  const identity = await resolveIdentity(db, b.host, { userId: of.admin.id, email: of.admin.email })
  const write = (input: Record<string, unknown>) => writeNode(db, identity, { ...input, publish: true }, { kind: "human" })

  await write({ path: MARKERS.folder.path, title: MARKERS.folder.title, summary: "La logistique de B : tournées et chauffeurs." })
  const folder = await fx.nodeId(b.id, MARKERS.folder.path)
  const table = await fx.createNode(b.id, { parentId: folder, path: MARKERS.table.path, kind: "table", title: MARKERS.table.title, summary: "Les tournées de livraison de B." })
  await fx.publishBlocks(table, [], { meta: { columns: [{ name: "ref", type: "text", required: true }, { name: "chauffeur", type: "text" }], key: "ref", closed: false } })
  const [tableRow] = await fx.addRows(table, [{ key: MARKERS.table.key, data: { ref: MARKERS.table.key, chauffeur: "Nadia Ferrand" } }])
  await write({
    path: MARKERS.procedure.path,
    kind: "procedure",
    title: MARKERS.procedure.title,
    summary: `${MARKERS.procedure.phrase} de la semaine. Se demande aussi : « prépare les tournées ».`,
    ops: [{ op: "add_section", section: "Étapes", text: "1. Lister les livraisons du jour.\n2. Grouper les arrêts par commune." }],
  })
  await write({
    path: MARKERS.page.path,
    title: MARKERS.page.title,
    summary: "Page témoin de l'organisation B.",
    ops: [{ op: "add_section", section: "Témoin", text: `Le mot ${MARKERS.page.word} n'existe que chez B. Voir [[${MARKERS.table.path}]].` }],
  })
  const page = await fx.nodeId(b.id, MARKERS.page.path)
  const suivi = await fx.nodeId(b.id, MARKERS.row.table)
  await fx.addRows(suivi, [{ key: MARKERS.row.key, data: { ref: MARKERS.row.key, entreprise: "Témoin de B", statut: "à traiter" } }])
  const published = await admin<{ id: string; text: string | null }[]>`select id, text from platform.blocks where node_id = ${page} and state = 'published'`
  const publishedBlock = published.find((block) => block.text?.includes(MARKERS.page.word))?.id
  if (!publishedBlock) throw new Error("bloc témoin de B absent")
  await admin`select * from platform.open_draft(${page})`
  const [draft] = await admin<{ id: string }[]>`
    insert into platform.blocks (org_id, node_id, state, position, type, text)
    values (${b.id}, ${page}, 'draft', 99999, 'paragraph', 'Brouillon de B, jamais publié.') returning id`
  return { table, tableRow, page, publishedBlock, draftBlock: draft.id, suivi }
}

/** La seule ligne d'une lecture de la connexion d'administration ; aucune : l'opération nommée en échec. */
async function one<T>(query: PromiseLike<readonly T[]>, what: string): Promise<T> {
  const [row] = await query
  if (!row) throw new Error(`${what} failed: no row`)
  return row
}

/**
 * Une ligne de B dans chaque table que le script Démo ne remplit pas (AC3) : ancien chemin, invitation,
 * accès plateforme révoqué de `p`, journal admin, `ctx` et journal, compte et envoi simulés, demande de consentement, quatrième retour
 * (le script en pose trois dans chaque organisation : `FB-0004` n'existe que chez B).
 */
async function seedRows(fx: LocalFixtures, admin: TestSql, of: { b: Place; people: Record<Who, SqlUser> }) {
  const { b, people } = of
  const table = await fx.nodeId(b.id, MARKERS.table.path)
  await admin`insert into platform.node_aliases (org_id, old_path, node_id) values (${b.id}, 'exploitation/ancien_suivi', ${table})`
  const invitation = await one(
    admin<{ id: string }[]>`insert into platform.invitations (org_id, email, invited_by) values (${b.id}, ${`test-${hex(6)}@example.invalid`}, ${people.b.id}) returning id`,
    "invitation of B insert",
  )
  const grant = await one(
    admin<{ id: string }[]>`
      insert into platform.platform_grants (org_id, user_id, granted_by, revoked_at, revoked_by)
      values (${b.id}, ${people.p.id}, ${people.p.id}, now(), ${people.p.id}) returning id`,
    "revoked grant of B insert",
  )
  await admin`insert into platform.admin_journal (org_id, user_id, method) values (${b.id}, ${people.b.id}, 'tools/call')`
  await admin`insert into platform.platform_orgs (org_id) values (${b.id})`
  await admin`insert into platform.platform_access_blocks (org_id, blocked_by, origin, lifted_at) values (${b.id}, ${people.b.id}, 'access', now())`
  await fx.seedCtxJournal({ id: b.id }, people.b, [{ tool: `${b.prefix}_read`, target: MARKERS.page.path }])
  await admin`insert into platform.connector_activations (org_id, connector, state, activated_by) values (${b.id}, 'mail', 'active', ${people.b.id})`
  const account = await one(
    admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode)
      values (${b.id}, 'mail', 'user', ${people.b.id}, 'Mail Ventes', 'simule') returning id`,
    "account of B insert",
  )
  await admin`
    insert into platform.sim_outbox (org_id, account_id, connector, function, payload, created_by)
    values (${b.id}, ${account.id}, 'mail', 'mail.create_draft', ${admin.json({ to: "tournees@example.invalid" })}, ${people.b.id})`
  // Une ligne réglée du grand livre de la clé de l'hôte de B : écrite par le serveur seul, lue par aucune session.
  await admin`
    insert into platform.usage_ledger (call_id, org_id, user_id, account_id, connector, function, unit, worst, quantity, state, settled_from, expires_at, settled_at)
    values (gen_random_uuid(), ${b.id}, ${people.b.id}, ${account.id}, 'mail', 'mail.create_draft', 'requests', 1, 1, 'settled', 'requests', now(), now())`
  const ticket = await one(
    admin<{ number: number }[]>`
      insert into platform.feedback (org_id, user_id, type, text, number) values (${b.id}, ${people.b.id}, 'gap', 'Il manque la carte des tournées.', 0) returning number`,
    "feedback of B insert",
  )
  // Le lien public de B (E05-S10, ADR-013 ; jeton tiré par la base).
  await admin`insert into platform.node_shares (org_id, node_id, created_by) values (${b.id}, ${table}, ${people.b.id})`
  // Une vue du tableau de B à l'écran (1.4.13) : une ligne par page, personne et jour.
  await admin`insert into platform.node_views (org_id, node_id, user_id) values (${b.id}, ${table}, ${people.b.id})`
  // L'origine du tableau de B et de ses lignes, reprises d'une autre plateforme (`20261229101500`) : écrite par les fonctions de l'import seules.
  await admin`insert into platform.node_origins (node_id, created_at, created_by, revision) values (${table}, now(), 'Ancien outil de B', 1)`
  await admin`
    insert into platform.row_origins (block_id, created_at, created_by, revision)
    select id, now(), 'Ancien outil de B', revision from platform.blocks where node_id = ${table} and state = 'published' and type = 'row'`
  // Une source d'une page de B, son tableau (`20270102083000`) : écrite par `set_citations` et le cycle du brouillon seuls.
  await admin`insert into platform.citations (org_id, node_id, state, position, target_node_id) values (${b.id}, ${await fx.nodeId(b.id, MARKERS.page.path)}, 'published', 1, ${table})`
  // Un favori de B sur son tableau (`20261229193100`).
  await admin`insert into platform.node_favorites (org_id, user_id, node_id) values (${b.id}, ${people.b.id}, ${table})`
  // Un fil de commentaires de B sur son tableau et son premier commentaire (`20261112090000`).
  const thread = await one(
    admin<{ id: string }[]>`insert into platform.comment_threads (org_id, node_id, created_by) values (${b.id}, ${table}, ${people.b.id}) returning id`,
    "comment thread of B insert",
  )
  const comment = await one(
    admin<{ id: string }[]>`insert into platform.comments (org_id, thread_id, author, text, created_at) values (${b.id}, ${thread.id}, ${people.b.id}, 'Tournée du lundi à revoir.', ${BEFORE_B}) returning id`,
    "comment of B insert",
  )
  // Ce que l'assistant d'une personne de B a lu de ce fil (`20261229193100`).
  await admin`insert into platform.comment_assistant_reads (thread_id, user_id, org_id, last_comment_at) values (${thread.id}, ${people.b.id}, ${b.id}, now())`
  await admin`insert into platform.comment_reads (thread_id, user_id, org_id, read_through) values (${thread.id}, ${people.b.id}, ${b.id}, now())`
  // L'état de l'email groupé des commentaires de B (`20261112090000`) : écrit par la commande de l'hôte, jamais sous une session.
  await admin`insert into platform.comment_mails (org_id, user_id, sent_at) values (${b.id}, ${people.b.id}, now())`
  await admin`insert into platform.comment_mail_items (comment_id, user_id, org_id, sent_at) values (${comment.id}, ${people.b.id}, ${b.id}, now())`
  // L'API de l'hôte de B (fonctions d'un hôte, `20261123150000`) : un document servi et un refus, posés par l'équipe
  // plateforme ; lue par les membres de B seuls.
  await admin`
    insert into platform.host_apis (org_id, address, document, version, served_at, refused_address, refused_at, problems)
    values (${b.id}, 'https://hote-b.example.test', ${admin.json({ openapi: "3.1.0", info: { title: "B", version: "1" } })}, '1', now(),
      'https://hote-b.example.test', now(), ${admin.json([{ code: "host_document_status", message: "HTTP 500" }])})`
  // Un connecteur privé de B et sa version (connecteurs privés, `20261127170000`) : écrits sous le rôle du serveur pour
  // l'équipe plateforme ; lus par les membres de B seuls. En une instruction : sa version servie existe en fin de transaction.
  await one(
    admin<{ id: string }[]>`
      with c as (insert into platform.private_connectors (org_id, name, namespace, version) values (${b.id}, ${`custom_${hex(4)}`}, 'custom_tournees', 1) returning id, org_id)
      insert into platform.private_connector_versions (private_connector_id, org_id, version, document)
      select id, org_id, 1, ${admin.json({ connector: { name: "custom_tournees" }, functions: [] })} from c returning private_connector_id as id`,
    "private connector of B insert",
  )
  // Son application OAuth (`20261222165359`) : son état lu par les membres de B seuls, le reste par aucune session.
  await admin`
    insert into platform.private_connector_applications (private_connector_id, org_id, client_id, client_secret_ciphertext, secret_origin)
    select id, org_id, 'client', 'v2:sealed', ${ERP_BINDING} from platform.private_connectors where org_id = ${b.id}`
  // L'application OAuth de B chez un tiers, l'ouverture d'un connecteur et une autorisation à révoquer (`20261231133000`),
  // dont le nouvel essai a échoué : sans jeton, l'exécutant des travaux d'une autre suite ne la réclame pas.
  await admin`
    insert into platform.org_oauth_applications (org_id, provider, client_id, client_secret_ciphertext, revocation_group, bound_to)
    values (${b.id}, 'tiers', 'client', 'v2:sealed', 'groupe', 'token=https://tiers.example.test/token')`
  await admin`insert into platform.connector_openings (org_id, connector, application, domains) values (${b.id}, 'mail', 'org', array['b.example.test'])`
  await admin`
    insert into platform.pending_revocations (id, org_id, user_id, connector, provider_grant, failed_at)
    values (gen_random_uuid(), ${b.id}, ${people.b.id}, 'mail', ${hex(16)}, now())`
  // Un fichier joint de B (E10-S02, ADR-016) : sa ligne seule, aucun objet dans un bucket.
  await admin`
    insert into platform.files (org_id, node_id, name, mime, size, status, created_by)
    values (${b.id}, ${table}, 'tournees.pdf', 'application/pdf', 3, 'ready', ${people.b.id})`
  // La trace d'un fichier en transit effacé de B (`20261021190000`) : posée en base par un déclencheur, jamais sous une session.
  await admin`
    insert into platform.erased_files (id, org_id, created_by, erased_at, cause, keep_until)
    values (gen_random_uuid(), ${b.id}, ${people.b.id}, now(), 'consumed', now() + interval '30 days')`
  // L'objet d'un fichier supprimé de B, en file de suppression (`20261222165359`). Daté de demain : la base est partagée, et la
  // purge d'une autre suite vide la file de ce qui y est à son début.
  await admin`insert into platform.file_removals (file_id, org_id, queued_at) values (gen_random_uuid(), ${b.id}, now() + interval '1 day')`
  // Un jeton de confirmation déjà pris (`20261229133900`) : des empreintes, sans organisation ni personne ; aucune session ne le lit.
  await admin`insert into platform.confirmation_uses (token_digest, call_digest) values (encode(sha256(gen_random_uuid()::text::bytea), 'hex'), encode(sha256(gen_random_uuid()::text::bytea), 'hex'))`
  // Un accord donné avant un branchement par la personne de B, et le texte de sa version (`20261229170900`) : aucune session ne
  // les lit, celle de cette personne comprise.
  await admin`insert into platform.terms_texts (connector, version, content) values ('mail', 'isolation', '{}'::jsonb) on conflict do nothing`
  await admin`insert into platform.terms_agreements (user_id, user_email, org_id, connector, version, checks, locale) values (${people.b.id}, 'b@example.invalid', ${b.id}, 'mail', 'isolation', '{read}', 'fr')`
  // La trace d'un partage d'un compte supprimé de cette personne (`20261229170900`) : aucune session ne la lit non plus.
  await admin`
    insert into platform.account_share_proofs (org_id, owner_user_id, connector, account_id, action, subject_kind, level, at)
    values (${b.id}, ${people.b.id}, 'mail', gen_random_uuid(), 'set', 'org', 'read', now())`
  // Un envoi de la personne de B depuis un compte hébergé (`20261229170900`) : une session ne le rend qu'à elle.
  await admin`
    insert into platform.connector_sends (id, org_id, user_id, account_id, connector, linked_id, function, kind, target_digest, reserved_at)
    values (gen_random_uuid(), ${b.id}, ${people.b.id}, gen_random_uuid(), 'mail', ${hex(8)}, 'mail.send', 'reply', 'x', now())`
  // Un travail en tâche de fond de B (`20261022230000`) : écrit par le serveur seul, son résultat chiffré (un chiffré
  // factice ici : aucune session ne l'ouvre). Fini, jamais en file : la base est partagée, et `runJobs` réclame le
  // plus ancien travail en file de toute la table, celui d'un autre test compris.
  await admin`
    insert into platform.jobs (org_id, user_id, function, origin, timeout_ms, digest, state, finished_at, outcome_ciphertext)
    values (${b.id}, ${people.b.id}, 'crm.transcribe', 'https://b.example.invalid', 120000, ${hex(32)}, 'done', now(), 'v2:sealed')`
  // Un ticket de dépôt par lien de B (E10-S02 lot f, ADR-018) : son empreinte seule, jamais un jeton. Deux
  // empreintes tirées à chaque passage : elles sont uniques dans toute la table, et les suites d'isolation
  // sèment chacune leur B en parallèle.
  await admin`
    insert into platform.upload_tickets (org_id, user_id, token_hash, form_token_hash, kind, mode, target_path, expires_at)
    values (${b.id}, ${people.b.id}, ${hex(32)}, ${hex(32)}, 'csv', 'merge', 'ventes/suivi_prospects', now() + interval '15 minutes')`
  // Une demande de consentement en cours de B (`oauth2_user`, connecteurs et comptes) : l'empreinte de son `state`
  // seule, tirée à chaque passage (clé de toute la table, suites parallèles).
  await admin`
    insert into platform.connector_consents (state_hash, org_id, user_id, connector, return_to, expires_at)
    values (${hex(32)}, ${b.id}, ${people.b.id}, 'mail', '/admin/connectors', now() + interval '10 minutes')`
  // Une demande de branchement hébergé en cours de B (`accountIdentity`, connecteurs et comptes).
  await admin`
    insert into platform.hosted_link_requests (org_id, user_id, connector, kind, return_to, expires_at)
    values (${b.id}, ${people.b.id}, 'mail', 'create', '/admin/connectors', now() + interval '1 hour')`
  // L'état de pseudonymisation de B (sel, témoin, génération) : posé par le serveur au premier jeton servi.
  await admin`insert into platform.pseudonym_orgs (org_id, salt, witness) values (${b.id}, ${hex(12)}, 'AAAAAAAA')`
  // Un prestataire autorisé par B : lu par ses administrateurs seuls, écrit sous le rôle du serveur.
  await admin`
    insert into platform.provider_authorizations (org_id, connector, gesture, digest, content)
    values (${b.id}, 'mail', 'adopted', ${hex(32)}, '{}')`
  // Un siège désigné de B sur un connecteur (sièges des connecteurs) : écrit sous le rôle du serveur ; lu par les membres de B seuls.
  await admin`insert into platform.connector_seats (org_id, connector, user_id, assigned_by) values (${b.id}, 'mail', ${people.b.id}, ${people.b.id})`
  // Une personne retirée de B (entrée sans invitation) : son exclusion.
  await admin`insert into platform.member_exclusions (org_id, user_id, excluded_by) values (${b.id}, gen_random_uuid(), ${people.b.id})`
  // L'accès général de B (ADR-014) : toute l'organisation B peut modifier son tableau.
  await admin`insert into platform.access_rules (org_id, node_id, subject_org, level, created_by) values (${b.id}, ${table}, true, 'write', ${people.b.id})`
  const rule = await one(admin<{ id: string }[]>`select id from platform.access_rules where org_id = ${b.id} limit 1`, "rule of B read")
  // Le journal des partages de B (partage des comptes) : le déclencheur d'`access_rules` l'écrit au partage de son
  // compte « Mail Ventes » à toute l'organisation, posé après la lecture de la règle ci-dessus.
  await admin`insert into platform.access_rules (org_id, account_id, subject_org, level, created_by) values (${b.id}, ${account.id}, true, 'read', ${people.b.id})`
  await one(admin`select id from platform.account_share_events where org_id = ${b.id} and account_id = ${account.id}`, "share journal of B read")
  const team = await one(admin<{ id: string }[]>`select id from platform.teams where org_id = ${b.id} and slug = 'support'`, "team of B read")
  // Une équipe de l'invitation de B (`20261202185231`) : lue par l'administrateur et le responsable de l'équipe de B seuls.
  await admin`insert into platform.invitation_teams (invitation_id, team_id) values (${invitation.id}, ${team.id})`
  // Le lexique (E01-S13) : les déclencheurs de la publication le remplissent (script Démo, marqueurs), aucun
  // client ne l'écrit ; le mot témoin de B y est.
  await one(admin`select word from platform.lexicon where org_id = ${b.id} and word = ${MARKERS.page.word}`, "lexicon of B read")
  return { invitation: invitation.id, grant: grant.id, ticket: ticket.number, rule: rule.id, team: team.id }
}

/**
 * Prépare A et B (voir l'en-tête) ; une préparation interrompue nettoie ce qu'elle a créé avant de
 * relever son échec. `nettoyer` : en `afterAll`, même en échec.
 */
export async function preparer(): Promise<Isolation & { nettoyer: () => Promise<void> }> {
  const fx = createLocalFixtures()
  const admin = testAdminSql()
  const nettoyer = async () => {
    try {
      await fx.cleanup()
    } finally {
      await admin.end({ timeout: 5 })
    }
  }
  try {
    const built = await build(fx, admin)
    return { ...built, nettoyer }
  } catch (error) {
    await nettoyer().catch((cleanupError: unknown) => console.error("[isolation] cleanup after a failed preparation", cleanupError))
    throw error
  }
}
