// Les adresses de retour d'un consentement (`connecteurs-et-comptes.md` § Consentement d'une personne) : celle que l'hôte,
// ou l'organisation pour un connecteur privé, déclare chez le tiers, et le retour commun, sans session, qui renvoie le
// navigateur à l'adresse de l'organisation d'où il est parti. Chaque connecteur privé a la sienne, terminée par sa clé :
// son serveur d'autorisation est choisi par une organisation, et sur une adresse partagée il pourrait renvoyer ici le code
// d'un autre connecteur, que l'échange lui enverrait ensuite (confusion de serveurs, RFC 9700 § 4.4). Elle a son chemin à
// elle, jamais sous celui des connecteurs de l'instance : des tiers admettent tout sous-chemin d'une adresse déclarée, et
// donneraient à l'adresse d'un privé un code de l'instance. La clé du chemin doit être celle de la demande, aux deux portes. Sans ce module, le départ, l'échange et l'écran écriraient chacun leur
// adresse.
import { createHash } from "node:crypto"
import { connectorConsentReturnSchema } from "../../schemas/connectors"
import { consentReturnOrigin } from "../catalog/connector-source"
import { createAnonPlatformDb } from "../db"
import { inTransaction } from "../errors"
import { PRIVATE_KEY } from "../private-connectors/binding"

/** Le chemin de l'adresse de retour, sous la porte du paquet, à déclarer chez le tiers avec l'origine de chaque adresse. */
export const CONNECTOR_CONSENT_CALLBACK_PATH = "/api/platform/connector-consent/callback"
/** Le chemin du retour commun, sous la porte du paquet, à déclarer chez le tiers avec l'origine de retour commune. */
const CONNECTOR_CONSENT_RETURN_PATH = "/api/platform/connector-consent/return"

/** Les segments, après `connector-consent`, des deux adresses de retour d'un connecteur privé, suivies de sa clé. */
export const PRIVATE_CALLBACK = "private-callback"
export const PRIVATE_RETURN = "private-return"
const privateAddress = (origin: string, segment: string, key: string) => `${origin}/api/platform/connector-consent/${segment}/${encodeURIComponent(key)}`

/** L'empreinte d'un `state`, seule gardée en base. */
export const stateHash = (state: string) => createHash("sha256").update(state, "utf8").digest("hex")

/** La clé que porte l'adresse de retour de ce connecteur : la sienne pour un connecteur privé, aucune pour tout autre. */
export const returnKeyOf = (connector: string): string | null => (PRIVATE_KEY.test(connector) ? connector : null)

/** L'adresse de retour à l'adresse de l'organisation : celle des connecteurs de l'instance, ou celle d'un connecteur privé. */
const callbackAddress = (origin: string, privateKey: string | null) =>
  privateKey === null ? `${origin}${CONNECTOR_CONSENT_CALLBACK_PATH}` : privateAddress(origin, PRIVATE_CALLBACK, privateKey)

/**
 * L'adresse de retour d'un consentement, celle à déclarer chez le tiers : le retour commun sous l'origine de retour
 * commune quand l'hôte en déclare une (`consentReturnOrigin`), la même pour toutes les organisations ; sinon l'adresse de
 * retour à l'adresse de l'organisation (`https://acme.example.com`). `privateKey` : la clé d'un connecteur privé, qui a
 * son adresse à lui ; absente ou `null` pour un connecteur de l'instance et l'API de l'hôte. Le départ et l'échange du code la lisent
 * tous deux : le tiers exige la même.
 */
export function connectorConsentRedirectUri(origin: string, privateKey: string | null = null): string {
  const common = consentReturnOrigin()
  if (common === null) return callbackAddress(origin, privateKey)
  return privateKey === null ? `${common}${CONNECTOR_CONSENT_RETURN_PATH}` : privateAddress(common, PRIVATE_RETURN, privateKey)
}

/**
 * Le retour commun (`GET connector-consent/return`, ou `…/private-return/<clé>`), sans session : l'adresse de retour de l'organisation d'où est
 * parti le consentement du `state` de la query (`input`), lue dans sa demande en cours (`connector_consent_origin`, sous
 * `anon`, qui ne la rend que si son hôte est une adresse de l'organisation de la demande, et si la clé de l'adresse
 * appelée, `privateKey`, est celle de la demande), sans la consommer : le retour à l'adresse de l'organisation, sous la
 * session de la personne, la consomme ; relue ici comme une origine que `URL` rend telle quelle. La clé suit dans
 * l'adresse rendue. `null` : aucune demande en cours à ce `state` et cette clé, ou sans origine valable. Jamais une adresse
 * tirée de la requête.
 */
export async function consentReturnTarget(input: unknown, privateKey: string | null): Promise<string | null> {
  const parsed = connectorConsentReturnSchema.safeParse(input)
  const state = parsed.success ? parsed.data.state : undefined
  if (!state) return null
  const [row] = await inTransaction(createAnonPlatformDb(), "consentReturnTarget: connector_consent_origin", (sql) =>
    sql<{ origin: string | null }[]>`select platform.connector_consent_origin(${stateHash(state)}, ${privateKey}::text) as origin`,
  )
  const origin = row?.origin ?? null
  return origin !== null && sameOrigin(origin) ? callbackAddress(origin, privateKey) : null
}

/** Une origine que `URL` rend telle quelle (`https://acme.example.com`) : ni chemin, ni identifiants, ni autre écriture. */
function sameOrigin(origin: string): boolean {
  try {
    return new URL(origin).origin === origin
  } catch {
    return false
  }
}
