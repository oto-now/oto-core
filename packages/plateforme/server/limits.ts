// Capacités d'une organisation (E12-S02, ADR-022) : le paquet les déclare (`orgLimitsSchema`) et décide chaque refus
// avant l'écriture ; les valeurs viennent de l'hôte, par la fonction qu'il enregistre une fois, comme ses fonctions
// métier (`registerFunctions`). Sans fonction, ou sans valeur pour une clé, aucune limite, sauf le stockage, qui garde
// son quota de 10 Go : un ERP qui ne vend rien voit le comportement d'avant. Sans ce module, un hôte qui vend le paquet
// par offres ne pourrait brider une écriture qu'en filtrant les routes du paquet, hors du service (ADR-012 § 3).
//
// La fonction de l'hôte se lit hors de toute transaction (elle peut lire sa propre base) ; le compte et l'écriture
// qu'il garde tiennent dans la transaction du service, sous le verrou de l'organisation.
import * as z from "zod/v4"
import { ORG_QUOTA_BYTES, orgLimitsSchema, type HostSeatState, type LimitState, type OrgLimits, type OrgLimitsView } from "../schemas"
import { administrators, isOrgAdmin } from "./access"
import { declaredConnector, declaredConnectors } from "./catalog/connector-source"
import { takesHostKey } from "./connectors/host-fields"
import { hiddenAmong, loadOpenings } from "./connectors/openings"
import { createAnonPlatformDb, type PlatformDb } from "./db"
import { memberDirectoryIn } from "./directory"
import { inTransaction, invalidInput, PlatformError } from "./errors"
import type { Identity } from "./identity"
import { isConsentBinding } from "./private-connectors/binding"
import type { Tx } from "./sql"

/**
 * Ce que l'hôte enregistre : `read` rend les capacités d'une organisation (`null` ou `{}` : aucune limite), `raiseUrl`
 * l'adresse où un administrateur relève une limite (une adresse `https://` ou un chemin de l'hôte), montrée sous un
 * geste grisé.
 */
export type OrgLimitsSource = {
  read(org: { id: string; slug: string }): OrgLimits | null | undefined | Promise<OrgLimits | null | undefined>
  raiseUrl?: string
}

/** Le verrou consultatif des limites comptées d'une organisation (`database-patterns.md § Transactions`, après 7501). */
const LIMIT_LOCK = 7601

let source: OrgLimitsSource | null = null

/** `raiseUrl` montrée en lien : une adresse `https://`, ou un chemin de l'hôte (`/billing`), jamais `//autre-hôte`. */
function linkable(url: string): boolean {
  if (/^\/(?![/\\])/.test(url)) return true
  try {
    return new URL(url).protocol === "https:"
  } catch {
    return false
  }
}

/**
 * Enregistre la source des capacités de l'hôte (ADR-022 § 2), en tête de chaque route qui monte une porte du paquet et
 * de chaque page qui montre un geste limité ; `null` la retire. Une source mal formée lève au chargement, avant de
 * servir sans limite.
 */
export function registerOrgLimits(next: OrgLimitsSource | null): void {
  if (next !== null && typeof next.read !== "function") throw new TypeError("registerOrgLimits: read must be a function.")
  if (next?.raiseUrl !== undefined && !linkable(next.raiseUrl)) {
    throw new TypeError("registerOrgLimits: raiseUrl must be an https address or a path of the host starting with /.")
  }
  source = next
}

/** Une panne de la source de l'hôte : un refus, jamais une limite tombée en silence (ADR-022 § 4). */
function sourceFailure(slug: string, what: string): PlatformError {
  // Ni son message ni sa pile : ils peuvent porter ce que l'hôte seul doit voir.
  console.error(`[platform] limits: the host's limits ${what} for ${slug}`)
  return new PlatformError("internal", "Internal error.")
}

/** L'avertissement d'une clé dépréciée, nommée : sans effet aujourd'hui, refusée demain, jamais ignorée en silence. */
export const CONNECTORS_MAX_DEPRECATED = "connectors_max has no effect any more; the key will be refused in a later major version"

/** Les organisations déjà averties dans ce processus : le journal ne répète pas l'avertissement à chaque chargement. */
const connectorsMaxSetFor = new Set<string>()

/** Avertit au chargement des capacités qui posent `connectors_max`, une fois par organisation et par processus. */
function warnDeprecated(slug: string, limits: OrgLimits): void {
  if (limits.connectors_max === undefined || connectorsMaxSetFor.has(slug)) return
  connectorsMaxSetFor.add(slug)
  console.warn(`[platform] limits: ${CONNECTORS_MAX_DEPRECATED} (set for ${slug}).`)
}

