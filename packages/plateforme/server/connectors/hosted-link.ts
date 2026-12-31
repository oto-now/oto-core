// Le branchement hébergé du compte d'une personne à un connecteur à `accountIdentity` (`connecteurs-et-comptes.md`
// § Compte de l'hôte et compte rattaché) : le départ, pour la personne connectée, qui pose une demande datée et rend
// l'adresse du lien d'authentification hébergée du tiers (ou relie sans lui un identifiant déjà à elle) ; puis le
// retour sur l'adresse de retour du paquet, avec l'identifiant du compte que le tiers vient de connecter, qui liste les
// comptes de la clé de l'hôte, applique les gardes, sonde les candidats et ne lie que s'il en reste un seul vivant. Le tiers n'est joint que par le port que l'hôte a fourni à
// `registerConnectors` (`hostedLinks`), construit avec sa clé : aucun champ de l'hôte ni secret n'y passe par le
// paquet. L'écriture de `accounts.linked_id` revient à `platform.link_hosted_account` seule, réservée au rôle du serveur
// (`db.tx(…, "server")`), qui refait les gardes sous verrou : ce module décide des candidats, la base garde le point
// d'écriture. Sans lui, un compte rattaché ne se
// connecterait pas. Un refus ne dit jamais combien de comptes porte la clé ni à qui est un compte.
import { hostedLinkReturnSchema, hostedLinkSchema } from "../../schemas/connectors"
import type { DeclaredAccess, DeclaredConnector } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { fromDatabaseError, inTransaction, invalidInput, isUniqueViolation, PlatformError } from "../errors"
import type { Identity, IdentityOrg } from "../identity"
import { connectorScopeFor } from "../private-connectors/served"
import type { Tx } from "../sql"
import { capacityGuard, personalSeating, type PersonalCapacity } from "./account-changes"
import { accountRows } from "./account-rows"
import { labelTaken, summary, type AccountSummary } from "./accounts"
import { singleAccess } from "./accesses"
import { consentLabel } from "./consent-label"
import { keepDeclaredConnector } from "./declaration"
import type { ConnectorAccountIdentity } from "./definition"
import type { HostedLinkProvider } from "./hosted-link-provider"
import { agreementIn, attachAgreement, requireAgreement, type AgreementAsk } from "./agreement"
import { readHostFields } from "./host-fields"
import { hostedRefusal, isHostedRefusal, settleHostedReturn, takeHostedReturn, type HostedRefusal } from "./hosted-refusals"
import { CONSENT_DEFAULT_RETURN, returnAddress } from "./return-address"
import { barrierIn, closedConnector, requireUsableConnector } from "./adoption"
import { requireSeat, seatRequired } from "./seat-guard"

/** Le chemin de l'adresse de retour du branchement, sous la porte du paquet. */
export const HOSTED_LINK_CALLBACK_PATH = "/api/platform/hosted-link/callback"
/** Durée d'une demande de branchement, et du lien que le tiers en tire. */
const HOSTED_LINK_TTL_MINUTES = 60
/** L'écart admis entre la création d'un compte chez le tiers et la demande qui le revendique (horloges, saisie). */
const PROVENANCE_SLACK_MS = 5 * 60 * 1000
/** La liste blanche d'un identifiant chez le tiers, comme le contrôle de `accounts.linked_id`. */
const LINKED_ID = /^[A-Za-z0-9_-]{1,128}$/

/** L'adresse de retour d'une demande de branchement, pour l'adresse de l'organisation (`https://acme.example.com`). */
export function hostedLinkReturnUrl(origin: string, requestId: string): string {
  return `${origin}${HOSTED_LINK_CALLBACK_PATH}?request=${encodeURIComponent(requestId)}`
}

/**
 * Un connecteur à compte rattaché déclaré (toujours à un seul accès, `accesses.ts`), son accès et son port ; sinon le
 * refus nommé. `found` : le connecteur dans la vue de l'organisation, `null` s'il n'y est pas ouvert, comme un nom inconnu.
 */
type HostedConnector = DeclaredAccess & { identityOf: ConnectorAccountIdentity; port: HostedLinkProvider; ask: AgreementAsk }

