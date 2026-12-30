// Ce que le compte de l'hôte et le compte rattaché ajoutent à la déclaration des connecteurs (`connecteurs-et-comptes.md`
// § Compte de l'hôte et compte rattaché) : le titulaire d'un champ (`holder`), l'identité d'un compte rattaché
// (`accountIdentity`) et sa place dans l'adresse de base, `act` de chaque fonction, et ce que l'hôte passe à
// `registerConnectors` pour eux (le lecteur de ses champs, le port du branchement), ses applications OAuth et l'origine
// de retour commune de leurs consentements. Lu par `declaration.ts` seule :
// module à part pour garder la déclaration à sa taille ; il n'en importe rien.
import type { PrivateApplication } from "../catalog/connector-source"
import { CatalogRegistrationError } from "../catalog/erp"
import { isJsonObject } from "../json"
import type { ConsentNotice } from "../../schemas/connectors"
import { isLinkOrigin } from "../../schemas/link-origin"
import { isConsentBinding, PRIVATE_KEY } from "../private-connectors/binding"
import { checkedConsentNotices } from "./consent-notice"
import type { ConnectorAccessFields, ConnectorDefinition, ConnectorFunctionDefinition, ConnectorView, HostCredentialReader, HostedLinkProvider, OAuthApplication } from "./definition"
import type { FilePickersOption } from "./file-picker"
import type { ServerOnlyOption } from "./server-only"
import { checkedHostedTerms, type HostedTerms } from "./hosted-terms-declaration"
import type { SharingNotice } from "./sharing-notice"
import type { TranslatedDescription } from "./translated-description"
import type { HostSendLimits } from "./send-declaration"
import { addressProblem, citesIdentity, type AddressSpec } from "./settings"

const HOLDERS = ["account", "host"]
/** Le motif d'un nom de champ, de réglage ou d'identité. */
export const FIELD_NAME = /^[a-z][a-z0-9_]{0,39}$/
/** Comme le libellé d'un connecteur. */
const IDENTITY_LABEL_MAX = 80

/** Le premier champ du credential (déjà contrôlé) dont le titulaire n'est ni `account` ni `host` ; `null` : aucun. */
export function holderProblem(definition: ConnectorView): string | null {
  const bad = definition.credential.find((field) => field.holder !== undefined && !HOLDERS.includes(field.holder))
  return bad ? `${definition.name}: credential field ${bad.name} has holder ${JSON.stringify(String(bad.holder))}: account or host.` : null
}

/**
 * L'identité d'un compte rattaché (`accountIdentity`) : refusée avec `oauth2_user` ; un nom de champ, un libellé, un
 * motif ancré qui se compile. `null` : aucun problème, ou aucune identité.
 */
export function accountIdentityProblem(definition: ConnectorDefinition): string | null {
  const identity = definition.accountIdentity
  if (identity === undefined) return null
  const head = `${definition.name}: accountIdentity`
  if (definition.auth?.kind === "oauth2_user") return `${head} does not go with oauth2_user: a consent's account is the person's own.`
  if (!isJsonObject(identity) || typeof identity.name !== "string" || !FIELD_NAME.test(identity.name)) return `${head} needs a name in lowercase ASCII letters, digits and _.`
  if (typeof identity.label !== "string" || !identity.label.trim() || identity.label.length > IDENTITY_LABEL_MAX) return `${head} needs a label of 1 to ${IDENTITY_LABEL_MAX} characters.`
  if (typeof identity.pattern !== "string" || !identity.pattern.startsWith("^") || !identity.pattern.endsWith("$")) return `${head}: pattern must be anchored (^…$).`
  try {
    new RegExp(identity.pattern)
  } catch {
    return `${head}: pattern is not a valid regular expression.`
  }
  return null
}

/** L'adresse de base contrôlée, l'identité admise après l'hôte et exigée quand le connecteur en déclare une. */
export function baseAddressProblem(definition: ConnectorDefinition, address: AddressSpec): string | null {
  const identity = definition.accountIdentity?.name
  const fault = addressProblem(`${definition.name}: baseUrl`, address, definition.settings ?? [], identity)
  if (fault) return fault
  return identity !== undefined && !citesIdentity(address, identity) ? `${definition.name}: baseUrl must cite the account identity {${identity}}, after the host.` : null
}

