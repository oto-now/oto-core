// Le parcours du consentement d'une personne à un connecteur `oauth2_user` (`connecteurs-et-comptes.md` § Consentement
// d'une personne) : le départ, pour la personne connectée, qui rend l'adresse d'autorisation du tiers ; puis le retour
// sur l'adresse de retour du paquet, qui échange le code, lit qui a consenti et range les jetons, chiffrés, sur le
// compte personnel de cette personne (créé, ou reconnecté). Le même parcours range le consentement d'une personne à
// l'API de l'hôte de son organisation, quand son client MCP est tiers (`host-api/consent-access.ts`, connecteur
// `host_api`). La demande en cours tient dans `connector_consents` : le
// `state` est tiré au hasard (256 bits), la base n'en garde que l'empreinte, il est lié à la personne, à
// l'organisation, au connecteur et à son accès (pour un connecteur à plusieurs accès), vaut dix minutes et ne sert qu'une fois ; la preuve PKCE en est tirée par la clé du
// coffre ; la demande retient aussi l'origine de confiance de l'organisation d'où part le consentement. L'application
// OAuth est celle que l'hôte a fournie à `registerConnectors` (pour l'API d'un hôte : le client de consentement de l'instance chez son
// émetteur, `cell.ts` ; pour un connecteur privé : celle que l'organisation a saisie, `private-connectors/application.ts` ; pour un connecteur
// partagé que l'organisation connecte par la sienne : `org-application.ts`).
// La demande d'un connecteur privé retient en plus la liaison servie au départ et le client envoyé : au retour, le code
// ne part que si ni l'une ni l'autre n'a changé, par le transport gardé. Avec une origine de retour commune (`consentReturnOrigin` de `registerConnectors`), le tiers
// renvoie à cette origine, et la demande, retrouvée par son `state`, renvoie le navigateur à l'adresse de retour de
// l'organisation d'où il est parti. Sans ce module, un compte `oauth2_user` ne se connecterait pas. Aucun jeton, code
// ni secret n'est rendu ni journalisé.
import { createHash, randomBytes } from "node:crypto"
import { connectorConsentReturnSchema, connectorConsentSchema } from "../../schemas/connectors"
import { consentReturnOrigin } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { fromDatabaseError, invalidInput, isUniqueViolation, PlatformError } from "../errors"
import { hostConsentAccess } from "../host-api/consent-access"
import type { Identity } from "../identity"
import { PRIVATE_KEY } from "../private-connectors/binding"
import { connectorScopeFor } from "../private-connectors/served"
import type { Tx } from "../sql"
import { orgLimits, requireAccountCapacity, type LimitScope } from "../limits"
import { requestedAccess } from "./accesses"
import { accountRows } from "./account-rows"
import { labelTaken, summary, type AccountSummary } from "./accounts"
import { guardedFetch } from "./address-guard"
import type { ConsentApplication } from "./auth"
import { accessAsk, agreementIn, attachAgreement, requireAgreement, termsRequired, type AgreementAsk, type TermsAcceptance } from "./agreement"
import type { ConnectWhere } from "./connect-link"
import { applicationOfConsent, changedSince, type OrganisationConsent, type StartedWith } from "./consent-application"
import { consentingIdentity } from "./consent-identity"
import { consentLabel } from "./consent-label"
import { consentAtLevel, requireNamedLevel } from "./consent-level"
import { CONSENT_DEFAULT_RETURN } from "./return-address"
import { connectorConsentRedirectUri, returnKeyOf, stateHash } from "./consent-return"
import { keepDeclaredConnector } from "./declaration"
import { HOST_CONSENT_CONNECTOR, type ConnectorView } from "./definition"
import type { Fetch } from "./http"
import { requireExpectedDomain } from "./identity-token"
import { authorizationAddress, exchangeCode, type ConsentFlow, type ConsentTokens } from "./oauth-user"
import { keepReplaced, lockGrants, retryRevocation } from "./pending-revocations"
import { providerGrant } from "./provider-grant"
import { requireGrantedScopes, requireSameOrganization } from "./provider-organization"
import { consentVerifier, encryptCredential, encryptToken } from "./vault"
import { barrierIn, closedConnector, requireUsableConnector, type ConnectorBarrier } from "./adoption"
import { keepHostedAccount, reactivationRefusal, takesBack } from "./account-changes"
import { seatRequired } from "./seat-guard"