/**
 * Les avertissements des capacités de l'hôte, relus à la source pour chaque organisation nommée, jamais pris d'un état
 * du processus : un redémarrage ne les efface pas. Une ligne par clé dépréciée posée, avec ses organisations ; une
 * source qui lève ou rend des capacités invalides est dite, jamais tue. Sans source : aucun.
 */
export async function deprecatedLimitWarnings(orgs: readonly { id: string; slug: string }[]): Promise<string[]> {
  const read = source?.read
  if (!read) return []
  const outcomes = await Promise.all(
    orgs.map(async (org) => {
      try {
        const parsed = orgLimitsSchema.safeParse((await read({ id: org.id, slug: org.slug })) ?? {})
        if (!parsed.success) return { slug: org.slug, outcome: "unreadable" as const }
        return { slug: org.slug, outcome: parsed.data.connectors_max === undefined ? ("clear" as const) : ("set" as const) }
      } catch {
        return { slug: org.slug, outcome: "unreadable" as const }
      }
    }),
  )
  const of = (outcome: string) => outcomes.filter((entry) => entry.outcome === outcome).map((entry) => entry.slug).sort().join(", ")
  const set = of("set")
  const unreadable = of("unreadable")
  return [
    ...(set ? [`${CONNECTORS_MAX_DEPRECATED} (set for ${set}).`] : []),
    ...(unreadable ? [`the host's limits could not be read for ${unreadable}: connectors_max not checked there.`] : []),
  ]
}

/**
 * Vrai pour un connecteur qui peut avoir des sièges (`host_seats_max`) : déclaré, à compte rattaché (`accountIdentity`,
 * toujours à un seul accès) et payé par la clé de l'hôte (un champ `holder: host`). Le schéma du registre ne connaît pas
 * la déclaration : sans ce contrôle, une clé mal nommée chez l'hôte ne limiterait rien, en silence.
 */
export function seatsConnector(name: string): boolean {
  const found = declaredConnector(name)
  return found !== null && found.definition.accountIdentity !== undefined && found.accesses.length === 1 && takesHostKey(found.accesses[0].definition)
}

/**
 * Vrai quand l'hôte a enregistré sa source de capacités (`registerOrgLimits`). Un geste qui retire au nom d'un plafond
 * (`syncHostSeats`) ne lit pas un `{}` sans source comme « aucun siège » : il refuse.
 */
export function orgLimitsRegistered(): boolean {
  return source !== null
}

/**
 * Le plafond de sièges de l'hôte pour un connecteur, dans des capacités déjà lues : un nombre ; `null` : pas de sièges
 * (aucune source enregistrée, ou un connecteur qui ne peut en avoir) ; `"missing"` : une source enregistrée répond sans
 * `host_seats_max` pour un connecteur à sièges (abonnement introuvable, cache vide), dit au journal du serveur au nom de
 * `caller`. Une clé absente n'ouvre ni ne ferme rien : un geste qui écrit refuse (`internal`), une lecture montre
 * `max: null`. Seule lecture de ce plafond : chaque geste des sièges en décide de même.
 */
export function hostSeatsMaxIn(limits: OrgLimits, org: { slug: string }, connector: string, caller: string): number | null | "missing" {
  const max = limits.host_seats_max?.[connector]
  if (max !== undefined) return max
  if (!orgLimitsRegistered() || !seatsConnector(connector)) return null
  console.error(`[platform] ${caller}: the host's limits for ${org.slug} have no host_seats_max for ${connector}`)
  return "missing"
}

/** Les capacités de l'organisation, lues chez l'hôte et validées ; `{}` sans source. */
export async function orgLimits(org: { id: string; slug: string }): Promise<OrgLimits> {
  if (!source) return {}
  let returned: unknown
  try {
    returned = await source.read({ id: org.id, slug: org.slug })
  } catch {
    throw sourceFailure(org.slug, "function failed")
  }
  const parsed = orgLimitsSchema.safeParse(returned ?? {})
  if (!parsed.success) throw sourceFailure(org.slug, "function returned invalid limits")
  const unseated = Object.keys(parsed.data.host_seats_max ?? {}).filter((name) => !seatsConnector(name))
  if (unseated.length > 0) {
    throw sourceFailure(org.slug, `function set host_seats_max for ${unseated.join(", ")}, not a declared connector with linked accounts on the host's key`)
  }
  warnDeprecated(org.slug, parsed.data)
  return parsed.data
}