/**
 * `act` d'une fonction (booléen ; jamais vrai pour `read`, toujours pour `sensitive`) et l'identité du compte, qu'aucun
 * argument ne porte. `null` : aucun problème.
 */
export function functionHostProblem(definition: ConnectorDefinition, fn: ConnectorFunctionDefinition): string | null {
  if (typeof fn.act !== "boolean") return `${fn.name}: act must be true (the function engages or destroys) or false.`
  if (fn.act && fn.class === "read") return `${fn.name}: a read function never engages: act must be false.`
  if (!fn.act && fn.class === "sensitive") return `${fn.name}: a sensitive function engages: act must be true.`
  const identity = definition.accountIdentity?.name
  if (identity !== undefined && isJsonObject(fn.schema.properties) && Object.hasOwn(fn.schema.properties, identity)) {
    return `${fn.name}: no argument may carry the account identity ${identity}: it comes from the account, never from the agent.`
  }
  return null
}

/** Ce que l'hôte passe à `registerConnectors` pour ses champs, ses comptes rattachés, ses consentements, ses fonctions réservées et ses sélecteurs de fichiers. */
export type HostOptions = {
  /**
   * Le lecteur des champs `holder: host` de chaque connecteur qui en déclare, par nom de connecteur : appelé à chaque
   * appel, jamais gardé par le paquet. Sans lui, l'appel et le branchement d'un compte sont refusés nommément.
   */
  hostCredentials?: Readonly<Record<string, HostCredentialReader>>
  /**
   * Le port du branchement hébergé de chaque connecteur à `accountIdentity`, par nom de connecteur, construit par l'hôte
   * avec sa clé. Sans lui, « Connecter mon compte » est refusé nommément.
   */
  hostedLinks?: Readonly<Record<string, HostedLinkProvider>>
  /**
   * Le texte à accepter avant le branchement hébergé d'un connecteur à `accountIdentity`, par nom de connecteur : écrit
   * par l'hôte, en français et en anglais. Exigé avec `hostedLinks` : sans lui, la déclaration est refusée. Sans l'accord
   * à sa version courante, aucun lien du tiers n'est créé.
   */
  hostedTerms?: Readonly<Record<string, HostedTerms>>
  /**
   * Le rappel à confirmer avant de partager un compte personnel, par nom de connecteur : écrit par l'hôte, en français et
   * en anglais. Avec lui, l'écran, l'API et le MCP d'administration ne posent la règle qu'une fois confirmée.
   */
  sharingNotices?: Readonly<Record<string, SharingNotice>>
  /**
   * Les plafonds d'envoi que l'hôte change, par nom de connecteur, sans nouvelle version du connecteur : chaque valeur
   * donnée remplace celle de sa déclaration (`sendLimits`), les autres restent.
   */
  sendLimits?: Readonly<Record<string, HostSendLimits>>
  /**
   * Ce que la personne lit avant de donner son consentement chez le tiers, par connecteur `oauth2_user` : ce qui est lu, ce
   * qui est modifié (`null` : rien), pourquoi, à qui les données vont, et l'adresse `https` de la politique de
   * confidentialité, dans la langue des écrans. Sans lui, l'écran garde son texte général.
   */
  consentNotices?: Readonly<Record<string, ConsentNotice>>
  /**
   * La description d'un connecteur traduite dans la langue des écrans, par nom de connecteur : montrée partout où sa clé se
   * saisit. `source` redonne la description du connecteur mot pour mot ; elle a changé, la déclaration est refusée. Sans
   * traduction, la description reste en anglais, pour l'assistant, et l'écran de saisie n'en montre rien.
   */
  translatedDescriptions?: Readonly<Record<string, TranslatedDescription>>
  /**
   * L'origine de retour commune des consentements (`https://app.example.com`), pour un hôte dont chaque organisation a
   * son adresse : le tiers renvoie tout consentement à un connecteur de l'instance à `<origine>/api/platform/connector-consent/return`, la seule
   * adresse de retour à déclarer par application OAuth, d'où le navigateur repart vers l'adresse de l'organisation
   * d'où le consentement est parti. Sans elle, l'adresse de retour est celle de chaque organisation. Un connecteur privé a
   * la sienne, `<origine>/api/platform/connector-consent/private-return/<clé>`, que l'organisation déclare dans son
   * application : la route de l'hôte doit y répondre aussi, sans session.
   */
  consentReturnOrigin?: string
  /**
   * L'application OAuth de connecteurs privés `oauth2_user`, par clé interne (`custom_<8 hex>`), lue par l'hôte (son
   * environnement, son coffre) : chacun y connecte son compte sans qu'un administrateur saisisse rien. `boundTo` : la
   * liaison de la version pour laquelle elle est donnée (`OrgConnectorApplication.boundTo`) ; une version servie sous une
   * autre ne la reçoit pas. Le connecteur reste celui de sa seule organisation.
   */
  privateOauthApplications?: Readonly<Record<string, PrivateApplication>>
  /**
   * Les fonctions réservées au serveur de l'hôte, par connecteur : `"all"`, ou les noms servis de certaines
   * (`<connecteur>.<f>`, `<connecteur>_act.<f>`). `callFunction` les court ; l'assistant ne les voit jamais.
   */
  serverOnly?: ServerOnlyOption
  /**
   * Le sélecteur de fichiers du tiers, par connecteur `oauth2_user` : ce que la page du choix des fichiers donne au
   * navigateur (public, jamais le secret du client), et les deux lectures du connecteur qui listent les fichiers ouverts et
   * en relisent un. Sans lui, `filePickerStep` et `connector-files` ne servent rien pour ce connecteur.
   */
  filePickers?: FilePickersOption
}