/** Durée d'une demande de consentement. */
const CONSENT_TTL_MINUTES = 10

const challengeOf = (verifier: string) => createHash("sha256").update(verifier, "ascii").digest("base64url")

/**
 * Ce qui se consent : le connecteur (`connector`, le nom que la base écrit et cherche : la clé d'un connecteur privé, dont
 * la `definition` porte l'espace lisible) et son accès (`name`, `null` pour un connecteur à un seul accès), son parcours,
 * son application OAuth, et ce qui la dit de l'organisation (`organisation`, `null` pour toute autre), la liaison servie d'un connecteur privé (`origin`, `null` pour tout autre), par où partent ses
 * demandes (`fetcher` : le transport gardé d'un connecteur privé), et ce que le retour range. `consented` : le libellé du compte et
 * l'empreinte de l'autorisation (`provider-grant.ts` ; `null` : rien à révoquer), lus chez le tiers en une fois avec les jetons neufs ; `settings` : les réglages rangés sur le compte ; `single` : un seul compte par personne pour ce connecteur, que
 * la reconnexion reprend quel que soit son libellé ; `level` : le niveau d'accès demandé (`consent-level.ts`), `null` sans niveaux, et `offered`, ceux qui s'offrent au choix ; `keep` : ajoute le connecteur à `platform.connectors` avant la
 * première ligne qui le cite. Un accès déclaré (`declaredConsent`), ou l'API de l'hôte de l'organisation
 * (`host-api/consent-access.ts`).
 */
export type ConsentAccess = {
  connector: string
  definition: ConnectorView
  name: string | null
  auth: ConsentFlow
  application: ConsentApplication
  organisation: OrganisationConsent | null
  origin: string | null
  fetcher: () => Fetch
  consented: (tokens: ConsentTokens, pacingKey: string) => Promise<Consented>
  settings: Record<string, string>
  single: boolean
  level: string | null
  offered: readonly string[]
  /** Le texte à accepter avant de partir ; `null` : aucun (connecteur privé, API de l'hôte). */
  ask: AgreementAsk | null
  keep: (sql: Tx) => Promise<void>
}

/** Ce qu'un consentement donne au compte : son libellé, l'empreinte de l'autorisation chez le tiers, et les organisations du tiers où il vaut (aucune : non dite). */
type Consented = { label: string; providerGrant: string | null; organizations?: readonly string[] }

/** Le `fetch` de l'hôte, lu à l'appel, jamais au chargement : l'hôte (et un test) peut le remplacer. */
const hostFetcher = (): Fetch => (address, init) => fetch(address, init)

/** Ce qu'une demande nomme : l'accès d'un connecteur à plusieurs, et le niveau d'accès d'un connecteur à niveaux. */
type Asked = { access?: string; level?: string }

/**
 * L'accès à consentement d'un connecteur déclaré, dans la vue de l'organisation, avec son application OAuth : le seul d'un connecteur à un seul accès,
 * ou celui que la saisie nomme (`access`, exigé pour un connecteur à plusieurs, `requestedAccess`) ; sinon le refus
 * nommé ; aux droits du niveau d'accès demandé (`consentAtLevel`). Le compte porte le nom de qui a consenti, lu par l'identité déclarée. Au retour (`started`), la définition d'un
 * connecteur privé doit être liée aux mêmes adresses qu'au départ (`definition_changed`), avant toute lecture de son
 * application.
 */
