// Ce que l'hôte déclare de l'ouverture de ses connecteurs (`application-oauth-d-une-organisation.md` § Conception) : ceux
// qui n'existent pour une organisation qu'ouverts par l'équipe plateforme (`onOpening`), et les familles de connecteurs
// d'un même tiers qu'une organisation peut connecter par sa propre application OAuth (`orgApplications`). Contrôlé avec le
// reste de la déclaration (`registerConnectors`), avant que rien ne soit remplacé. Sans ce module, une famille dont deux
// connecteurs envoient le secret à des adresses différentes, ou dont le groupe de révocation se calcule autrement que celui
// de l'hôte, ne se verrait qu'une fois une autorisation coupée.
import { createHash } from "node:crypto"
import type { DeclaredConnector, OpeningDeclaration, OrgApplicationFamily } from "../catalog/connector-source"
import { CatalogRegistrationError } from "../catalog/erp"
import { isJsonObject } from "../json"
import type { ConsentLogin } from "./consent-address"
import { baseAddress, type AddressSpec } from "./settings"

/** Une famille telle que l'hôte la donne ; sa clé dans `orgApplications` nomme le tiers en base (`google`). */
export type OrgApplicationOption = {
  /** Le nom du tiers, tel que la personne le lit (« Google »). */
  label: string
  /** Les connecteurs partagés de ce tiers, tous `oauth2_user`, qui se connectent par la même application. */
  connectors: readonly string[]
  /**
   * Le champ du jeton d'identité où le tiers dit le domaine de l'organisation du compte (`hd` chez Google). Exigé, sauf chez un
   * tiers dont l'adresse de connexion vient de l'application : il y est refusé, l'organisation du tiers est retenue à sa place.
   */
  domainClaim?: string
  /**
   * Ce que le tiers révoque d'un coup, calculé depuis l'identifiant du client (chez Google, le numéro du projet) ; `null` :
   * l'identifiant n'a pas la forme de ce tiers, il est refusé à la saisie. Le même calcul que `revocationGroup` des
   * applications de l'hôte, ce que la déclaration vérifie. Refusé, comme `domainClaim`, quand l'adresse de connexion vient
   * de l'application : le paquet le calcule du client et de cette adresse.
   */
  revocationGroup?: (clientId: string) => string | null
}

/** Ce que l'hôte passe à `registerConnectors` pour l'ouverture. */
export type OpeningOptions = {
  /**
   * Les connecteurs « sur ouverture » : sans ouverture écrite par l'équipe plateforme pour une organisation, ils n'y
   * existent pas, par aucune porte.
   */
  onOpening?: readonly string[]
  /** Les familles de connecteurs qu'une organisation peut connecter par sa propre application OAuth, par tiers. */
  orgApplications?: Readonly<Record<string, OrgApplicationOption>>
}

const PROVIDER = /^[a-z][a-z0-9_]{0,39}$/
const LABEL_MAX = 80
const CLAIM = /^[A-Za-z][A-Za-z0-9_.:/-]{0,199}$/

/** L'adresse d'une liaison : fixe ou à gabarit, sinon celle de chaque région (`{region: eu=https://… com=https://…}`). */
const addressOf = (spec: AddressSpec): string =>
  "template" in spec ? spec.template : `{${spec.bySetting.setting}: ${Object.entries(spec.bySetting.values).map(([region, address]) => `${region}=${address}`).join(" ")}}`

/** L'adresse d'une région. */
const addressAt = (spec: AddressSpec, region: string): string => ("template" in spec ? spec.template : spec.bySetting.values[region])

type Binding = { boundTo: string; byRegion: Readonly<Record<string, string>> | null; login: ConsentLogin | null }

/** Les adresses où part le secret de l'application et où la personne consent, pour un connecteur ; ou ce qui manque. */
function bindingOf(connector: DeclaredConnector): Binding | string {
  const flows = connector.accesses.flatMap(({ auth }) => (auth.kind === "user_consent" ? [auth] : []))
  const [flow] = flows
  if (flows.length !== 1 || !flow) return "needs exactly one oauth2_user access"
  if (flow.revoke === null) return "does not declare revoke: an authorization given to an organisation's application could never be withdrawn"
  const { login, identity, token, authorize } = flow
  const { address: revoke } = flow.revoke
  const said = (at: (spec: AddressSpec) => string) => `token=${at(token)} authorize=${at(authorize)} revoke=${at(revoke)}`
  if (!login) return { boundTo: said(addressOf), byRegion: null, login: null }
  if (connector.accesses.length > 1) return "takes its login address from the application: it cannot have other accesses"
  // Le jeton y part aussi : l'écran le montre, et la saisie vaut pour elle.
  const { setting } = login
  const organization = typeof identity.organization === "object" ? identity.organization.address : null
  const api = setting.type === "choice" ? baseAddress(connector.definition) : null
  const whole = (at: (spec: AddressSpec) => string) =>
    [said(at), ...Object.entries({ identity: "address" in identity ? identity.address : null, organization, api }).flatMap(([role, spec]) => (spec ? [`${role}=${at(spec)}`] : []))].join(" ")
  const byRegion = setting.type === "choice" ? Object.fromEntries(setting.choices.map((region) => [region, whole((spec) => addressAt(spec, region))])) : null
  return { boundTo: whole(addressOf), byRegion, login }
}