/**
 * Le problème de l'origine de retour commune : une origine `https` écrite telle que `URL` la rend
 * (`https://app.example.com`, sans chemin, query, fragment, identifiants ni barre finale) ; `http` sur le poste local
 * seul (`isLocalHost`), comme la colonne `connector_consents.origin` : ailleurs, le code OAuth repartirait en clair.
 * `null` : aucun, ou aucune origine.
 */
export function consentReturnOriginProblem(value: unknown): string | null {
  if (value === undefined) return null
  return isLinkOrigin(value)
    ? null
    : "consentReturnOrigin must be an origin, such as https://app.example.com: a scheme https (http on the local machine only), a host, an optional port, nothing else."
}

/** Ce que l'hôte fournit à un connecteur : son application OAuth, le lecteur de ses champs, le port de son branchement et le texte à accepter avant, le texte d'avant consentement. */
export type HostGiven = { application: OAuthApplication | null; hostCredentials: HostCredentialReader | null; hostedLinks: HostedLinkProvider | null; hostedTerms: HostedTerms | null; consentNotice: ConsentNotice | null }

/**
 * Les accès d'une définition que `registerConnectors` n'a pas encore contrôlée : ceux de `accesses`, ou le connecteur
 * lui-même ; un dû de l'hôte vaut pour le connecteur, quel que soit l'accès qui le lit.
 */
const accessesOf = (definition: ConnectorDefinition | undefined): readonly Partial<ConnectorAccessFields>[] =>
  definition === undefined ? [] : Array.isArray(definition.accesses) ? definition.accesses : [definition]

/**
 * Les lecteurs des champs de l'hôte, les ports du branchement hébergé et les textes à accepter avant lui, contrôlés : chacun d'un connecteur déclaré qui
 * déclare un champ `holder: host` (un lecteur, une fonction) ou une `accountIdentity` (un port, ses trois méthodes).
 */
export function checkedHostGifts(definitions: readonly ConnectorDefinition[], options: HostOptions): { readers: Map<string, HostCredentialReader>; ports: Map<string, HostedLinkProvider>; terms: Map<string, HostedTerms>; notices: Map<string, ConsentNotice> } {
  const readers = new Map<string, HostCredentialReader>()
  for (const [name, reader] of Object.entries(options.hostCredentials ?? {})) {
    const definition = definitions.find((candidate) => candidate.name === name)
    if (!accessesOf(definition).some((access) => access.credential?.some((field) => field.holder === "host"))) throw new CatalogRegistrationError(`Host credentials for ${name}: no connector of this name with a host field is declared.`)
    if (typeof reader !== "function") throw new CatalogRegistrationError(`Host credentials for ${name} must be a function that returns the host fields.`)
    readers.set(name, reader)
  }
  const ports = new Map<string, HostedLinkProvider>()
  for (const [name, port] of Object.entries(options.hostedLinks ?? {})) {
    const definition = definitions.find((candidate) => candidate.name === name)
    if (definition?.accountIdentity === undefined) throw new CatalogRegistrationError(`Hosted links for ${name}: no connector of this name with an accountIdentity is declared.`)
    const methods = ["createLink", "listAccounts", "probe"] as const
    if (typeof port !== "object" || port === null || methods.some((method) => typeof port[method] !== "function")) {
      throw new CatalogRegistrationError(`Hosted links for ${name} need createLink, listAccounts and probe.`)
    }
    ports.set(name, port)
  }
  const consents = (name: string) => accessesOf(definitions.find((candidate) => candidate.name === name)).some((access) => access.auth?.kind === "oauth2_user")
  return { readers, ports, terms: checkedHostedTerms(definitions, ports.keys(), options.hostedTerms), notices: checkedConsentNotices(consents, options.consentNotices) }
}