function hostedConnector(name: string, found: DeclaredConnector | null, org: IdentityOrg): HostedConnector {
  const identityOf = found?.definition.accountIdentity
  if (!found || !identityOf) throw new PlatformError("invalid_arguments", `Connector ${name} does not connect an account hosted by a third party.`)
  const declared = singleAccess(found)
  // Un port va toujours avec un texte à accepter (`withAgreements`).
  if (!declared.hostedLinks || !declared.agreement) {
    console.error(`[platform] connector ${name}: no hostedLinks given to registerConnectors`)
    throw new PlatformError(
      "not_enabled",
      `${declared.definition.label} accounts cannot be connected in this application yet. Ask whoever runs this application to configure it.`,
    )
  }
  // Les champs de l'hôte sont exigés au branchement comme à l'appel : un compte lié qu'aucun appel ne pourrait servir
  // ne se branche pas.
  readHostFields(declared, org)
  return { ...declared, identityOf, port: declared.hostedLinks, ask: { name, label: declared.definition.label, agreement: declared.agreement } }
}

/** Le connecteur de ce nom dans la vue de l'organisation ; `null` : inconnu, ou pas ouvert. */
const openedConnector = async (db: PlatformDb, identity: Identity, name: string) => (await connectorScopeFor(db, identity, name)).declared(name)

/** Un identifiant chez le tiers admis : la liste blanche de `linked_id` et le motif de la description. */
function acceptedId(connector: HostedConnector, id: unknown): id is string {
  return typeof id === "string" && LINKED_ID.test(id) && new RegExp(connector.identityOf.pattern).test(id)
}

/** La panne du tiers, sans rien de ce qu'il a dit : au log serveur, le nom de l'erreur seul. */
function upstream(connector: HostedConnector, step: string, error?: unknown): PlatformError {
  const name = error === undefined ? "invalid answer" : error instanceof Error ? error.name : typeof error
  console.error(`[platform] connector ${connector.definition.name}: hostedLinks.${step} failed (${name})`)
  return new PlatformError("upstream_error", `${connector.definition.label} is unavailable. Nothing was saved; retry later.`)
}

/** Une méthode du port, dont toute exception devient `upstream_error`. */
async function viaPort<T>(connector: HostedConnector, step: keyof HostedLinkProvider, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    throw upstream(connector, step, error)
  }
}

/** L'état d'un identifiant chez le tiers, par la sonde du port. */
type Probe = { state: "alive"; label: string } | { state: "dead" } | { state: "unavailable" }

async function probe(connector: HostedConnector, id: string): Promise<Probe> {
  const answer = await viaPort(connector, "probe", () => connector.port.probe(id))
  if (answer?.state === "alive" && typeof answer.label === "string" && answer.label.trim()) return { state: "alive", label: answer.label.trim() }
  if (answer?.state === "dead" || answer?.state === "unavailable") return { state: answer.state }
  throw upstream(connector, "probe")
}

/**
 * Une date de création chez le tiers, en ISO 8601 avec fuseau (`2026-10-17T09:30:00Z`, fraction de toute longueur,
 * décalage `+02:00`) ; `null` pour une date absente ou illisible, qui refuse la provenance. Les autres formes du tiers
 * (Unix, sans fuseau) sont traduites par le port.
 */
export function hostedCreatedAt(value: string | null): Date | null {
  if (value === null) return null
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?)(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/.exec(value)
  if (!match) return null
  const [, base, fraction = "", zone] = match
  const at = new Date(`${base}${fraction.slice(0, 4)}${zone}`)
  return Number.isNaN(at.getTime()) ? null : at
}

/** Un compte de la clé, tel que le port le liste et que le paquet en lit la date. */
export type HostedListed = { id: string; createdAt: Date | null }

/** Ce que la base dit des candidats : les identifiants déjà à la personne, et ceux d'une autre personne. */
export type HostedOwnership = { mine: ReadonlySet<string>; elsewhere: ReadonlySet<string> }