/** Les limites comptées par un service. */
export type CountedLimit = "members_max" | "teams_max"

type Counts = Record<CountedLimit, number>

/** Ce qui est pris : membres et invitations en attente, équipes ; lu sous la session. */
async function limitCounts(sql: Tx, orgId: string): Promise<Counts> {
  const [row] = await sql<{ members: number; teams: number }[]>`
    select (select count(*)::int from platform.members m where m.org_id = ${orgId})
         + (select count(*)::int from platform.invitations i
             where i.org_id = ${orgId} and i.accepted_at is null and i.declined_at is null
               and i.revoked_at is null and (i.expires_at is null or i.expires_at > now())) as members,
           (select count(*)::int from platform.teams t where t.org_id = ${orgId}) as teams`
  return { members_max: row.members, teams_max: row.teams }
}

/** Ce que le service a lu avant sa transaction : son client, l'identité et les capacités de l'hôte. */
export type LimitScope = { db: PlatformDb; identity: Identity; limits: OrgLimits }

/** Le texte d'un refus au plafond, neutre : ni offre ni prix. */
function limitText(orgName: string, name: CountedLimit, max: number): string {
  if (name === "teams_max" && max === 0) return `Creating teams is not open for ${orgName}.`
  const plural = max > 1
  if (name === "members_max") return `${orgName} is limited to ${max} ${plural ? "members" : "member"}, pending invitations included.`
  return `${orgName} is limited to ${max} ${plural ? "teams" : "team"}.`
}

/**
 * L'équipe plateforme avec un accès en cours à l'organisation : elle passe les limites comptées (décision du
 * 2026-10-01), ce qu'un administrateur de l'organisation ne fait pas. Un membre de l'équipe plateforme sans accès en
 * cours reste un membre comme un autre.
 */
function passesLimits(identity: Identity): boolean {
  return identity.isStaff && identity.hasOpenGrant
}

/** Le verrou consultatif de l'organisation, pris avant de compter : deux ajouts concurrents ne passent pas tous deux. */
async function lockLimits(sql: Tx, identity: Identity): Promise<void> {
  await sql`select pg_catalog.pg_advisory_xact_lock(${LIMIT_LOCK}, pg_catalog.hashtext(${identity.org.id}::text))`
}

/**
 * Au plafond, compté sous le verrou : l'équipe plateforme passe, une ligne du journal de l'organisation nommant la limite
 * passée ; tout autre est refusé (`forbidden`, `reason: "limit"`, `limit`, `max`), et qui n'administre pas apprend qui
 * peut la faire relever.
 */
async function atLimit(sql: Tx, { identity }: LimitScope, limit: { name: string; max: number; used: number; text: string }): Promise<void> {
  const { name, max, used } = limit
  if (passesLimits(identity)) {
    await sql`
      insert into platform.journal (org_id, user_id, method, tool, target, args)
      values (${identity.org.id}, ${identity.user.id}, 'api', 'limit passed', ${name}, ${sql.json({ max, used })})`
    return
  }
  // Les administrateurs, lus dans la transaction ouverte : une seconde transaction n'est jamais ouverte pendant celle-ci.
  const ask = isOrgAdmin(identity) ? "" : ` Ask ${administrators(identity, await memberDirectoryIn(sql, identity.org.id))} about it.`
  throw new PlatformError("forbidden", `${limit.text}${ask}`, { reason: "limit", limit: name, max })
}

/**
 * Refuse l'ajout qui passerait la limite `name` (ADR-022 § 3), dans la transaction qui écrira ensuite : le verrou de
 * l'organisation, puis le compte ; au plafond, `forbidden` (`reason: "limit"`, `limit`, `max`). À qui n'administre pas,
 * le refus nomme qui peut la faire relever. Sans valeur pour `name`, rien n'est lu. L'équipe plateforme passe : une
 * ligne du journal de l'organisation, écrite dans la même transaction que l'ajout, nomme la limite passée.
 */
export async function requireUnderLimit(sql: Tx, scope: LimitScope, name: CountedLimit): Promise<void> {
  const max = scope.limits[name]
  if (max === undefined) return
  await lockLimits(sql, scope.identity)
  const counts = await limitCounts(sql, scope.identity.org.id)
  if (counts[name] < max) return
  await atLimit(sql, scope, { name, max, used: counts[name], text: limitText(scope.identity.org.name, name, max) })
}