type Rules = Pick<OrgApplicationFamily, "domainClaim" | "revocationGroup">

/** Chez un tiers à adresses fixes : le domaine se lit dans le jeton d'identité, et l'hôte dit ce que le tiers révoque d'un coup. */
function fixedRules({ domainClaim, revocationGroup }: OrgApplicationOption, fail: (said: string) => never): Rules {
  if (typeof domainClaim !== "string" || !CLAIM.test(domainClaim)) return fail("domainClaim must name a claim of the identity token.")
  if (typeof revocationGroup !== "function") return fail("revocationGroup must be a function of the client id.")
  return { domainClaim, revocationGroup: (clientId) => revocationGroup(clientId) }
}

/** Chez un tiers dont l'adresse de connexion vient de l'application : une révocation emporte ce que ce client a obtenu à cette adresse. */
function addressedRules({ domainClaim, revocationGroup }: OrgApplicationOption, fail: (said: string) => never): Rules {
  if (domainClaim !== undefined || revocationGroup !== undefined) return fail("domainClaim and revocationGroup are not taken: the login address comes from the organisation's application.")
  return { domainClaim: null, revocationGroup: (clientId, address) => (address === null ? null : createHash("sha256").update(JSON.stringify([clientId, address]), "utf8").digest("base64url")) }
}

/** Le problème d'un connecteur dont l'adresse de connexion vient de l'application : sur ouverture, et d'une famille, seulement. */
function addressedProblem({ definition: { name }, accesses }: DeclaredConnector, onOpening: ReadonlySet<string>, families: ReadonlyMap<string, OrgApplicationFamily>): string | null {
  if (!accesses.some(({ auth }) => auth.kind === "user_consent" && auth.login !== undefined)) return null
  if (onOpening.has(name) && families.has(name)) return null
  return `Connector ${name} takes its login address from the organisation's own OAuth application: declare it in onOpening and in a family of orgApplications.`
}

function familyOf(provider: string, given: OrgApplicationOption, connectors: readonly DeclaredConnector[]): OrgApplicationFamily {
  const head = `Organisation applications of ${provider}`
  const fail = (said: string): never => {
    throw new CatalogRegistrationError(`${head}: ${said}`)
  }
  if (!PROVIDER.test(provider)) fail("the key is the provider's name, in lowercase ASCII letters, digits and _.")
  if (!isJsonObject(given) || typeof given.label !== "string" || !given.label.trim() || given.label.length > LABEL_MAX) return fail(`a label of 1 to ${LABEL_MAX} characters is needed.`)
  if (!Array.isArray(given.connectors) || given.connectors.length === 0) return fail("at least one connector is needed.")
  const { label } = given
  const [first] = given.connectors
  const flow = connectors.find((candidate) => candidate.definition.name === first)?.accesses[0]?.auth
  const addressed = flow?.kind === "user_consent" && flow.login !== undefined
  const { domainClaim, revocationGroup } = addressed ? addressedRules(given, fail) : fixedRules(given, fail)
  const hostGroups = new Set<string>()
  const bindings = given.connectors.map((name: string) => {
    const connector = connectors.find((candidate) => candidate.definition.name === name)
    if (!connector) return fail(`no connector ${name} is declared.`)
    const binding = bindingOf(connector)
    if (typeof binding === "string") return fail(`connector ${name} ${binding}.`)
    for (const { application } of connector.accesses) {
      if (!application) continue
      if (binding.login) return fail(`connector ${name} takes its login address from the organisation's application: this application has no OAuth application of its own for it.`)
      const group = revocationGroup(application.clientId, null)
      if (group === null || group !== application.revocationGroup) return fail(`revocationGroup does not give, for this application's own client of ${name}, the revocationGroup it declares.`)
      hostGroups.add(group)
    }
    return binding
  })
  if (new Set(bindings.map(({ boundTo, login }) => JSON.stringify([boundTo, login?.setting ?? null]))).size > 1) return fail("its connectors do not share the same token, authorize and revoke addresses.")
  const [{ boundTo, byRegion, login }] = bindings
  return { provider, label, connectors: [...given.connectors], domainClaim, boundTo, byRegion, login: login?.setting ?? null, hostGroups, revocationGroup }
}

/** L'ouverture déclarée, contrôlée contre les connecteurs déclarés ; lève au premier problème. */
export function checkedOpenings(connectors: readonly DeclaredConnector[], options: OpeningOptions): OpeningDeclaration {
  const unknown = (options.onOpening ?? []).find((name) => !connectors.some((connector) => connector.definition.name === name))
  if (unknown !== undefined) throw new CatalogRegistrationError(`Connector ${unknown} is on opening, but no connector of this name is declared.`)
  const families = new Map<string, OrgApplicationFamily>()
  for (const [provider, given] of Object.entries(options.orgApplications ?? {})) {
    const family = familyOf(provider, given, connectors)
    for (const name of family.connectors) {
      if (families.has(name)) throw new CatalogRegistrationError(`Organisation applications of ${provider}: connector ${name} is already named by a family.`)
      families.set(name, family)
    }
  }
  const onOpening = new Set(options.onOpening ?? [])
  for (const connector of connectors) {
    const problem = addressedProblem(connector, onOpening, families)
    if (problem) throw new CatalogRegistrationError(problem)
  }
  return { onOpening, families }
}