/**
 * Les candidats d'un retour, avant toute sonde : le compte de la clé que le tiers nomme au retour (l'indice) ; sans
 * indice, les seuls identifiants déjà à la personne (une reconnexion) ; jamais l'identifiant d'une autre personne ; un identifiant déjà à la personne, ou un compte créé chez le tiers
 * au plus tôt cinq minutes avant la demande (date absente ou illisible : écarté). L'indice ne lève aucune garde : un
 * indice d'une autre personne refuse (`forbidden`), un indice absent de la liste ou sans provenance aussi
 * (`no_candidate`). Aucun candidat : `no_candidate`.
 */
export function hostedCandidates(
  listed: readonly HostedListed[],
  ownership: HostedOwnership,
  request: { createdAt: Date; hint?: string },
): { refusal: HostedRefusal } | { candidates: HostedListed[] } {
  const offered = request.hint === undefined ? listed.filter((account) => ownership.mine.has(account.id)) : listed.filter((account) => account.id === request.hint)
  if (request.hint !== undefined && ownership.elsewhere.has(request.hint)) return { refusal: "forbidden" }
  const earliest = request.createdAt.getTime() - PROVENANCE_SLACK_MS
  const candidates = offered.filter(
    (account) => !ownership.elsewhere.has(account.id) && (ownership.mine.has(account.id) || (account.createdAt !== null && account.createdAt.getTime() >= earliest)),
  )
  return candidates.length === 0 ? { refusal: "no_candidate" } : { candidates }
}

/**
 * Le candidat à lier, d'après les sondes : le seul vivant. Deux vivants : `ambiguous_candidates`. Une sonde
 * indisponible ne dit rien de l'état ni de l'unicité : `upstream_error` (`unavailable`), jamais « mort ». Tous morts :
 * `candidates_dead`.
 */
export function chooseHostedCandidate(
  probed: ReadonlyArray<{ account: HostedListed; probe: Probe }>,
): { refusal: HostedRefusal } | { unavailable: true } | { account: HostedListed; label: string } {
  const alive = probed.filter((entry) => entry.probe.state === "alive")
  if (alive.length > 1) return { refusal: "ambiguous_candidates" }
  if (probed.some((entry) => entry.probe.state === "unavailable")) return { unavailable: true }
  const [chosen] = alive
  if (!chosen || chosen.probe.state !== "alive") return { refusal: "candidates_dead" }
  return { account: chosen.account, label: chosen.probe.label }
}

/** Les identifiants déjà rattachés à la personne pour ce connecteur, dans toutes ses organisations. */
type MyHosted = { org_id: string; account_id: string; linked_id: string; status: string }

const myHostedAccounts = (sql: Tx, connector: string) =>
  sql<MyHosted[]>`select org_id, account_id, linked_id, status from platform.my_hosted_accounts(${connector})`

/** Une demande posée : son identifiant, sa date et son échéance, posées par la base. */
type PostedRequest = { id: string; created_at: Date; expires_at: Date; terms_agreement_id: string }

/**
 * Ce qu'une liaison écrit : la demande, l'accord sous lequel elle est partie, l'identifiant chez le tiers et sa date, qui il est, le plafond de sièges, et les
 * capacités de l'hôte pour un compte personnel, lues hors de la transaction comme toute capacité, une seule fois avec le
 * plafond de sièges (`personalSeating`). `named` : l'identifiant est celui que porte l'adresse de retour ; la
 * demande ouverte d'une autre personne ne le refuse pas.
 */
type Linking = { requestId: string; agreementId: string; id: string; createdAt: Date | null; who: string; seatsMax: number | null; named: boolean; capacity: PersonalCapacity }

/**
 * Lie l'identifiant sur le compte personnel de la personne, par `platform.link_hosted_account`, qui refait les gardes
 * sous verrou et consomme les demandes ouvertes ; le dernier test du compte, qui portait sur l'ancienne session, s'efface
 * dans la même transaction. `seatsMax` : le plafond de sièges de l'hôte pour ce connecteur (`personalSeating`), que la base
 * applique sous la ligne de membre de la personne ; `null` sans sièges. Le compte que la base crée ou réactive passe, dans
 * la même transaction, par les capacités de l'hôte (`requireAccountCapacity`, comme `createAccount`) ou par les contrôles
 * de sa réactivation (`reactivationRefusal`, comme `enableAccount`), le verrou des limites pris avant la base. Rend le
 * compte lié ; un refus de la base, nommé ; une capacité dépassée (`forbidden`, `reason: limit`), rien n'est lié ; une
 * personne sans siège valide, le refus qui nomme les administrateurs (`seat_required`).
 */