async function declaredConsent(where: ConnectWhere, name: string, asked: Asked, started: StartedWith | null): Promise<ConsentAccess> {
  const { db, identity: caller } = where
  const scope = await connectorScopeFor(db, caller, name)
  const origin = scope.secretOrigin(name)
  const connector = scope.declared(name)
  if (started && connector && origin !== started.origin) throw changedSince(`The addresses of ${connector.definition.label}`, "definition_changed")
  if (!connector) throw new PlatformError("invalid_arguments", `Connector ${name} does not connect by a person's consent.`)
  const declared = requestedAccess(connector, asked.access)
  const { identity } = declared
  if (declared.auth.kind !== "user_consent" || !identity) {
    const of = declared.name === null ? `Connector ${name}` : `Access ${declared.name} of ${name}`
    throw new PlatformError("invalid_arguments", `${of} does not connect by a person's consent.`)
  }
  const definition = declared.definition
  const { auth, level, offered } = consentAtLevel({ definition, auth: declared.auth, application: declared.application }, asked.level)
  const { application, organisation } = await applicationOfConsent(where, { connector: name, origin }, declared, started)
  // Un connecteur privé ne révoque jamais : il n'a pas d'empreinte, quoi que dise sa définition.
  const revoke = origin === null ? auth.revoke : null
  return {
    connector: name,
    definition,
    name: declared.name,
    auth,
    application,
    organisation,
    origin,
    // Une adresse saisie, avec un connecteur privé ou avec l'application : le transport gardé.
    fetcher: origin === null && !auth.login ? hostFetcher : () => guardedFetch(),
    consented: async (tokens, pacingKey) => {
      const { who, subject, organizations } = await consentingIdentity({ definition, auth, application, identity }, tokens, pacingKey)
      return { label: consentLabel(who, definition.name), providerGrant: providerGrant(revoke, application, subject), organizations }
    },
    settings: {},
    single: false,
    level,
    offered,
    ask: accessAsk(declared),
    keep: (sql) => keepDeclaredConnector(sql, name, scope),
  }
}

/**
 * Ce qui se consent sous ce nom de connecteur : l'API de l'hôte de l'organisation (`HOST_CONSENT_CONNECTOR`, sans accès),
 * ou un accès à consentement déclaré.
 */
async function consentAccessOf(where: ConnectWhere, name: string, asked: Asked, started: StartedWith | null = null): Promise<ConsentAccess> {
  if (name !== HOST_CONSENT_CONNECTOR) return declaredConsent(where, name, asked, started)
  if (asked.access !== undefined) throw new PlatformError("invalid_arguments", `Connector ${name} has a single access: do not name one.`)
  if (asked.level !== undefined) throw new PlatformError("invalid_arguments", `Connector ${name} has no access levels: do not name one.`, { reason: "access_level" })
  return hostConsentAccess(where.db, where.identity)
}

/**
 * Pose la demande de consentement de la personne connectée (`state` à usage unique, dix minutes, lié à elle, à son
 * organisation, au connecteur et à son accès) et rend l'adresse d'autorisation du tiers, avec l'adresse de retour du
 * paquet (`connectorConsentRedirectUri`). La demande retient l'origine de confiance de l'organisation (`linkOrigin` :
 * `identityLinkOrigin`, l'hôte qui a résolu l'identité), où le retour commun renvoie ; sans elle, aucune, ce que le retour
 * commun refuse : avec une origine de retour commune déclarée, son absence est une erreur de l'appelant, dite et
 * journalisée. Pour un connecteur privé, elle retient aussi la liaison servie et le client envoyé ; par l'application de
 * l'organisation, cette application, son client et son adresse (`consumePending`).
 * `returnTo` : l'écran où revenir (`null` : l'écran Connecteurs). `acceptance` : l'accord sous lequel le consentement part,
 * écrit et retenu par la demande dans la même transaction ; `null` : aucun texte à accepter.
 * Les demandes échues de l'organisation sont purgées au passage. Lu par `startConnectorConsent` seul.
 */
