// `POST` et `DELETE admin/connectors/<nom>/activation` du tableau de bord (E08-S03, AC5, AC10) :
// activer, désactiver un connecteur. Adaptateur mince : la validation du nom, le droit (`isOrgAdmin`)
// et l'écriture sont dans `activateConnector` et `deactivateConnector` d'E04-S01 ; la réponse est la
// ligne du connecteur telle que la rend `listConnectorsForOrg`. `POST admin/connectors/<nom>/probe` (écran
// Connecteurs, lot 1) : essayer une clé avant d'ajouter un compte, par `probeConnector`, ouvert à tout membre.
// `GET` et `POST admin/connector-seats/<nom>`, `DELETE admin/connector-seats/<nom>/<personne>` : les sièges désignés d'un
// connecteur à clé de l'hôte, par `listConnectorSeats`, `assignConnectorSeat` et `removeConnectorSeat`, qui décident du
// droit (administrateur) et de la limite (`host_seats_max`). `POST` et `DELETE admin/connector-applications/<clé>` :
// l'application OAuth d'un connecteur privé, par `setConnectorApplication` et `removeConnectorApplication`. `POST` et
// `DELETE admin/oauth-applications/<tiers>` : l'application OAuth de l'organisation chez un tiers, par
// `setOrgOauthApplication` et `removeOrgOauthApplication` ; `DELETE …/<tiers>/organization` : l'organisation du tiers
// qu'elle retient, par `forgetProviderOrganization`. Aucun secret n'est rendu ni journalisé.
import { connectorRefSchema } from "../../schemas"
import { orgOauthApplicationRefSchema } from "../../schemas/connector-opening"
import type { PlatformDb } from "../../server/db"
import { activateConnectorGesture, deactivateConnector } from "../../server/connectors/activations"
import { activationPage } from "../../server/connectors/connect-link"
import { forgetProviderOrganization, orgOauthApplications, removeOrgOauthApplication, setOrgOauthApplication } from "../../server/connectors/org-application-admin"
import { probeConnector } from "../../server/connectors/probe"
import { assignConnectorSeat, listConnectorSeats, removeConnectorSeat } from "../../server/connectors/seats"
import { PlatformError } from "../../server/errors"
import type { Identity } from "../../server/identity"
import { isJsonObject } from "../../server/json"
import { removeConnectorApplication, setConnectorApplication } from "../../server/private-connectors/application"
import { orgConnectorApplications } from "../../server/private-connectors/application-view"
import type { Route } from "../handler"

const ACTIVATION = { 0: "connectors", 2: "activation" } as const

/** La cible du journal : le connecteur nommé par l'adresse, s'il en a la forme. */
function connectorOrNull({ params }: { params: string[] }): string | null {
  const parsed = connectorRefSchema.safeParse({ connector: params[1] })
  return parsed.success ? parsed.data.connector : null
}

/**
 * `{ providerDigest? }` : l'empreinte du texte montré, exigée pour un connecteur dont l'hôte nomme le prestataire (`409
 * needs_confirmation`, raison `provider_notice`, le texte et son empreinte), que seule une session web ouvre.
 */
export const activationRoute: Route = {
  params: 3,
  fixed: ACTIVATION,
  target: connectorOrNull,
  async handle({ db, identity, params, body, origin, holder }) {
    const providerDigest = isJsonObject(body) ? body.providerDigest : undefined
    const { connector, gesture } = await activateConnectorGesture(db, identity, { connector: params[1], providerDigest }, { holder, page: () => activationPage({ db, identity, origin }, params[1]) })
    // Le journal distingue l'adoption d'un connecteur jamais touché du déblocage d'un connecteur bloqué.
    return { status: 200, data: { connector, gesture }, journal: { target: connector.connector, args: { gesture } } }
  },
}

export const deactivationRoute: Route = {
  params: 3,
  fixed: ACTIVATION,
  target: connectorOrNull,
  async handle({ db, identity, params }) {
    const connector = await deactivateConnector(db, identity, { connector: params[1] })
    return { status: 200, data: { connector }, journal: { target: connector.connector } }
  },
}

/**
 * Essaie une clé avant l'ajout d'un compte : `{ fields, settings? }`, les champs du formulaire. N'écrit rien, hors de
 * la ligne du journal de la route, qui ne garde que le connecteur (`journalArgs`) : ni champ ni réglage, jamais la clé.
 */
export const connectorProbeRoute: Route = {
  params: 3,
  fixed: { 0: "connectors", 2: "probe" },
  target: connectorOrNull,
  journalArgs: ({ params }) => ({ connector: params[1] }),
  async handle({ db, identity, params, body }) {
    const probe = await probeConnector(db, identity, { connector: params[1], input: body })
    return { status: 200, data: { probe }, journal: { target: params[1] } }
  },
}

const SEATS = { 0: "connector-seats" } as const

/** Les sièges du connecteur : `{ max, used, linked, seats }`, `max` nul quand l'hôte n'en vend pas à l'organisation. */
export const connectorSeatsRoute: Route = {
  params: 2,
  fixed: SEATS,
  async handle({ db, identity, params }) {
    const seats = await listConnectorSeats(db, identity, { connector: params[1] })
    return { status: 200, data: { seats } }
  },
}

/** Désigne une personne, `{ userId }` : les sièges du connecteur après la désignation. Déjà désignée, rien ne change. */
export const connectorSeatAssignmentRoute: Route = {
  params: 2,
  fixed: SEATS,
  target: connectorOrNull,
  async handle({ db, identity, params, body }) {
    const userId = isJsonObject(body) ? body.userId : undefined
    const seats = await assignConnectorSeat(db, identity, { connector: params[1], userId })
    return { status: 200, data: { seats }, journal: { target: `${params[1]}/${String(userId)}` } }
  },
}