async function link(db: PlatformDb, identity: Identity, connector: HostedConnector, linking: Linking): Promise<AccountSummary> {
  const name = connector.definition.name
  const label = consentLabel(linking.who, name)
  const linked = await db
    .tx(async (sql) => {
      // Bloqué depuis le départ : rien n'est lié.
      const barrier = await barrierIn(sql, identity.org.id, name)
      if (barrier) return { barrier }
      // La base choisit le compte : l'état des comptes de la personne, lu avant elle, dit ensuite s'il est neuf ou réactivé.
      const guard = await capacityGuard(sql, linking.capacity)
      const [outcome] = await sql<{ account_id: string | null; refusal: string | null }[]>`
        select account_id, refusal from platform.link_hosted_account(${linking.requestId}::uuid, ${linking.id}, ${linking.createdAt?.toISOString() ?? null}::timestamptz, ${label}, ${linking.seatsMax}::integer, ${linking.named}::boolean)`
      // Sans siège valide, à la base ou au contrôle du compte écrit : le refus nomme les administrateurs, lus hors de cette
      // transaction. Une capacité refusée au compte écrit lève : la liaison est annulée avec la transaction.
      if (outcome?.refusal === "seat_required" || (outcome?.account_id && (await guard(outcome.account_id)) === "seatless")) return { seatless: true as const }
      if (outcome?.refusal) {
        if (!isHostedRefusal(outcome.refusal)) {
          console.error(`[platform] link_hosted_account: unknown refusal ${outcome.refusal}`)
          throw new PlatformError("internal", "Internal error.")
        }
        throw hostedRefusal(outcome.refusal, connector.definition.label)
      }
      if (outcome?.account_id) {
        await sql`select platform.forget_account_probe(${outcome.account_id}::uuid)`
        await attachAgreement(sql, outcome.account_id, linking.agreementId, { replaces: true })
      }
      const [written] = outcome?.account_id ? await accountRows(sql, identity.org.id, { id: outcome.account_id }) : []
      if (!written) {
        console.error(`[platform] link_hosted_account: account ${outcome?.account_id ?? "?"} linked but not read back`)
        throw new PlatformError("internal", "Internal error.")
      }
      return summary(written)
    }, "server")
    .catch((error) => {
      if (isUniqueViolation(error)) throw labelTaken(label, identity.org.name)
      throw fromDatabaseError(error, "linkHostedAccount: link_hosted_account")
    })
  if ("barrier" in linked) throw await closedConnector(db, identity, name, linked.barrier)
  if ("seatless" in linked) throw await seatRequired(db, identity, name)
  return linked
}

/**
 * Ce que le départ fait d'un identifiant déjà à la personne : le relier s'il est vivant (dans cette organisation ou
 * une autre) ; reconnecter le premier mort, ceux de cette organisation d'abord ; `null` sans identifiant. Une sonde
 * indisponible sans vivant : `upstream_error`.
 */
async function ownedPlan(identity: Identity, connector: HostedConnector, owned: MyHosted[]): Promise<{ relink: string; who: string } | { reconnect: string } | null> {
  const ids = [...new Set([...owned].sort((a, b) => Number(b.org_id === identity.org.id) - Number(a.org_id === identity.org.id)).map((row) => row.linked_id))]
  let dead: string | null = null
  let unavailable = false
  for (const id of ids) {
    if (!acceptedId(connector, id)) {
      console.error(`[platform] connector ${connector.definition.name}: a linked account id does not match account_identity.pattern`)
      continue
    }
    const state = await probe(connector, id)
    if (state.state === "alive") return { relink: id, who: state.label }
    if (state.state === "dead") dead ??= id
    else unavailable = true
  }
  if (dead !== null) return { reconnect: dead }
  if (unavailable) throw upstream(connector, "probe")
  return null
}

