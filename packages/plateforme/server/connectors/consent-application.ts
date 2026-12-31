// L'application OAuth par laquelle part un consentement (`consent.ts`) : celle de l'hôte, celle d'un connecteur privé, ou
// celle que l'organisation a créée chez le tiers d'un connecteur partagé (`org-application.ts`). Relue au départ et au
// retour : si ce n'est plus la même, le code n'est pas envoyé. Sans ce module, un code obtenu par une application
// s'échangerait avec le secret d'une autre, à une adresse que personne n'a relue.
import { applicationFamily, type DeclaredAccess } from "../catalog/connector-source"
import { inTransaction, PlatformError } from "../errors"
import { openConnectorApplication } from "../private-connectors/application"
import type { Tx } from "../sql"
import { applicationMissing } from "./accesses"
import type { ConsentApplication } from "./auth"
import type { ConnectWhere } from "./connect-link"
import { applicationUnavailable } from "./consent-accounts"
import { chosenApplication, lockApplication } from "./org-application"

/**
 * Ce que le départ d'un consentement a retenu : la liaison servie et le client envoyé pour un connecteur privé,
 * l'application, son client et l'adresse saisie avec elle pour celle d'une organisation ; tout nul pour celle de l'hôte.
 */
export type StartedWith = { origin: string | null; clientId: string | null; applicationId: string | null; address: string | null }

/**
 * Un consentement par l'application de l'organisation : son identifiant, les domaines attendus de qui consent
 * (`identity-token.ts` ; `claim` nul : son organisation chez le tiers, `provider-organization.ts`), et `still`, qui dit, dans la
 * transaction qui range le compte, si c'est encore elle, à la même adresse ; elle ne se remplace ni ne se retire plus ensuite
 * avant la fin de cette transaction.
 */
export type OrganisationConsent = { id: string; expected: { claim: string | null; allowed: readonly string[] }; still: (sql: Tx) => Promise<boolean> }

export type ApplicationOfConsent = { application: ConsentApplication; organisation: OrganisationConsent | null }

/** Le refus d'un retour dont le connecteur, ou son application, n'est plus celui du départ : le code n'est pas envoyé. */
export const changedSince = (what: string, reason: "definition_changed" | "application_changed") =>
  new PlatformError("conflict", `${what} changed since this connection started: nothing was sent. Connect the account again.`, { reason })

/**
 * L'application OAuth d'un connecteur privé pour ce consentement, relue en base et posée pour la liaison servie ; au
 * retour (`started`), encore celle du départ. Refus : jamais posée, ou à ressaisir (`not_enabled`, `application_missing`,
 * `application_stale`) ; remplacée entre-temps par un autre client (`conflict`, `application_changed`).
 */
async function privateApplication(where: ConnectWhere, served: { key: string; origin: string; label: string }, started: StartedWith | null): Promise<ConsentApplication> {
  const application = await openConnectorApplication(where.db, where.identity, served)
  if (typeof application === "string") throw await applicationUnavailable(where, served.key, served.label)
  if (started && started.clientId !== application.clientId) throw changedSince(`The OAuth application of ${served.label}`, "application_changed")
  return application
}

/**
 * L'application d'un connecteur partagé : celle que dit l'ouverture de l'organisation, sinon celle de l'hôte. Au retour,
 * une application passée de l'hôte à l'organisation ou l'inverse, remplacée, d'un autre client ou d'une autre adresse : `application_changed`.
 * Celle de l'organisation, absente ou à ressaisir : `not_enabled`, les administrateurs nommés, jamais celle de l'hôte.
 */
async function sharedApplication(where: ConnectWhere, connector: string, declared: DeclaredAccess, started: StartedWith | null): Promise<ApplicationOfConsent> {
  const { label } = declared.definition
  const family = applicationFamily(connector)
  if (!family) {
    if (!declared.application) throw applicationMissing(label)
    return { application: declared.application, organisation: null }
  }
  const orgId = where.identity.org.id
  const read = (sql: Tx) => chosenApplication(sql, orgId, connector, declared.application)
  const chosen = await inTransaction(where.db, "consent: org_oauth_applications", read, "server")
  if (typeof chosen === "string") throw await applicationUnavailable(where, connector, label)
  if (!chosen) throw applicationMissing(label)
  const { application, id, domains } = chosen
  const same = (one: { clientId: string | null; address?: string | null }) => one.clientId === application.clientId && (one.address ?? null) === (application.address ?? null)
  if (started && (started.applicationId !== id || (id !== null && !same(started)))) {
    throw changedSince(`The OAuth application of ${label}`, "application_changed")
  }
  if (id === null || !domains) return { application, organisation: null }
  const still = async (sql: Tx) => {
    await lockApplication(sql, orgId, family.provider, "shared")
    const now = await read(sql)
    return typeof now === "object" && now?.id === id && same(now.application)
  }
  return { application, organisation: { id, expected: domains, still } }
}

/** L'application de ce consentement ; `origin` : la liaison servie d'un connecteur privé, `null` pour un connecteur partagé. */
export async function applicationOfConsent(where: ConnectWhere, { connector, origin }: { connector: string; origin: string | null }, declared: DeclaredAccess, started: StartedWith | null): Promise<ApplicationOfConsent> {
  if (origin === null) return sharedApplication(where, connector, declared, started)
  return { application: await privateApplication(where, { key: connector, origin, label: declared.definition.label }, started), organisation: null }
}