/** Le propriétaire d'un compte de connecteur, tel que la base le range. */
export type AccountOwnerRef = { kind: "org" | "team" | "user"; teamId: string | null; userId: string | null }

/**
 * Refuse un compte de connecteur que les capacités de l'hôte n'admettent pas (ADR-022 § 8), lues avant la transaction
 * qui l'écrit (`requireAccountCapacity`) : un propriétaire hors d'`account_owner_kinds` (`forbidden`, `reason: "limit"`, `limit`, `admitted`). Sans
 * valeur, tout propriétaire passe. Ce n'est pas une limite comptée : l'équipe plateforme ne la passe pas.
 */
export function requireAdmittedAccountOwner({ identity, limits }: LimitScope, kind: AccountOwnerRef["kind"]): void {
  const admitted = limits.account_owner_kinds
  if (admitted === undefined || admitted.includes(kind)) return
  const words = { org: "organisation", team: "team", user: "personal" } as const
  throw new PlatformError("forbidden", `${identity.org.name} does not open ${words[kind]} connector accounts.`, {
    reason: "limit",
    limit: "account_owner_kinds",
    admitted,
  })
}

/**
 * Un compte de connecteur de plus : son connecteur, son propriétaire, lui-même s'il est déjà écrit (`except`), et la
 * liaison de la version servie d'un connecteur privé (`served`, `secretOrigin` de la vue ; `null` pour tout autre).
 */
export type AccountCapacity = { connector: string; owner: AccountOwnerRef; except?: string; served: string | null }

/**
 * Les capacités de l'hôte pour un compte de connecteur de plus, créé (`createAccount`, le consentement d'une personne,
 * la liaison d'un compte hébergé) ou réactivé (`reactivationRefusal`) : un propriétaire admis (`account_owner_kinds`),
 * puis la limite de comptes par propriétaire (`accounts_per_owner_max`), dans la transaction qui l'écrit, sous le
 * verrou des limites. Les capacités (`scope.limits`) sont lues avant la transaction, comme toute capacité.
 */
export async function requireAccountCapacity(sql: Tx, scope: LimitScope, account: AccountCapacity): Promise<void> {
  requireAdmittedAccountOwner(scope, account.owner.kind)
  await requireUnderAccountsPerOwner(sql, scope, account)
}

/**
 * Prend le verrou des limites de l'organisation quand la limite de comptes par propriétaire s'applique, avant une
 * écriture qui prend ensuite d'autres verrous (la liaison d'un compte hébergé : ligne de membre, identifiants, compte),
 * dans l'ordre du retrait d'un siège (`trim_host_seats`, `release_seat_accounts` : organisation d'abord). Le comptage
 * qui suit (`requireUnderAccountsPerOwner`) le reprend sans attendre.
 */
export async function holdAccountLimits(sql: Tx, scope: LimitScope): Promise<void> {
  if (scope.limits.accounts_per_owner_max !== undefined) await lockLimits(sql, scope.identity)
}

/**
 * Refuse un compte de connecteur de plus pour un même propriétaire au-delà d'`accounts_per_owner_max` (ADR-022 § 8),
 * dans la transaction qui l'écrit ou le réactive, sous le verrou des limites : les comptes de ce connecteur et de ce
 * propriétaire comptés, un compte désactivé exclu, et le compte lui-même (`except`) quand il est déjà écrit (la liaison
 * d'un compte hébergé, contrôlée après la base qui le choisit). D'un connecteur privé, un compte de l'autre mode que
 * celui servi (une clé quand il se connecte par consentement, ou l'inverse : `outdatedOf`, motif `mode`) n'est pas compté :
 * il ne sert plus, et tiendrait sinon la place du compte qui le remplace. Au plafond, comme `requireUnderLimit`. Sans valeur, rien
 * n'est lu.
 */