/**
 * Les autres organisations où le compte hébergé de ce connecteur de la personne est déjà relié : la page de connexion le
 * dit avant le clic qui le relierait ici (`startHostedLink`). Chaque ligne de `my_hosted_accounts` hors de
 * l'organisation courante compte, celle d'une organisation que la personne a quittée comprise : son nom, si la personne
 * le lit encore (RLS de `orgs`), sinon `null`, que l'écran dit « une autre organisation ». Les noms d'abord, triés, puis
 * les organisations sans nom lisible. Lecture seule, sans appel au tiers ni demande posée.
 */
export async function hostedLinkedElsewhere(db: PlatformDb, identity: Identity, connectorName: string): Promise<(string | null)[]> {
  return inTransaction(db, "hostedLinkedElsewhere: my_hosted_accounts", async (sql) => {
    const others = [...new Set((await myHostedAccounts(sql, connectorName)).filter((row) => row.org_id !== identity.org.id).map((row) => row.org_id))]
    if (others.length === 0) return []
    const readable = await sql<{ id: string; name: string }[]>`select id, name from platform.orgs where id = any(${others}::uuid[])`
    const named = readable.map((org) => org.name).sort((a, b) => a.localeCompare(b, "fr"))
    return [...named, ...others.filter((id) => !readable.some((org) => org.id === id)).map(() => null)]
  })
}

/**
 * Démarre le branchement hébergé de la personne connectée à un connecteur à `accountIdentity` (`POST hosted-link`) et
 * rend l'adresse où l'envoyer. Une demande datée d'une heure est posée (les demandes échues de l'organisation purgées
 * au passage) ; un identifiant déjà à la personne et vivant se relie sans repasser par le tiers, et l'adresse rendue
 * est alors l'écran de retour, `?hosted=connected&account=<libellé>` ; un identifiant à elle dont la session est morte
 * se reconnecte (`reconnect`), sinon le lien crée un compte (`create`). `return_to` : l'écran de l'hôte où revenir
 * (l'écran Connecteurs par défaut). Refus : saisie invalide, connecteur sans compte rattaché (`invalid_arguments`),
 * port ou champ de l'hôte absent, connecteur bloqué par un administrateur (`not_enabled`, `closed`), personne sans siège
 * valide d'un connecteur à sièges (`forbidden`, `seat_required`, avant toute demande posée et tout appel au tiers, relien
 * direct compris), texte de l'hôte non accepté dans sa version courante (`forbidden`, `terms_required`, avec l'adresse de
 * la page où l'accepter, au même moment, `requireAgreement`), source de limites qui répond sans `host_seats_max` pour un connecteur à sièges (`internal`, au même
 * moment, `personalSeating`), panne du tiers ou adresse qui n'est pas `https` (`upstream_error`).
 */
export async function startHostedLink(db: PlatformDb, identity: Identity, input: unknown, options: { origin: string }): Promise<{ url: string }> {
  const parsed = hostedLinkSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const connector = hostedConnector(parsed.data.connector, await openedConnector(db, identity, parsed.data.connector), identity.org)
  const name = connector.definition.name
  await requireUsableConnector(db, identity, name)
  const { capacity, seatsMax } = await personalSeating(db, identity, name)
  await requireSeat(db, identity, name, seatsMax)
  const terms = await requireAgreement({ db, identity }, connector.ask, parsed.data.terms, { origin: options.origin, space: { kind: "user" } })
  const returnTo = parsed.data.return_to ?? CONSENT_DEFAULT_RETURN
  const owned = await inTransaction(db, "startHostedLink: my_hosted_accounts", async (sql) => {
    await sql`delete from platform.hosted_link_requests where org_id = ${identity.org.id} and expires_at < now()`
    return myHostedAccounts(sql, name)
  })
  const plan = await ownedPlan(identity, connector, owned)
  const kind = plan !== null && "reconnect" in plan ? "reconnect" : "create"
  const posted = await inTransaction(db, "startHostedLink: hosted_link_requests", async (sql) => {
    await keepDeclaredConnector(sql, name)
    const agreement = await agreementIn(sql, identity, connector.ask, terms)
    const [row] = await sql<PostedRequest[]>`
      insert into platform.hosted_link_requests (org_id, user_id, connector, kind, return_to, expires_at, terms_agreement_id, terms_version, terms_accepted_at)
      values (${identity.org.id}, ${identity.user.id}, ${name}, ${kind}, ${parsed.data.return_to ?? null}, now() + make_interval(mins => ${HOSTED_LINK_TTL_MINUTES}),
              ${agreement.id}, ${agreement.version}, ${agreement.acceptedAt}::timestamptz)
      returning id, created_at, expires_at, terms_agreement_id`
    return row
  }, "server")
  if (plan !== null && "relink" in plan) {
    const account = await link(db, identity, connector, { requestId: posted.id, agreementId: posted.terms_agreement_id, id: plan.relink, createdAt: null, who: plan.who, seatsMax, named: false, capacity })
    return { url: returnAddress(options.origin, returnTo, { hosted: "connected", account: account.label }) }
  }
  try {
    const answer = await viaPort(connector, "createLink", () =>
      connector.port.createLink({
        requestId: posted.id,
        kind,
        ...(plan !== null && "reconnect" in plan ? { linkedId: plan.reconnect } : {}),
        returnUrl: hostedLinkReturnUrl(options.origin, posted.id),
        expiresAt: new Date(posted.expires_at),
      }),
    )
    if (typeof answer?.url !== "string" || !URL.canParse(answer.url) || new URL(answer.url).protocol !== "https:") throw upstream(connector, "createLink")
    return { url: answer.url }
  } catch (error) {
    // Une demande sans lien ne doit pas rester ouverte : elle couvrirait, une heure, les comptes d'autres personnes.
    await inTransaction(db, "startHostedLink: hosted_link_requests", (sql) => sql`delete from platform.hosted_link_requests where id = ${posted.id}`)
    throw error
  }
}