export async function beginConsent(
  db: PlatformDb,
  identity: Identity,
  connector: ConsentAccess,
  where: { returnTo: string | null; origin: string; linkOrigin?: string; acceptance: TermsAcceptance | null },
): Promise<string> {
  const { returnTo, origin, acceptance } = where
  const retained = where.linkOrigin ?? null
  if (retained === null && consentReturnOrigin() !== null) {
    console.error("[platform] startConnectorConsent: a common consent return is declared, but no trusted organisation origin (linkOrigin) was given")
    throw new PlatformError("internal", "Internal error.")
  }
  const state = randomBytes(32).toString("base64url")
  const challenge = challengeOf(consentVerifier(state))
  await db
    .tx(async (sql) => {
      await sql`delete from platform.connector_consents where org_id = ${identity.org.id} and expires_at < now()`
      await connector.keep(sql)
      const agreement = connector.ask && acceptance ? await agreementIn(sql, identity, connector.ask, acceptance) : null
      await sql`
        insert into platform.connector_consents (state_hash, org_id, user_id, connector, access, return_to, origin, secret_origin, client_id, application_id, address, access_level, terms_agreement_id, expires_at)
        values (${stateHash(state)}, ${identity.org.id}, ${identity.user.id}, ${connector.connector}, ${connector.name}, ${returnTo}, ${retained},
                ${connector.origin}, ${connector.origin === null && connector.organisation === null ? null : connector.application.clientId},
                ${connector.organisation?.id ?? null}, ${(connector.organisation && connector.application.address) ?? null}, ${connector.level}, ${agreement?.id ?? null},
                now() + make_interval(mins => ${CONSENT_TTL_MINUTES}))`
    }, "server")
    .catch((error) => {
      throw fromDatabaseError(error, "startConnectorConsent: connector_consents")
    })
  const redirectUri = connectorConsentRedirectUri(origin, returnKeyOf(connector.connector))
  return authorizationAddress(connector.auth, { clientId: connector.application.clientId, address: connector.application.address, redirectUri, state, codeChallenge: challenge })
}

/**
 * Démarre le consentement de la personne connectée à un connecteur `oauth2_user`, ou à l'accès `oauth2_user` que la
 * saisie nomme d'un connecteur à plusieurs accès (`access`, gardé avec la demande), et rend l'adresse d'autorisation du
 * tiers, où l'envoyer : scopes de la description (pour un connecteur à niveaux d'accès, ceux du niveau `level` que la
 * personne a choisi, `full` à défaut, que la demande retient), `state` à usage unique, preuve PKCE (S256), adresse de retour du paquet à l'adresse
 * de l'organisation (`connectorConsentRedirectUri`) ; `linkOrigin`, l'origine de confiance de l'organisation
 * que la demande retient pour le retour commun (`beginConsent`). `return_to` : l'écran de l'hôte où revenir ensuite
 * (l'écran Connecteurs par défaut). Les demandes échues de l'organisation sont purgées au passage. Le connecteur
 * `host_api` consent à l'API de l'hôte de l'organisation (`host-api/consent-access.ts`). Refus : saisie invalide,
 * connecteur ou accès sans consentement, accès ou niveau d'accès inconnu ou de trop, niveau non dit alors que la personne a un compte restreint (`requireNamedLevel`), organisation sans API d'hôte
 * (`invalid_arguments`), application OAuth absente, ou à ressaisir pour un connecteur privé (`not_enabled`), connecteur bloqué par un administrateur
 * (`not_enabled`, `closed`) : ouvert par défaut, il ne se connecte plus une fois bloqué ; texte de l'hôte non accepté dans sa
 * version courante (`forbidden`, `terms_required`, avec l'adresse de la page), avant toute demande posée.
 */
export async function startConnectorConsent(db: PlatformDb, identity: Identity, input: unknown, options: { origin: string; linkOrigin?: string }): Promise<{ url: string }> {
  const parsed = connectorConsentSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const connector = await consentAccessOf({ db, identity, origin: options.linkOrigin ?? options.origin }, parsed.data.connector, { access: parsed.data.access, level: parsed.data.level })
  await requireUsableConnector(db, identity, parsed.data.connector)
  if (parsed.data.level === undefined) await requireNamedLevel(db, identity, { connector: connector.connector, access: connector.name, label: connector.definition.label, offered: connector.offered })
  const page = { origin: options.linkOrigin ?? options.origin, space: { kind: "user" as const }, access: connector.name }
  const acceptance = connector.ask && (await requireAgreement({ db, identity }, connector.ask, parsed.data.terms, page))
  return { url: await beginConsent(db, identity, connector, { returnTo: parsed.data.return_to ?? null, origin: options.origin, linkOrigin: options.linkOrigin, acceptance }) }
}

/** Une demande de consentement retrouvée et consommée : son connecteur, son accès, son niveau d'accès, l'écran où revenir, et ce que son départ a retenu. */
type PendingConsent = { connector: string; access: string | null; level: string | null; returnTo: string; started: StartedWith; agreementId: string | null }