const filled = (value: unknown): value is string => typeof value === "string" && value.trim() !== ""

/**
 * Les applications OAuth des connecteurs privés, contrôlées : une clé interne, identifiant et secret non vides, et la
 * liaison d'un consentement. La clé n'est pas cherchée en base : la déclaration se fait sans elle.
 */
export function checkedPrivateApplications(given: HostOptions["privateOauthApplications"]): Map<string, PrivateApplication> {
  const applications = new Map<string, PrivateApplication>()
  for (const [key, application] of Object.entries(given ?? {})) {
    const head = `Private OAuth application for ${key}`
    if (!PRIVATE_KEY.test(key)) throw new CatalogRegistrationError(`${head}: the key of a private connector is custom_ and 8 hexadecimal characters.`)
    if (!isJsonObject(application) || !filled(application.clientId) || !filled(application.clientSecret)) throw new CatalogRegistrationError(`${head} needs a non-empty clientId and clientSecret.`)
    if (!filled(application.boundTo) || !isConsentBinding(application.boundTo)) throw new CatalogRegistrationError(`${head} needs boundTo, the addresses it is given for (oauth2_user token=… authorize=… api=…).`)
    applications.set(key, { clientId: application.clientId, clientSecret: application.clientSecret, boundTo: application.boundTo })
  }
  return applications
}

/**
 * Les applications OAuth contrôlées : chacune d'un connecteur déclaré dont un accès est `oauth2_user`, identifiant et
 * secret non vides, nom et tiers non vides s'ils sont donnés ; `revocationGroup` exigé quand un accès déclare `revoke`.
 */
export function checkedApplications(definitions: readonly ConnectorDefinition[], given: Readonly<Record<string, OAuthApplication>> | undefined): Map<string, OAuthApplication> {
  const applications = new Map<string, OAuthApplication>()
  for (const [name, application] of Object.entries(given ?? {})) {
    const definition = definitions.find((candidate) => candidate.name === name)
    if (!accessesOf(definition).some((access) => access.auth?.kind === "oauth2_user")) {
      throw new CatalogRegistrationError(`OAuth application for ${name}: no oauth2_user connector of this name is declared.`)
    }
    const complete = isJsonObject(application) && filled(application.clientId) && filled(application.clientSecret)
    if (!complete) throw new CatalogRegistrationError(`OAuth application for ${name} needs a non-empty clientId and clientSecret.`)
    const empty = (["name", "provider"] as const).find((key) => application[key] !== undefined && !filled(application[key]))
    if (empty) throw new CatalogRegistrationError(`OAuth application for ${name}: ${empty} must not be empty.`)
    const { clientId, clientSecret, name: shown, provider, revocationGroup } = application
    const revokes = accessesOf(definition).some((access) => access.auth?.kind === "oauth2_user" && "revoke" in access.auth && access.auth.revoke !== undefined)
    if ((revokes || revocationGroup !== undefined) && !filled(revocationGroup)) {
      throw new CatalogRegistrationError(`OAuth application for ${name} needs a non-empty revocationGroup: what the provider revokes in one go (for Google, the Cloud project), the same for every application of that group.`)
    }
    applications.set(name, { clientId, clientSecret, ...(shown !== undefined ? { name: shown } : {}), ...(provider !== undefined ? { provider } : {}), ...(revocationGroup !== undefined ? { revocationGroup } : {}) })
  }
  return applications
}