export async function requireUnderAccountsPerOwner(sql: Tx, scope: LimitScope, account: AccountCapacity): Promise<void> {
  const max = scope.limits.accounts_per_owner_max
  if (max === undefined) return
  const { connector, owner } = account
  const except = account.except ?? null
  const consent = account.served === null ? null : isConsentBinding(account.served)
  await lockLimits(sql, scope.identity)
  const [{ used }] = await sql<{ used: number }[]>`
    select count(*)::int as used from platform.accounts
     where org_id = ${scope.identity.org.id} and connector = ${connector} and status <> 'disabled'
       and owner_kind = ${owner.kind}
       and owner_team_id is not distinct from ${owner.teamId}::uuid and owner_user_id is not distinct from ${owner.userId}::uuid
       and (${except}::uuid is null or id <> ${except}::uuid)
       and (${consent}::boolean is null or case when ${consent}::boolean then coalesce(secret_origin ~ '^oauth2_user ', false)
                                                else secret_origin is null or secret_origin !~ '^oauth2_user ' end)`
  if (used < max) return
  const whose = owner.kind === "user" ? "one person" : owner.kind === "team" ? "one team" : "the organisation"
  const text = `${scope.identity.org.name} is limited to ${max} ${connector} ${max === 1 ? "account" : "accounts"} for ${whose}, disabled ones aside.`
  await atLimit(sql, scope, { name: "accounts_per_owner_max", max, used, text })
}

/**
 * La place d'une personne sur un connecteur à sièges (`host_seats_max`), dans la transaction qui la désigne, sous le
 * verrou des limites : `held` si elle y est déjà désignée (rien n'est compté), `free` s'il reste une place. Au plafond,
 * `forbidden` (`reason: "limit"`, `limit`, `max`), pour tous : un siège est un coût de l'hôte, comme
 * `account_owner_kinds`, et l'équipe plateforme ne le passe pas. `max` est lu chez l'hôte hors de la transaction, comme
 * toute capacité : un plafond baissé pendant ce temps laisse passer une désignation de trop, la plus récente, que le
 * prochain `syncHostSeats` retire.
 */
export async function requireHostSeat(sql: Tx, scope: LimitScope, seat: { connector: string; userId: string; max: number }): Promise<"held" | "free"> {
  const { connector, userId, max } = seat
  await lockLimits(sql, scope.identity)
  const [{ used, held }] = await sql<{ used: number; held: boolean }[]>`
    select count(*)::int as used, coalesce(bool_or(user_id = ${userId}), false) as held
      from platform.connector_seats where org_id = ${scope.identity.org.id} and connector = ${connector}`
  if (held) return "held"
  if (used < max) return "free"
  const text = `${scope.identity.org.name} is limited to ${max} ${connector} ${max === 1 ? "seat" : "seats"}.`
  throw new PlatformError("forbidden", text, { reason: "limit", limit: "host_seats_max", max })
}

/**
 * Une transaction du service gardée par la limite `name` : les capacités lues chez l'hôte avant elle, puis, en tête de
 * la transaction, le refus au plafond (`requireUnderLimit`) ; `fn` écrit ensuite sous le même verrou.
 */
export async function limitedTx<T>(db: PlatformDb, identity: Identity, name: CountedLimit, fn: (sql: Tx) => Promise<T>): Promise<T> {
  const limits = await orgLimits(identity.org)
  return db.tx(async (sql) => {
    await requireUnderLimit(sql, { db, identity, limits }, name)
    return fn(sql)
  })
}

/** Le quota de fichiers de l'organisation, lu chez l'hôte hors de toute transaction : `storage_bytes`, sinon les 10 Go d'avant. */
export async function orgStorageQuota(org: { id: string; slug: string }): Promise<number> {
  return (await orgLimits(org)).storage_bytes ?? ORG_QUOTA_BYTES
}

/**
 * Un compte de connecteur branché, celui que l'hôte paie et facture : actif et relié chez le tiers. Sur l'alias `a` de
 * `platform.accounts` ; `linked_id` ne se lit que par sa fonction (jamais accordé en lecture à `authenticated`).
 */
export function billableAccount(sql: Tx) {
  return sql`a.status = 'active' and platform.account_linked_id(a.id) is not null`
}

/** Pour chaque connecteur nommé : ses personnes désignées et ses comptes branchés dans l'organisation, en une requête. */
async function hostSeatCounts(sql: Tx, orgId: string, connectors: string[]): Promise<Map<string, { used: number; linked: number }>> {
  const rows = await sql<{ connector: string; used: number; linked: number }[]>`
    select c.connector,
           (select count(*)::int from platform.connector_seats s where s.org_id = ${orgId} and s.connector = c.connector) as used,
           (select count(*)::int from platform.accounts a
             where a.org_id = ${orgId} and a.connector = c.connector and ${billableAccount(sql)}) as linked
      from unnest(${connectors}::text[]) as c(connector)`
  return new Map(rows.map((row) => [row.connector, { used: row.used, linked: row.linked }]))
}

