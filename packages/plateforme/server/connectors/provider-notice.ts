// Le prestataire montré à qui adopte ou débloque un connecteur payé par la clé de l'hôte (`connecteurs-et-comptes.md`
// § Prestataire montré à l'adoption) : l'hôte en écrit le texte par connecteur (`registerConnectors`, `providers`) ; le
// paquet n'en connaît aucun. Contrôlé ici, au montage ; `activateConnector` n'ouvre que sur l'empreinte de ce texte, par
// toute porte, et garde la trace de ce qui a été montré, à qui et quand.
import type { ConnectorProvider, ShownProvider } from "../../schemas/connector-provider"
import { CatalogRegistrationError } from "../catalog/registration-error"
import { PlatformError } from "../errors"
import type { Identity } from "../identity"
import { isJsonObject } from "../json"
import type { Tx } from "../sql"
import { fingerprint } from "./agreement-text"
import type { ConnectorDefinition } from "./definition"
import { accessesOf } from "./definition-accesses"

/** Les textes de l'hôte, dans l'ordre où ils se lisent, et leur longueur admise. */
const TEXTS = { title: 160, description: 600, authorization: 600 } as const

const isText = (value: unknown, max: number): value is string => typeof value === "string" && value.trim() !== "" && value.length <= max
const inBoth = (value: unknown, max: number): value is { fr: string; en: string } => isJsonObject(value) && isText(value.fr, max) && isText(value.en, max)

/** Les prestataires de l'hôte, contrôlés, chacun avec son empreinte : ceux de connecteurs déclarés à champ `holder: host`, les seuls qui s'adoptent. */
export function checkedProviders(definitions: readonly ConnectorDefinition[], given: Readonly<Record<string, ConnectorProvider>> | undefined): Map<string, ShownProvider> {
  const accepted = new Map<string, ShownProvider>()
  for (const [connector, provider] of Object.entries(given ?? {})) {
    const head = `Provider for ${connector}`
    const definition = definitions.find((candidate) => candidate.name === connector)
    if (!accessesOf(definition).some((access) => access.credential?.some((field) => field.holder === "host"))) throw new CatalogRegistrationError(`${head}: no connector of this name with a host field is declared.`)
    if (!isJsonObject(provider)) throw new CatalogRegistrationError(`${head} must be an object.`)
    const unknown = Object.keys(provider).find((key) => !Object.hasOwn(TEXTS, key))
    if (unknown !== undefined) throw new CatalogRegistrationError(`${head}: unknown key ${unknown}.`)
    const text = (key: keyof typeof TEXTS) => {
      const value: unknown = provider[key]
      if (!inBoth(value, TEXTS[key])) throw new CatalogRegistrationError(`${head} needs ${key} in fr and en, 1 to ${TEXTS[key]} characters each.`)
      return { fr: value.fr, en: value.en }
    }
    const texts: ConnectorProvider = { title: text("title"), description: text("description"), authorization: text("authorization") }
    accepted.set(connector, { ...texts, digest: fingerprint(texts) })
  }
  return accepted
}

/**
 * L'appelant peut-il ouvrir un connecteur à prestataire dans l'organisation : `platform.may_open_provider`, que la règle
 * d'insertion de la trace exige aussi. Membre au rôle administrateur ; quelqu'un de l'équipe plateforme, présente ou
 * passée, seulement dans une organisation de l'équipe.
 */
export async function mayOpenProvider(sql: Tx, identity: Identity): Promise<boolean> {
  const [row] = await sql<{ allowed: boolean }[]>`select platform.may_open_provider(${identity.org.id}) as allowed`
  return row?.allowed === true
}

/** Qui ouvre (`mayOpenProvider`), avec une adresse email, gardée avec son autorisation ; `forbidden` sinon, et rien n'est ouvert. */
export async function requireProviderAdministrator(sql: Tx, identity: Identity): Promise<void> {
  if (!(await mayOpenProvider(sql, identity))) {
    throw new PlatformError("forbidden", `Only an administrator of ${identity.org.name}, outside the platform team, opens this connector. Nothing was opened. Ask one of them to open it.`, { reason: "organisation_administrator_required" })
  }
  if (!identity.user.email.trim()) {
    throw new PlatformError("forbidden", "Your account has no verified email address, which is kept with this authorization. Nothing was opened.", { reason: "authorization_email_required" })
  }
}

/** Le refus d'ouvrir sans l'empreinte du texte en vigueur : `needs_confirmation`, raison `provider_notice`, le texte à montrer et son empreinte. Rien n'est ouvert. */
export function providerRefusal(provider: ShownProvider): PlatformError {
  const { title, description, authorization } = provider
  return new PlatformError("needs_confirmation", `${title.en}: ${description.en} ${authorization.en}`, { reason: "provider_notice", provider })
}

/** La trace d'une ouverture, dans la transaction qui ouvre : l'organisation, l'administrateur, la date et le texte montré. Jamais modifiée. */
export async function keepProviderAuthorization(sql: Tx, identity: Identity, { connector, gesture }: { connector: string; gesture: "adopted" | "unblocked" }, { digest, ...content }: ShownProvider): Promise<void> {
  await sql`
    insert into platform.provider_authorizations (org_id, connector, user_id, user_email, gesture, digest, content)
    values (${identity.org.id}, ${connector}, ${identity.user.id}, ${identity.user.email}, ${gesture}, ${digest}, ${sql.json(content)})`
}