/** Le refus d'un retour sans demande en cours à son `state` : inconnu, déjà servi, échu, ou d'une autre personne. */
const unknownConsent = () => new PlatformError("invalid_arguments", "This connection request is unknown, already used or expired. Connect the account again.")

/**
 * Consomme la demande de consentement de ce `state` : à la personne et à l'organisation de l'appel, non échue ; elle
 * est supprimée par la même requête, et ne sert donc qu'une fois. `null` : aucune. Sous le rôle du serveur, seul à lire le
 * client et la liaison du départ.
 */
async function consumePending(db: PlatformDb, identity: Identity, state: string | undefined): Promise<PendingConsent | null> {
  if (!state) return null
  const rows = await db
    .tx((sql) => sql<{ connector: string; access: string | null; return_to: string | null; secret_origin: string | null; client_id: string | null; application_id: string | null; address: string | null; access_level: string | null; terms_agreement_id: string | null }[]>`
      delete from platform.connector_consents
       where state_hash = ${stateHash(state)} and org_id = ${identity.org.id} and user_id = ${identity.user.id} and expires_at > now()
      returning connector, access, return_to, secret_origin, client_id, application_id, address, access_level, terms_agreement_id`, "server")
    .catch((error) => {
      throw fromDatabaseError(error, "completeConnectorConsent: connector_consents")
    })
  const [row] = rows
  if (!row) return null
  const started = { origin: row.secret_origin, clientId: row.client_id, applicationId: row.application_id, address: row.address }
  return { connector: row.connector, access: row.access, level: row.access_level, returnTo: row.return_to ?? CONSENT_DEFAULT_RETURN, started, agreementId: row.terms_agreement_id }
}

/**
 * Range le consentement sur le compte personnel de la personne : le sien de ce connecteur, de cet accès et de ce
 * libellé s'il existe (pour un connecteur à un seul compte par personne, `single`, le sien de ce connecteur, quel que soit
 * son libellé, qui prend le nouveau) : une reconnexion, actif de nouveau, raison et dernier test effacés ; sinon un compte neuf, réel,
 * qui retient l'accès (`null` pour un connecteur à un seul accès), sous les capacités de l'hôte, comme à sa création à la
 * main (`requireAccountCapacity` : `account_owner_kinds`, `accounts_per_owner_max`, sous le verrou des limites). Les
 * capacités ne sont lues chez l'hôte que pour un compte neuf, désactivé, ou qui porte une clé d'avant la bascule d'un
 * connecteur privé (`takesBack`) : mis de côté, il n'était pas compté, et le redevient. Sa clé est remplacée
 * par les jetons. Un compte désactivé (par sa personne, ce qui révoque son
 * consentement ; au retrait d'un siège ou d'un membre) ne redevient actif qu'après les contrôles de sa réactivation
 * (`enableAccount`) : les mêmes capacités, et un siège valide pour un compte relié d'un connecteur à sièges
 * (`reactivationRefusal`) ; refusé, rien n'est rangé. Un
 * compte désactivé ou retiré entre sa lecture et l'écriture : `conflict`, rien n'est rangé. Le même libellé sur un compte d'un autre accès est pris
 * (`conflict`) : un compte ne change jamais d'accès. Une reconnexion par une autre application révoque l'ancienne
 * autorisation si ce compte était le dernier à y tenir (`pending-revocations.ts`). Jetons chiffrés : le jeton de rafraîchissement dans le secret du
 * compte, le jeton d'accès et son échéance à part, les droits accordés en clair, le niveau d'accès demandé (qui borne les appels quels que soient ces droits), et pour un compte `single` ses réglages et
 * son libellé ; pour un connecteur privé, la liaison à laquelle le code vient d'être échangé (`secret_origin`), hors de
 * laquelle ces jetons ne partent plus, et l'application de l'organisation qui
 * l'a obtenu, par laquelle seule il se renouvelle et se révoque (`application_id`) ; écrits sous le rôle du serveur, seul à pouvoir les écrire.
 */
