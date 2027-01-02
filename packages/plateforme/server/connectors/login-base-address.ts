// L'adresse de base d'un connecteur, à sa déclaration, quand son adresse de connexion vient de l'application OAuth de
// l'organisation (`application-oauth-d-une-organisation.md` § L'adresse de connexion). À part de `consent-address.ts`, que lit
// chaque authentification : celui-ci lève le refus de la déclaration. Sans ce module, un appel partirait à l'adresse que le
// tiers rend avec un jeton, et non à celle de l'application.
import { CatalogRegistrationError } from "../catalog/erp"
import type { PreparedAuth } from "./auth"
import { headOf } from "./consent-address"
import { baseAddress, type AddressSpec } from "./settings"

/**
 * L'adresse de base du connecteur, ou le refus de la déclaration. Quand l'adresse de connexion vient de l'application, le
 * champ de la réponse de jeton en tête est remplacé par elle, dont il porte l'hôte. Un connecteur privé, dont les adresses
 * sont fixes, n'en prend pas.
 */
export function baseAddressOf(definition: { name: string } & Parameters<typeof baseAddress>[0], prepared: readonly { auth: PreparedAuth }[], isPrivate: boolean): AddressSpec {
  const spec = baseAddress(definition)
  if (!spec) throw new CatalogRegistrationError(`${definition.name}: needs baseUrl or baseUrls, not both.`)
  const login = prepared.flatMap(({ auth }) => (auth.kind === "user_consent" && auth.login ? [auth.login] : []))[0]
  if (!login) return spec
  if (isPrivate) throw new CatalogRegistrationError(`${definition.name}: a private connector takes no setting.`)
  if (!("template" in spec) || login.instance === null || headOf(spec.template) !== login.instance) return spec
  return { template: `{${login.setting.name}}${spec.template.slice(login.instance.length + 2)}` }
}

/** Le problème d'une fonction qui poserait elle-même l'en-tête de l'organisation (`names`, les siens, en minuscules) ; `null` : aucun. */
export function organizationHeaderProblem(fn: string, auth: PreparedAuth, names: readonly string[]): string | null {
  const header = auth.kind === "user_consent" ? auth.organizationHeader?.toLowerCase() : undefined
  return header === undefined || !names.includes(header) ? null : `${fn}: a constant or argument header would replace the organization header ${header}.`
}
