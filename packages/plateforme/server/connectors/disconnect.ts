// Déconnecter et supprimer un compte à consentement (`connecteurs-et-comptes.md` § Déconnecter et supprimer) : le geste de
// qui gère le compte (`disconnectAccount`), le même effacement pour le compte d'un membre parti (`departed-accounts.ts`),
// et le retrait, par son titulaire, de toute l'autorisation donnée chez le tiers (`withdrawAuthorization`). Le tiers révoque
// l'autorisation entière, pas un compte : elle n'est révoquée qu'avec le dernier compte qui y tient, toutes organisations
// comprises, sous le verrou de l'autorisation puis celui des échanges du compte. Chez nous, l'effacement a toujours lieu.
// Aucune réponse ne dit qu'un autre compte existe, ni si le tiers a été joint ; l'issue ne va qu'au log du serveur. Sans ce
// module, un compte ne pourrait qu'être désactivé, ses jetons gardés.
import type { AccountDisconnection, AuthorizationWithdrawal } from "../../schemas"
import { applicationFamily, type DeclaredAccess, type DeclaredConnector } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { changedMeanwhile, inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { parseId } from "../members"
import { closedOrOpenScope } from "../private-connectors/served"
import type { Tx } from "../sql"
import type { AccountRow } from "./account-rows"
import { guardedFetch } from "./address-guard"
import type { ConsentApplication } from "./auth"
import { managedAccount } from "./accounts"
import { HOST_CONSENT_CONNECTOR, HOST_CONSENT_CONNECTOR_LABEL } from "./definition"
import { HELD_ELSEWHERE, withExchangePlace } from "./exchange-slots"
import type { ConsentRevocation } from "./oauth-user"
import { heldForRevocation } from "./org-application"
import { lockProviderGrant } from "./provider-grant"
import { needsApplication, revokeAtProvider, type RevocationCall } from "./revocation"
import { exchangeBoundMs, TOKEN_EXCHANGE_TIMEOUT_MS } from "./token-endpoint"
import { lockExchanges } from "./token-store"
import { decryptCredential, decryptToken } from "./vault"

/** Ce que dure au moins un effacement dont le connecteur sait révoquer : sa durée ne dit pas si le tiers a été joint. */
const ERASURE_FLOOR_MS = 1_500

/**
 * Un compte à consentement : ce que la réponse en dit, et de quoi révoquer (`null` : la description ne le dit pas, ou
 * connecteur privé). `byOrganisation` : l'application est celle de l'organisation, que seule la transaction du geste lit
 * (`resolved`) ; celle de `revocation` est alors nulle.
 */
export type ConsentAccount = { said: AccountDisconnection; revocation: RevocationCall | null; byOrganisation: boolean; timeoutMs: number }

/**
 * Ce qu'est le consentement d'un compte lu, ou `null` si son accès n'en est pas un. Un accès qui n'est plus déclaré se
 * déconnecte quand même, sans rien demander au tiers, s'il ne tient aucune autorisation (`heldHere`). Un connecteur privé ne
 * révoque pas : ses adresses et l'identifiant qu'il lit sont ceux que l'organisation a écrits, qui pourraient viser
 * l'autorisation d'un autre.
 */
export async function consentAccountOf(db: PlatformDb, identity: Identity, row: AccountRow): Promise<ConsentAccount | null> {
  // Un connecteur refermé se déconnecte encore : la vue ne juge pas de l'ouverture.
  const scope = await closedOrOpenScope(db, identity, row.connector)
  return consentOf(scope.declared(row.connector), scope.secretOrigin(row.connector) !== null, row)
}

/** `consentAccountOf`, le connecteur du compte déjà trouvé (`null` : plus déclaré) ; `isPrivate` : un connecteur privé. */
export function consentOf(declared: DeclaredConnector | null, isPrivate: boolean, row: Pick<AccountRow, "id" | "connector" | "application_id"> & { access?: string | null }): ConsentAccount | null {
  const access: DeclaredAccess | undefined = declared?.accesses.find((candidate) => candidate.name === (row.access ?? null))
  if (access && access.auth.kind !== "user_consent") return null
  const revoke: ConsentRevocation | null = access?.auth.kind === "user_consent" && !isPrivate ? access.auth.revoke : null
  const byOrganisation = row.application_id !== null
  const application = byOrganisation ? null : (access?.application ?? null)
  return {
    said: {
      provider: application?.provider ?? (byOrganisation ? applicationFamily(row.connector)?.label : undefined) ?? declared?.definition.label ?? (row.connector === HOST_CONSENT_CONNECTOR ? HOST_CONSENT_CONNECTOR_LABEL : row.connector),
      // Le nom que l'organisation a donné à la sienne chez le tiers n'est pas connu d'ici.
      application: application?.name ?? null,
      ...(revoke?.manageUrl ? { manageUrl: revoke.manageUrl } : {}),
    },
    revocation: access && revoke ? { definition: access.definition, revoke, application, accountId: row.id } : null,
    byOrganisation,
    timeoutMs: access?.definition.timeoutMs ?? TOKEN_EXCHANGE_TIMEOUT_MS,
  }
}

/** Un compte ouvert pour sa révocation ; `shared` : un autre compte tient encore à la même autorisation ; `application_id` : l'application de l'organisation qui l'a connecté ; `pending` : non un compte, mais une autorisation à révoquer (`pending-revocations.ts`), dont `token` est le jeton à envoyer. */
export type Opened = { provider_grant: string | null; secret: string | null; token: string | null; shared: boolean; application_id: string | null; pending?: boolean }

export const readDisconnection = async (sql: Tx, id: string): Promise<Opened | null> => {
  const [row] = await sql<Opened[]>`select provider_grant, secret, token, shared, application_id from platform.account_disconnection(${id})`
  return row ?? null
}

/** Le jeton à révoquer, en clair ; absent ou illisible (clé du coffre changée, dit au log par le coffre) : `null`, rien ne part. */
export function tokenToRevoke(id: string, { revoke }: RevocationCall, opened: Pick<Opened, "secret" | "token" | "pending">): string | null {
  try {
    if (opened.pending || revoke.token === "access_token") return opened.token === null ? null : decryptToken(id, opened.token)
    const secret = opened.secret === null ? null : decryptCredential(id, opened.secret)
    return secret && "fields" in secret ? (secret.fields.refresh_token ?? null) : null
  } catch (error) {
    if (error instanceof PlatformError) return null
    throw error
  }
}

/** Le `fetch` de l'hôte, lu à l'appel ; le transport gardé vers une adresse saisie avec l'application. */
const revokeNow = (call: RevocationCall, token: string) => revokeAtProvider(call, token, call.revoke.login ? guardedFetch() : (address, init) => fetch(address, init))

/** L'issue chez le tiers, pour le log du serveur et l'opérateur d'une suppression, jamais pour un client. */
export type Outcome = "confirmed" | "unconfirmed" | "not asked"

/**
 * Où se lit et s'efface un compte : la transaction, et sa lecture (`null` : parti, ou pas à l'appelant). `application` :
 * comment y lire l'application d'une organisation, sans quoi la table la donne.
 */
export type GrantSession = {
  transaction<T>(service: string, fn: (sql: Tx) => Promise<T>): Promise<T>
  read(sql: Tx, id: string): Promise<Opened | null>
  application?: (sql: Tx, id: string) => Promise<ConsentApplication | null>
}

/** La session du serveur pour l'appelant : ses droits sur le compte, relus par la base. */
const callerGrants = (db: PlatformDb): GrantSession => ({ transaction: (service, fn) => inTransaction(db, service, fn, "server"), read: readDisconnection })

/**
 * `run` avec le compte ouvert, sous le verrou de son autorisation puis celui de ses échanges, dans une transaction du
 * serveur : aucun consentement ni aucune déconnexion de la même autorisation, aucun renouvellement de ce compte, ne passe
 * pendant ce temps. Un verrou tenu ailleurs rend la connexion et se redemande (`withExchangePlace`). `lost` : le refus quand
 * le compte a changé ou n'est plus à l'appelant.
 */
function underGrantLock<T>(session: GrantSession, id: string, account: ConsentAccount, use: { service: string; lost: () => PlatformError; run: (sql: Tx, opened: Opened) => Promise<T> }): Promise<T> {
  const boundMs = exchangeBoundMs(account.timeoutMs)
  return withExchangePlace({ accountId: id, privateOrgId: null }, boundMs, () =>
    session.transaction(use.service, async (sql) => {
      const before = await session.read(sql, id)
      if (!before) throw use.lost()
      if (before.provider_grant !== null && !(await lockProviderGrant(sql, before.provider_grant))) return HELD_ELSEWHERE
      if (!(await lockExchanges(sql, id, boundMs))) return HELD_ELSEWHERE
      // Relu sous les verrous : une autre autorisation entre-temps n'est pas celle qu'on tient, tout se refait.
      const opened = await session.read(sql, id)
      if (!opened) throw use.lost()
      return opened.provider_grant === before.provider_grant ? use.run(sql, opened) : HELD_ELSEWHERE
    }),
  )
}

/**
 * Le compte et l'application qui l'a connecté, relue sous les verrous : un jeton ne se révoque qu'avec elle, quelle que soit
 * celle que dit l'ouverture aujourd'hui. Partie ou à ressaisir : aucune, jamais celle de l'hôte à la place.
 */
export async function resolved(sql: Tx, account: ConsentAccount, opened: Pick<Opened, "application_id">, application = heldForRevocation): Promise<ConsentAccount> {
  if (!account.revocation) return account
  if (opened.application_id === null) return account.byOrganisation ? { ...account, byOrganisation: false } : account
  return { ...account, byOrganisation: false, revocation: { ...account.revocation, application: await application(sql, opened.application_id) } }
}

type Erasure = { id: string; account: ConsentAccount; service: string; lost: () => PlatformError; remove: (sql: Tx, outcome: Outcome, opened: Opened, account: ConsentAccount) => Promise<void> }

/**
 * Révoque l'autorisation d'un compte chez le tiers s'il est le dernier à y tenir, puis appelle `remove`, qui l'efface :
 * une personne quoi que réponde le tiers, un opérateur selon l'issue (`doomed-grants.ts`). Un compte sans empreinte (connecté avant elle) n'est pas révoqué : on ne sait pas si un autre
 * tient à la même autorisation, et la couper serait le geste de trop.
 */
export function revokeAndRemove(session: GrantSession, { id, account, service, lost, remove }: Erasure): Promise<Outcome> {
  return underGrantLock(session, id, account, {
    service,
    lost,
    async run(sql, opened): Promise<Outcome> {
      const own = await resolved(sql, account, opened, session.application)
      const revocation = canRevoke(own) ? own.revocation : null
      const token = revocation && opened.provider_grant !== null && !opened.shared ? tokenToRevoke(id, revocation, opened) : null
      const outcome = revocation && token !== null ? ((await revokeNow(revocation, token)) ? "confirmed" : "unconfirmed") : "not asked"
      await remove(sql, outcome, opened, own)
      return outcome
    },
  })
}

/**
 * Le refus d'effacer un compte qui tient une autorisation que ce processus ne sait pas révoquer (connecteur non déclaré,
 * déclaré sans révocation, ou sans l'application OAuth que le tiers exige) : ses jetons sont le seul moyen de la retirer, un processus qui le déclare finira le geste.
 * Le même qu'un autre compte y tienne ou non : la réponse ne dit pas qu'il existe.
 */
const heldHere = (provider: string) =>
  new PlatformError(
    "not_enabled",
    `This account still holds an authorization at ${provider} that this server cannot withdraw: ${provider} is not available here at the moment. Nothing was deleted. Retry later, or disable the account and ask whoever runs this application.`,
    { reason: "revocation_unavailable" },
  )

/**
 * Vrai si ce processus a de quoi demander la révocation : déclarée, et l'application OAuth quand il la faut (`needsApplication`).
 * Celle d'une organisation, tant qu'elle n'est pas lue (`resolved`), est tenue pour présente.
 */
export const canRevoke = ({ revocation, byOrganisation }: ConsentAccount): boolean =>
  revocation !== null && (!needsApplication(revocation.revoke) || revocation.application !== null || byOrganisation)

/** Refuse (`heldHere`) l'effacement d'un compte qui tient une autorisation, quoi que déclare son accès ; un compte hébergé, jamais lu, passe. */
export async function refuseHeldGrant(sql: Tx, id: string, provider: string): Promise<void> {
  if ((await readDisconnection(sql, id))?.provider_grant) throw heldHere(provider)
}

/**
 * Efface un compte à consentement pour son appelant (`revokeAndRemove`), sauf s'il tient une autorisation que ce processus
 * ne sait pas révoquer (`heldHere`). Dure au moins `ERASURE_FLOOR_MS` quand le connecteur sait révoquer, révocation ou
 * non ; l'issue ne va qu'au log.
 */
export async function eraseConsentAccount(db: PlatformDb, identity: Identity, erasure: Erasure): Promise<void> {
  const { id, account, service } = erasure
  const remove: Erasure["remove"] = async (sql, answer, opened, own) => {
    if (!canRevoke(own) && opened.provider_grant !== null) throw heldHere(own.said.provider)
    await erasure.remove(sql, answer, opened, own)
  }
  const [outcome] = await Promise.all([revokeAndRemove(callerGrants(db), { ...erasure, remove }), account.revocation ? new Promise((done) => setTimeout(done, ERASURE_FLOOR_MS)) : null])
  console.warn(`[platform] ${service}: account ${id} erased by ${identity.user.id}, revocation at the provider ${outcome}`)
}

/** Le refus d'un compte qui ne tient pas du consentement d'une personne. */
const notAConsent = (label: string) =>
  new PlatformError("invalid_arguments", `Account « ${label} » does not hold a person's consent: it cannot be disconnected. Disable it instead.`)

/**
 * Déconnecte et supprime un compte à consentement (`DELETE admin/accounts/<id>/disconnection`), avec ses jetons, ses
 * partages et leur journal : à qui le gère (`managedAccount`). La réponse nomme le tiers, l'application qu'il montre et la
 * page où retirer l'autorisation ; la même dans tous les cas. Refus : inconnu ou invisible (`not_found`), non géré ou
 * compte d'un membre parti (`forbidden`), compte sans consentement (`invalid_arguments`), autorisation que ce processus ne
 * sait pas révoquer (`not_enabled`), compte changé entre-temps (`conflict`).
 */
export async function disconnectAccount(db: PlatformDb, identity: Identity, accountId: unknown): Promise<AccountDisconnection> {
  const id = parseId(accountId, "account")
  const row = await managedAccount(db, identity, id, { service: "disconnectAccount", gesture: "Disconnecting" })
  const account = row.owner_kind === "user" && row.mode === "reel" ? await consentAccountOf(db, identity, row) : null
  if (!account) throw notAConsent(row.label)
  const lost = () => changedMeanwhile("disconnectAccount", id, `Account « ${row.label} » changed meanwhile. Reload it and retry.`)
  await eraseConsentAccount(db, identity, {
    id,
    account,
    service: "disconnectAccount",
    lost,
    async remove(sql) {
      const [{ deleted }] = await sql<{ deleted: boolean }[]>`select platform.delete_disconnected_account(${id}) as deleted`
      if (!deleted) throw lost()
    },
  })
  return account.said
}

/**
 * Retire chez le tiers toute l'autorisation que porte un compte (`POST admin/accounts/<id>/provider-revocation`), à son
 * titulaire seul, sans attendre qu'il soit le dernier : tous les comptes qui y tiennent restent dans la liste, leurs jetons
 * effacés, à reconnecter. Sans réponse favorable du tiers (`confirmed: false`), rien ne change chez nous : le geste se
 * refait. Refus : inconnu ou invisible (`not_found`), d'un autre que son titulaire (`forbidden`), connecteur qui ne dit pas
 * comment révoquer (`invalid_arguments`).
 */
export async function withdrawAuthorization(db: PlatformDb, identity: Identity, accountId: unknown): Promise<AuthorizationWithdrawal> {
  const id = parseId(accountId, "account")
  const row = await managedAccount(db, identity, id, { service: "withdrawAuthorization", gesture: "Withdrawing the authorization of" })
  if (row.owner_kind !== "user" || row.owner_user_id !== identity.user.id) {
    throw new PlatformError("forbidden", `Only the owner of « ${row.label} » can withdraw the authorization they gave.`)
  }
  const account = row.mode === "reel" ? await consentAccountOf(db, identity, row) : null
  if (!account) throw notAConsent(row.label)
  const { said, revocation } = account
  if (!revocation) throw new PlatformError("invalid_arguments", `Withdrawing an authorization of ${said.provider} from here is not possible: disconnect the account, then withdraw it at ${said.provider}.`)
  const confirmed = await underGrantLock(callerGrants(db), id, account, {
    service: "withdrawAuthorization",
    lost: () => changedMeanwhile("withdrawAuthorization", id, `Account « ${row.label} » changed meanwhile. Reload it and retry.`),
    async run(sql, opened) {
      const { revocation: own } = await resolved(sql, account, opened)
      const token = tokenToRevoke(id, revocation, opened)
      if (!own || token === null || !(await revokeNow(own, token))) return false
      await sql`select platform.forget_provider_grant(${id}, ${`its ${said.provider} authorization was withdrawn`})`
      return true
    },
  })
  console.warn(`[platform] withdrawAuthorization: account ${id} by ${identity.user.id}, revocation at the provider ${confirmed ? "confirmed" : "unconfirmed"}`)
  return { provider: said.provider, confirmed, ...(said.manageUrl ? { manageUrl: said.manageUrl } : {}) }
}