async function keepConsent(
  db: PlatformDb,
  identity: Identity,
  consent: { connector: ConsentAccess; consented: Consented; tokens: ConsentTokens; scopes: string[]; agreementId: string | null },
): Promise<AccountSummary> {
  const { connector, tokens, scopes } = consent
  const { label, providerGrant: grant } = consent.consented
  const { connector: name, name: access } = connector
  const orgId = identity.org.id
  const userId = identity.user.id
  const owner = { kind: "user" as const, teamId: null, userId }
  // Le compte que cette connexion reprend.
  const ownAccount = (sql: Tx) => sql<{ id: string; status: string; secret_origin: string | null }[]>`
    select id, status, secret_origin from platform.accounts
     where org_id = ${orgId} and connector = ${name} and access is not distinct from ${access}::text and owner_kind = 'user'
       and owner_user_id = ${userId} and (${connector.single} or lower(label) = lower(${label}))`
  let replaced: string | null = null
  // Les capacités de l'hôte ne se lisent que pour un compte de plus parmi ceux qui comptent (neuf, désactivé, mis de côté), hors de la transaction comme toute
  // capacité : la reconnexion d'un compte actif ou à reconnecter ne dépend pas de leur source. Le premier passage, sans
  // elles, s'arrête avant toute écriture quand il en a besoin (`limits`) ; le second les a.
  const write = (scope: LimitScope | null) => db
    .tx(async (sql): Promise<{ barrier: ConnectorBarrier } | { replaced: true } | { seatless: true } | { changed: true } | { limits: "needed" } | AccountSummary> => {
      // Avant toute lecture : une déconnexion en cours sur la même autorisation compte ce compte, ou finit avant qu'il ne s'écrive.
      const before = await lockGrants(sql, name, grant, () => ownAccount(sql))
      // Bloqué depuis le départ : ni compte ni jeton.
      const barrier = await barrierIn(sql, orgId, name)
      if (barrier) return { barrier }
      if (connector.organisation && !(await connector.organisation.still(sql))) return { replaced: true as const }
      const [own] = await ownAccount(sql)
      const aside = own !== undefined && takesBack(own, connector.origin)
      if (!own || own.status === "disabled" || aside) {
        if (!scope) return { limits: "needed" as const }
        // Désactivé : la reconnexion le réactive, comme `enableAccount`, et seulement après ses contrôles ; un compte neuf :
        // les capacités de l'hôte, comme à sa création à la main (`createAccount`), sous le verrou des limites.
        // Mis de côté par un changement de mode : il compte de nouveau, sans rien d'autre à revérifier.
        if (!own || aside) await requireAccountCapacity(sql, scope, { connector: name, owner, except: own?.id, served: connector.origin })
        else if ((await reactivationRefusal(sql, scope, { id: own.id, connector: name, owner, served: connector.origin })) === "seatless") return { seatless: true as const }
        else await keepHostedAccount(sql, own.id)
      }
      let id = own?.id
      if (!id) {
        await connector.keep(sql)
        const [created] = await sql<{ id: string }[]>`
          insert into platform.accounts (org_id, connector, owner_kind, owner_team_id, owner_user_id, label, mode, access)
          values (${orgId}, ${name}, 'user', null, ${userId}, ${label}, 'reel', ${access})
          returning id`
        id = created.id
      }
      replaced = own ? await keepReplaced(sql, identity, { id, connector: name, access, before, next: grant, byOrganisation: connector.organisation !== null }) : null
      if (replaced === "changed") return { changed: true as const }
      const fields: Record<string, string> = tokens.refreshToken ? { refresh_token: tokens.refreshToken } : {}
      const written = await sql`
        update platform.accounts
           set secret_ciphertext = ${encryptCredential(id, fields)}, secret_fields = ${Object.keys(fields)}::text[], secret_updated_at = now(),
               secret_origin = ${connector.origin}, provider_grant = ${grant}, application_id = ${connector.organisation?.id ?? null},
               token_ciphertext = ${encryptToken(id, tokens.accessToken)}, token_expires_at = ${tokens.expiresAt}, token_obtained_at = now(),
               granted_scopes = ${scopes}::text[], access_level = ${connector.level}, settings = case when ${connector.single} then ${sql.json(connector.settings)} else settings end,
               label = case when ${connector.single} then ${label} else label end, status = 'active', status_reason = null
         where id = ${id} and (${own?.status ?? null}::text is null or status = ${own?.status ?? null}::text)
         returning id`
      // Aucune ligne : l'état lu a changé avant l'écriture (une désactivation, un retrait) ; rien n'est rangé.
      if (written.length === 0) return { changed: true as const }
      // Le compte écrit et l'organisation du tiers vont ensemble : le refus annule tout.
      if (connector.auth.login && connector.organisation) await requireSameOrganization(sql, { accountId: id, applicationId: connector.organisation.id }, consent.consented.organizations ?? [], { label: connector.definition.label, manageUrl: connector.auth.revoke?.manageUrl ?? null, named: connector.auth.organizationHeader !== undefined })
      if (consent.agreementId !== null) await attachAgreement(sql, id, consent.agreementId, { replaces: true })
      // Le dernier test portait sur l'ancienne connexion : il s'efface avec elle, comme à une nouvelle clé (`setAccountSecret`).
      await sql`select platform.forget_account_probe(${id})`
      const [row] = await accountRows(sql, orgId, { id })
      if (!row) {
        console.error(`[platform] completeConnectorConsent: account ${id} written but not read back`)
        throw new PlatformError("internal", "Internal error.")
      }
      return { ...summary(row) }
    }, "server")
    .catch((error) => {
      if (isUniqueViolation(error)) throw labelTaken(label, identity.org.name)
      throw fromDatabaseError(error, "completeConnectorConsent: accounts")
    })
  let kept = await write(null)
  if ("limits" in kept) kept = await write({ db, identity, limits: await orgLimits(identity.org) })
  if ("limits" in kept) {
    console.error(`[platform] completeConnectorConsent: account of ${name} still needs the host's capacities once they are read`)
    throw new PlatformError("internal", "Internal error.")
  }
  if ("barrier" in kept) throw await closedConnector(db, identity, name, kept.barrier)
  if ("replaced" in kept) throw changedSince(`The OAuth application of ${connector.definition.label}`, "application_changed")
  if ("seatless" in kept) throw await seatRequired(db, identity, name)
  if ("changed" in kept) {
    console.error(`[platform] completeConnectorConsent: account of ${name} changed between its reading and its writing`)
    throw new PlatformError("conflict", `Your ${connector.definition.label} account « ${label} » changed meanwhile. Connect it again.`)
  }
  // Les nouveaux jetons rangés : l'ancienne autorisation, d'une autre application, se révoque ; sans réponse, plus tard.
  if (replaced !== null) await retryRevocation(replaced)
  return kept
}