/** Une demande de branchement lue au retour. */
type PendingRequest = { connector: string; return_to: string | null; created_at: Date; terms_agreement_id: string | null; expires: boolean; consumed: boolean }

/** Les comptes de la clé, tels que le port les liste : leur forme contrôlée, les identifiants hors motif écartés. */
async function listedAccounts(connector: HostedConnector): Promise<HostedListed[]> {
  const answer: unknown = await viaPort(connector, "listAccounts", () => connector.port.listAccounts())
  if (!Array.isArray(answer)) throw upstream(connector, "listAccounts")
  const listed: HostedListed[] = []
  let rejected = 0
  for (const entry of answer) {
    if (typeof entry !== "object" || entry === null || !("createdAt" in entry) || (entry.createdAt !== null && typeof entry.createdAt !== "string")) {
      throw upstream(connector, "listAccounts")
    }
    if (!("id" in entry) || !acceptedId(connector, entry.id)) {
      rejected += 1
      continue
    }
    listed.push({ id: entry.id, createdAt: hostedCreatedAt(entry.createdAt as string | null) })
  }
  if (rejected > 0) console.error(`[platform] connector ${connector.definition.name}: hostedLinks.listAccounts gave ids outside account_identity.pattern`)
  return listed
}

/**
 * Le retour du tiers sur l'adresse de retour (`GET hosted-link/callback?request=<demande>`) : la demande lue à la
 * personne et à l'organisation de l'appel, non consommée, non échue ; l'indice du tiers (sous le nom de
 * `accountIdentity`) contrôlé avant tout appel au tiers, et exigé pour un compte qui n'est pas déjà à la personne ; les comptes de la clé listés, les gardes appliquées
 * (`hostedCandidates`), chaque candidat sondé (`chooseHostedCandidate`), puis le seul vivant lié sur le compte
 * personnel de la personne, nommé « <qui> (<connecteur>) ». Rend le compte et l'écran où revenir, que l'appelant reçoit
 * aussi sur un refus postérieur à la lecture de la demande (`details.returnTo`). Refus : `not_found` (demande inconnue,
 * d'une autre personne ou consommée ; `no_candidate`), `invalid_arguments` (indice hors liste blanche ; `expired`),
 * `not_enabled` (`candidates_dead`, port ou champ de l'hôte absent), `conflict` (`ambiguous_candidates`, libellé pris),
 * `forbidden` (dont `terms_required` : demande sans accord gardé ; `seat_required` : sans siège valide d'un connecteur à sièges, lu à l'écriture sous verrou),
 * `internal` (source de limites qui répond sans `host_seats_max` pour un connecteur à sièges, avant l'écriture),
 * `upstream_error` ; `not_enabled` (`closed`) : connecteur bloqué depuis le départ, avant tout appel au tiers et
 * encore à l'écriture. Rien n'est rangé sur un refus, et la demande reste ouverte jusqu'au cinquième retour refusé
 * (`COUNTED_REFUSALS`) : elle échoit alors, et la personne recommence. Un retour se compte avant tout appel au tiers
 * (`take_hosted_return`), et se rend quand il n'a pas jugé le compte (`settle_hosted_return`).
 */
