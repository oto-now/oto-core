// Ce que l'hôte déclare de l'ouverture de ses connecteurs (`application-oauth-d-une-organisation.md` § Conception) : ceux
// qui n'existent pour une organisation qu'ouverts par l'équipe plateforme (`onOpening`), et les familles de connecteurs
// d'un même tiers qu'une organisation peut connecter par sa propre application OAuth (`orgApplications`). Contrôlé avec le
// reste de la déclaration (`registerConnectors`), avant que rien ne soit remplacé. Sans ce module, une famille dont deux
// connecteurs envoient le secret à des adresses différentes, ou dont le groupe de révocation se calcule autrement que celui
// de l'hôte, ne se verrait qu'une fois une autorisation coupée.
import type { DeclaredConnector, OpeningDeclaration, OrgApplicationFamily } from "../catalog/connector-source"
import { CatalogRegistrationError } from "../catalog/erp"
import { isJsonObject } from "../json"
import type { AddressSpec } from "./settings"

/** Une famille telle que l'hôte la donne ; sa clé dans `orgApplications` nomme le tiers en base (`google`). */
export type OrgApplicationOption = {
  /** Le nom du tiers, tel que la personne le lit (« Google »). */
  label: string
  /** Les connecteurs partagés de ce tiers, tous `oauth2_user`, qui se connectent par la même application. */
  connectors: readonly string[]
  /** Le champ du jeton d'identité où le tiers dit le domaine de l'organisation du compte (`hd` chez Google). */
  domainClaim: string
  /**
   * Ce que le tiers révoque d'un coup, calculé depuis l'identifiant du client (chez Google, le numéro du projet) ; `null` :
   * l'identifiant n'a pas la forme de ce tiers, il est refusé à la saisie. Le même calcul que `revocationGroup` des
   * applications de l'hôte, ce que la déclaration vérifie.
   */
  revocationGroup: (clientId: string) => string | null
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

const addressOf = (spec: AddressSpec): string | null => ("template" in spec ? spec.template : null)

/** Les adresses où part le secret de l'application et où la personne consent, pour un connecteur ; ou ce qui manque. */
function bindingOf(connector: DeclaredConnector): { boundTo: string } | string {
  const flows = connector.accesses.flatMap(({ auth }) => (auth.kind === "user_consent" ? [auth] : []))
  const [flow] = flows
  if (flows.length !== 1 || !flow) return "needs exactly one oauth2_user access"
  if (flow.revoke === null) return "does not declare revoke: an authorization given to an organisation's application could never be withdrawn"
  const [token, authorize, revoke] = [flow.token, flow.authorize, flow.revoke.address].map(addressOf)
  if (!token || !authorize || !revoke) return "needs fixed token, authorize and revoke addresses"
  return { boundTo: `token=${token} authorize=${authorize} revoke=${revoke}` }
}

function familyOf(provider: string, given: OrgApplicationOption, connectors: readonly DeclaredConnector[]): OrgApplicationFamily {
  const head = `Organisation applications of ${provider}`
  const fail = (said: string): never => {
    throw new CatalogRegistrationError(`${head}: ${said}`)
  }
  if (!PROVIDER.test(provider)) fail("the key is the provider's name, in lowercase ASCII letters, digits and _.")
  if (!isJsonObject(given) || typeof given.label !== "string" || !given.label.trim() || given.label.length > LABEL_MAX) return fail(`a label of 1 to ${LABEL_MAX} characters is needed.`)
  if (typeof given.domainClaim !== "string" || !CLAIM.test(given.domainClaim)) return fail("domainClaim must name a claim of the identity token.")
  if (typeof given.revocationGroup !== "function") return fail("revocationGroup must be a function of the client id.")
  if (!Array.isArray(given.connectors) || given.connectors.length === 0) return fail("at least one connector is needed.")
  const { label, domainClaim, revocationGroup } = given
  const hostGroups = new Set<string>()
  const bindings = given.connectors.map((name: string) => {
    const connector = connectors.find((candidate) => candidate.definition.name === name)
    if (!connector) return fail(`no connector ${name} is declared.`)
    const binding = bindingOf(connector)
    if (typeof binding === "string") return fail(`connector ${name} ${binding}.`)
    for (const { application } of connector.accesses) {
      if (!application) continue
      const group = revocationGroup(application.clientId)
      if (group === null || group !== application.revocationGroup) return fail(`revocationGroup does not give, for this application's own client of ${name}, the revocationGroup it declares.`)
      hostGroups.add(group)
    }
    return binding.boundTo
  })
  if (new Set(bindings).size > 1) return fail("its connectors do not share the same token, authorize and revoke addresses.")
  return { provider, label, connectors: [...given.connectors], domainClaim, boundTo: bindings[0] ?? "", hostGroups, revocationGroup }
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
  return { onOpening: new Set(options.onOpening ?? []), families }
}