/** L'adresse d'un retour, telle qu'un log la nomme : une clé qui n'en a pas la forme vient de la requête, et n'y va jamais. */
const addressSaid = (key: string | null) => (key === null ? "the address of the connectors of this application" : PRIVATE_KEY.test(key) ? `the address of ${key}` : "an unknown address")

/**
 * Le retour du tiers sur l'adresse de retour (`GET connector-consent/callback`, ou `…/private-callback/<clé>`) : la demande de ce `state` consommée
 * (à la personne de l'appel, une seule fois), puis le code échangé contre les jetons, l'identité lue pour nommer le
 * compte, et les jetons rangés sur le compte personnel de la personne, qui retient l'accès de la demande. Rend le
 * compte et l'écran où revenir, que l'appelant reçoit même sur un refus postérieur à la consommation (`returnTo` du
 * refus, en `details`). `privateKey` : la clé que porte l'adresse appelée (`null` : aucune), exigée égale à celle de la
 * demande avant toute lecture d'application et tout envoi. Refus : demande
 * inconnue, servie, échue ou d'une autre personne, revenue par l'adresse d'un autre connecteur, consentement refusé par la personne ou le tiers, code refusé
 * (`invalid_arguments`) ; application refusée, identité absente, panne du tiers (`upstream_error`) ; libellé pris par un
 * autre compte (`conflict`) ; compte neuf ou désactivé que les capacités de l'hôte refusent (plafond, propriétaire non admis : `forbidden`,
 * `reason: limit` ; sans siège : `seatRequired`) ; compte désactivé ou retiré pendant l'écriture (`conflict`) ; connecteur bloqué depuis le départ (`not_enabled`, `closed`), avant l'échange du code et
 * encore à l'écriture ; connecteur privé ou application changés depuis le départ (`conflict`, `definition_changed`,
 * `application_changed`), avant l'échange ; demande partie sans l'accord que le connecteur demande (`forbidden`,
 * `terms_required`), avant l'échange aussi ; par l'application de l'organisation, un compte hors des domaines attendus
 * (`forbidden`, `domain`), ou, chez un tiers où chaque organisation a son hôte, des jetons d'un autre hôte (`forbidden`,
 * `provider_host`) ou un compte d'une autre organisation que le premier (`forbidden`, `provider_organization`) ; chez un tiers à régions, moins de droits que demandé (`forbidden`, `granted_scopes`). Rien n'est rangé sur un refus.
 */