/**
 * Les connecteurs dont la vue dit les sièges, avec leur plafond (`hostSeatsMaxIn`) : ceux de `host_seats_max`, puis,
 * quand une source est enregistrée, chaque connecteur à sièges qu'elle ne nomme pas, à `max: null` et dit au journal du
 * serveur. Une lecture ne refuse pas pour une clé absente : elle la montre.
 */
function seatedConnectors(limits: OrgLimits, org: { slug: string }): [string, number | null][] {
  const named = Object.keys(limits.host_seats_max ?? {})
  const unnamed = orgLimitsRegistered()
    ? declaredConnectors().map((connector) => connector.definition.name).filter((name) => !named.includes(name) && seatsConnector(name))
    : []
  return [...named, ...unnamed].map((connector) => {
    const max = hostSeatsMaxIn(limits, org, connector, "orgLimitsView")
    return [connector, max === "missing" ? null : max]
  })
}

/**
 * L'état des limites comptées pour les écrans (ADR-022 § 7) : plafond et compte de chaque limite posée, `null` pour les
 * autres ; pour chaque connecteur de `host_seats_max`, plafond, désignées et comptes branchés (`hostSeats`, `{}` sans
 * sièges) ; un connecteur à sièges que la source enregistrée ne nomme pas y figure à `max: null`, avec une ligne au
 * journal du serveur. Le plafond de comptes par propriétaire se dit sans compte (`accountsPerOwnerMax`) : il dépend du
 * connecteur et du propriétaire choisis à l'écran. Les ouvertures de connecteurs par organisation sont lues d'abord
 * (`loadOpenings`) ; sans limite comptée ni sièges, rien d'autre, sinon une transaction de comptes. Rien n'est grisé pour
 * l'équipe plateforme, qui passe les limites.
 */
export async function orgLimitsView(db: PlatformDb, identity: Identity): Promise<OrgLimitsView> {
  const raiseUrl = source?.raiseUrl ?? null
  // `connectors` reste dans la vue pour les hôtes, toujours `null` : le nombre de connecteurs n'est plus limité.
  const none: OrgLimitsView = { members: null, teams: null, connectors: null, hostSeats: {}, raiseUrl }
  if (passesLimits(identity)) return none
  const limits = await orgLimits(identity.org)
  const perOwner = limits.accounts_per_owner_max
  const uncounted: OrgLimitsView = perOwner === undefined ? none : { ...none, accountsPerOwnerMax: perOwner }
  const counted = (["members_max", "teams_max"] as const).some((name) => limits[name] !== undefined)
  const hidden = hiddenAmong(await loadOpenings(db, identity.org.id))
  const seated = seatedConnectors(limits, identity.org).filter(([connector]) => !hidden.has(connector))
  if (!counted && seated.length === 0) return uncounted
  const orgId = identity.org.id
  const { counts, seats } = await inTransaction(db, "orgLimitsView: counts", async (sql) => ({
    counts: counted ? await limitCounts(sql, orgId) : null,
    seats: seated.length > 0 ? await hostSeatCounts(sql, orgId, seated.map(([connector]) => connector)) : new Map<string, { used: number; linked: number }>(),
  }))
  const state = (name: CountedLimit): LimitState | null => {
    const max = limits[name]
    return max === undefined || counts === null ? null : { max, used: counts[name] }
  }
  const hostSeats = Object.fromEntries(
    seated.map(([connector, max]): [string, HostSeatState] => [connector, { max, used: 0, linked: 0, ...seats.get(connector) }]),
  )
  return { ...uncounted, members: state("members_max"), teams: state("teams_max"), hostSeats }
}

/** Ce qu'une organisation compte, lu sans session : ses membres et ses invitations en attente. */
export type OrgUsage = { members: number; pendingInvitations: number }

/**
 * Les compteurs de l'organisation `orgId`, lus sans session (ADR-022 § 10) : l'hôte en a besoin hors de toute requête
 * d'une personne (tâche planifiée, webhook de paiement), pour prévenir d'un seuil sans refuser. Par `org_usage`, sous
 * `anon`, deux nombres et rien d'autre ; `null` pour une organisation inconnue.
 */
export async function orgUsage(orgId: string): Promise<OrgUsage | null> {
  const parsed = z.uuid().safeParse(orgId)
  if (!parsed.success) throw invalidInput(parsed.error)
  const [row] = await inTransaction(createAnonPlatformDb(), "orgUsage: org_usage", (sql) =>
    sql<{ members: number; pending_invitations: number }[]>`select members, pending_invitations from platform.org_usage(${parsed.data})`,
  )
  return row ? { members: row.members, pendingInvitations: row.pending_invitations } : null
}