export async function linkHostedAccount(db: PlatformDb, identity: Identity, query: Record<string, string>): Promise<{ account: AccountSummary; returnTo: string }> {
  const parsed = hostedLinkReturnSchema.safeParse(query)
  if (!parsed.success) throw hostedRefusal("not_found", "")
  const [pending] = await inTransaction(db, "linkHostedAccount: hosted_link_requests", (sql) => sql<PendingRequest[]>`
    select connector, return_to, created_at, terms_agreement_id, expires_at <= now() as expires, consumed_at is not null as consumed
      from platform.hosted_link_requests
     where id = ${parsed.data.request} and org_id = ${identity.org.id} and user_id = ${identity.user.id}`)
  if (!pending || pending.consumed) throw hostedRefusal("not_found", "")
  const returnTo = pending.return_to ?? CONSENT_DEFAULT_RETURN
  let taken = false
  try {
    const opened = await openedConnector(db, identity, pending.connector)
    const declaredLabel = opened?.definition.label ?? pending.connector
    if (pending.expires) throw hostedRefusal("expired", declaredLabel)
    await takeHostedReturn(db, parsed.data.request, declaredLabel)
    taken = true
    const connector = hostedConnector(pending.connector, opened, identity.org)
    // Un connecteur bloqué entre le départ et le retour : refusé avant tout appel au tiers (`closed`).
    await requireUsableConnector(db, identity, pending.connector)
    const label = connector.definition.label
    // Une demande partie sans accord gardé, sous un paquet d'avant : rien n'est lié. Une version changée depuis le départ : celle
    // que la personne a acceptée est gardée, la nouvelle se demande à la reconnexion.
    if (pending.terms_agreement_id === null) throw hostedRefusal("terms_required", label)
    const hint = query[connector.identityOf.name]
    if (hint !== undefined && !acceptedId(connector, hint)) throw hostedRefusal("invalid_arguments", label)
    const listed = await listedAccounts(connector)
    const name = connector.definition.name
    const ownership = await inTransaction(db, "linkHostedAccount: ownership", async (sql) => {
      const mine = await myHostedAccounts(sql, name)
      const elsewhere = await sql<{ id: string }[]>`select id from platform.hosted_linked_elsewhere(${name}, ${listed.map((account) => account.id)}::text[]) as id`
      return { mine: new Set(mine.map((row) => row.linked_id)), elsewhere: new Set(elsewhere.map((row) => row.id)) }
    })
    const found = hostedCandidates(listed, ownership, { createdAt: new Date(pending.created_at), ...(hint !== undefined ? { hint } : {}) })
    if ("refusal" in found) throw hostedRefusal(found.refusal, label)
    const probed = []
    for (const account of found.candidates) probed.push({ account, probe: await probe(connector, account.id) })
    const chosen = chooseHostedCandidate(probed)
    if ("unavailable" in chosen) throw upstream(connector, "probe")
    if ("refusal" in chosen) throw hostedRefusal(chosen.refusal, label)
    const createdAt = ownership.mine.has(chosen.account.id) ? null : chosen.account.createdAt
    const { capacity, seatsMax } = await personalSeating(db, identity, name)
    const account = await link(db, identity, connector, { requestId: parsed.data.request, agreementId: pending.terms_agreement_id, id: chosen.account.id, createdAt, who: chosen.label, seatsMax, named: hint !== undefined, capacity })
    return { account, returnTo }
  } catch (error) {
    if (taken) await settleHostedReturn(db, parsed.data.request, error)
    if (error instanceof PlatformError) throw new PlatformError(error.code, error.message, { ...error.details, returnTo })
    throw error
  }
}