export async function completeConnectorConsent(
  db: PlatformDb,
  identity: Identity,
  input: unknown,
  options: { origin: string; privateKey: string | null },
): Promise<{ account: AccountSummary; returnTo: string }> {
  const parsed = connectorConsentReturnSchema.safeParse(input)
  const pending = parsed.success ? await consumePending(db, identity, parsed.data.state) : null
  if (!parsed.success || !pending) throw unknownConsent()
  try {
    // La demande d'un connecteur ne revient que par son adresse : un code d'ailleurs ne s'échange jamais.
    if (returnKeyOf(pending.connector) !== options.privateKey) {
      console.error(`[platform] completeConnectorConsent: a request of ${pending.connector} came back by ${addressSaid(options.privateKey)}`)
      throw new PlatformError("invalid_arguments", "This connection came back by the address of another connector: nothing was sent. Connect the account again.")
    }
    // Sans ce que son départ a retenu, rien ne dirait qu'un connecteur privé ou son application a changé depuis : refus.
    if (options.privateKey !== null && pending.started.origin === null) throw unknownConsent()
    const connector = await consentAccessOf({ db, identity, origin: options.origin }, pending.connector, { access: pending.access ?? undefined, level: pending.level ?? undefined }, pending.started)
    // Un connecteur bloqué entre le départ et le retour : refusé avant d'échanger le code (`closed`).
    await requireUsableConnector(db, identity, pending.connector)
    const label = connector.definition.label
    const { code, error, state } = parsed.data
    if (error !== undefined) {
      const said = /^[A-Za-z0-9_.-]{1,64}$/.test(error) ? error : "error"
      throw new PlatformError("invalid_arguments", said === "access_denied" ? `The connection to ${label} was refused or cancelled.` : `${label} did not give the authorization (${said}).`)
    }
    if (!code || !state) throw new PlatformError("invalid_arguments", `${label} came back without an authorization code. Connect the account again.`)
    // Partie sans accord gardé, sous un paquet ou une déclaration d'avant : le code ne s'échange pas, et rien n'est lié.
    if (connector.ask && pending.agreementId === null) throw await termsRequired(connector.ask, { origin: options.origin, space: { kind: "user" }, access: connector.name })
    const pacingKey = `consent:${stateHash(state)}`
    const call = { definition: connector.definition, auth: connector.auth, application: connector.application, pacingKey, fetcher: connector.fetcher() }
    const tokens = await exchangeCode(call, { code, redirectUri: connectorConsentRedirectUri(options.origin, options.privateKey), verifier: consentVerifier(state) })
    // Avant toute autre lecture du tiers et tout rangement : ce jeton n'est ni gardé ni révoqué, sa révocation pourrait
    // couper une autorisation que cette personne tient ailleurs.
    const expected = connector.organisation?.expected
    if (expected && expected.claim !== null) requireExpectedDomain(tokens.idToken, { claim: expected.claim, allowed: expected.allowed, clientId: connector.application.clientId }, { label, manageUrl: connector.auth.revoke?.manageUrl ?? null })
    requireGrantedScopes(connector, tokens.scopes)
    const account = await keepConsent(db, identity, { connector, consented: await connector.consented(tokens, pacingKey), tokens, scopes: tokens.scopes ?? connector.auth.scopes, agreementId: pending.agreementId })
    return { account, returnTo: pending.returnTo }
  } catch (error) {
    if (error instanceof PlatformError) throw new PlatformError(error.code, error.message, { ...error.details, returnTo: pending.returnTo })
    throw error
  }
}