/** Retire la désignation de la personne : ses comptes du connecteur désactivés, les identifiants à supprimer chez le tiers rendus. */
export const connectorSeatRemovalRoute: Route = {
  params: 3,
  fixed: SEATS,
  target: connectorOrNull,
  async handle({ db, identity, params }) {
    const removal = await removeConnectorSeat(db, identity, { connector: params[1], userId: params[2] })
    return { status: 200, data: { removal }, journal: { target: `${params[1]}/${removal.userId}` } }
  },
}

const APPLICATIONS = { 0: "connector-applications" } as const

/** L'application telle que l'écran la relit, jamais son secret ; `null` : le connecteur ne se connecte pas par consentement. */
async function applicationOf(db: PlatformDb, identity: Identity, connector: string, origin: string) {
  return (await orgConnectorApplications(db, identity, { origin })).find((item) => item.connector === connector) ?? null
}

/** L'application après sa saisie, que l'écran doit relire. */
async function applicationAfter(db: PlatformDb, identity: Identity, connector: string, origin: string) {
  const application = await applicationOf(db, identity, connector, origin)
  if (application) return application
  console.error(`[platform] connector-applications: private connector ${connector} written but not read back`)
  throw new PlatformError("conflict", `${connector} changed meanwhile. Reload the page.`)
}

/**
 * Pose ou remplace l'application OAuth d'un connecteur privé, `{ client_id, client_secret, bound_to }`, pour un
 * administrateur : `200 { application }`. Le journal ne garde que le connecteur : ni le client, ni le secret, ni la liaison.
 */
export const connectorApplicationRoute: Route = {
  params: 2,
  fixed: APPLICATIONS,
  target: connectorOrNull,
  journalArgs: ({ params }) => ({ connector: params[1] }),
  async handle({ db, identity, params, body, origin }) {
    await setConnectorApplication(db, identity, isJsonObject(body) ? { ...body, connector: params[1] } : body)
    return { status: 200, data: { application: await applicationAfter(db, identity, params[1], origin) }, journal: { target: params[1] } }
  },
}

/**
 * Retire l'application OAuth d'un connecteur privé, pour un administrateur : `200 { application }`, à l'état `missing` ;
 * `null` pour un connecteur repassé à la clé, qui n'en montre plus.
 */
export const connectorApplicationRemovalRoute: Route = {
  params: 2,
  fixed: APPLICATIONS,
  target: connectorOrNull,
  journalArgs: ({ params }) => ({ connector: params[1] }),
  async handle({ db, identity, params, origin }) {
    await removeConnectorApplication(db, identity, { connector: params[1] })
    return { status: 200, data: { application: await applicationOf(db, identity, params[1], origin) }, journal: { target: params[1] } }
  },
}

const ORG_APPLICATIONS = { 0: "oauth-applications" } as const

/** La cible du journal : le tiers nommé par l'adresse, s'il en a la forme. */
function providerOrNull({ params }: { params: string[] }): string | null {
  const parsed = orgOauthApplicationRefSchema.safeParse({ provider: params[1] })
  return parsed.success ? parsed.data.provider : null
}

/** L'application de l'organisation chez ce tiers, telle que l'écran la relit ; `null` : plus rien à en montrer. */
async function orgApplicationOf(db: PlatformDb, identity: Identity, provider: string, origin: string) {
  return (await orgOauthApplications(db, identity, { origin })).find((item) => item.provider === provider) ?? null
}

/**
 * Pose l'application OAuth de l'organisation chez un tiers, ou en remplace le secret, `{ client_id, client_secret,
 * bound_to, address? }`, pour un administrateur : `200 { application }`. Le journal ne garde que le tiers : ni le client, ni
 * le secret, ni l'adresse, ni la liaison.
 */
export const orgApplicationRoute: Route = {
  params: 2,
  fixed: ORG_APPLICATIONS,
  target: providerOrNull,
  journalArgs: (request) => ({ provider: providerOrNull(request) }),
  async handle({ db, identity, params, body, origin }) {
    await setOrgOauthApplication(db, identity, isJsonObject(body) ? { ...body, provider: params[1] } : body)
    return { status: 200, data: { application: await orgApplicationOf(db, identity, params[1], origin) }, journal: { target: params[1] } }
  },
}

/** Oublie l'organisation du tiers que tient l'application, pour un administrateur : `200 { application }`. */
export const providerOrganizationRemovalRoute: Route = {
  params: 3,
  fixed: { 0: "oauth-applications", 2: "organization" },
  target: providerOrNull,
  journalArgs: (request) => ({ provider: providerOrNull(request) }),
  async handle({ db, identity, params, origin }) {
    await forgetProviderOrganization(db, identity, { provider: params[1] })
    return { status: 200, data: { application: await orgApplicationOf(db, identity, params[1], origin) }, journal: { target: params[1] } }
  },
}

/** Retire l'application OAuth de l'organisation chez un tiers, pour un administrateur : `200 { application }`. */
export const orgApplicationRemovalRoute: Route = {
  params: 2,
  fixed: ORG_APPLICATIONS,
  target: providerOrNull,
  journalArgs: (request) => ({ provider: providerOrNull(request) }),
  async handle({ db, identity, params, origin }) {
    await removeOrgOauthApplication(db, identity, { provider: params[1] })
    return { status: 200, data: { application: await orgApplicationOf(db, identity, params[1], origin) }, journal: { target: params[1] } }
  },
}
