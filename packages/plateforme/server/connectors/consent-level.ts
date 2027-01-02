// Le niveau d'accès d'un consentement (`connecteurs-et-comptes.md` § Consentement d'une personne) : ceux qu'un accès offre au
// choix, celui qu'une demande nomme, et le refus d'une demande qui n'en nomme pas quand la personne a un compte restreint.
// La personne le choisit à l'écran, au départ ; la demande le retient (`connector_consents.access_level`), le retour le relit
// par son `state` et ne l'accepte jamais de la requête. Sans ce module, un compte connecté en lecture repasserait à `full`
// à la première reconnexion, sans que sa personne l'ait dit.
import type { DeclaredAccess } from "../catalog/connector-source"
import type { PlatformDb } from "../db"
import { inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import type { MarkRemedy } from "./account-marker"
import { accountLevelOf, declaredLevels, FULL_LEVEL, servedAt } from "./levels"
import { consentAt, type UserConsentAuth } from "./oauth-user"

type Opened = Pick<DeclaredAccess, "definition" | "auth" | "application">

/**
 * Les niveaux d'un accès à consentement offerts au choix, dans l'ordre déclaré, `full` compris ; vide sans niveaux. `full`
 * seul quand l'hôte ne dit pas que son application a déclaré les droits des autres (`OAuthApplication.restrictedLevels`) :
 * le tiers refuserait un droit qu'elle n'a pas déclaré, ou le montrerait comme non vérifié. Un niveau qui ne sert pas la fonction d'identité n'en est pas : le consentement échouerait après l'accord de la personne.
 */
export function offeredLevels({ auth, definition, application }: Opened): string[] {
  if (auth.kind !== "user_consent") return []
  const declared = declaredLevels(auth)
  if (declared !== null && application?.restrictedLevels !== true) return [FULL_LEVEL]
  const { identity } = auth
  const reader = "function" in identity ? definition.functions.find((fn) => fn.name === identity.function) : undefined
  return Object.keys(declared?.levels ?? {}).filter((level) => servedAt(declared, level, reader?.scopes))
}

/** Les niveaux au formulaire d'un accès, pour que la personne choisisse ; rien pour un accès qui n'en offre pas plusieurs. */
export function levelsOnForm(access: Opened): { levels?: string[] } {
  const levels = offeredLevels(access)
  return levels.length > 1 ? { levels } : {}
}

/**
 * Le niveau que garde un compte, pour l'ouverture de ses jetons (`AccountCredential.accessLevel`). Un niveau que la
 * description ne déclare plus refuse l'appel et fait reconnecter le compte : il n'est jamais élargi à `full` à sa place.
 */
export async function keptLevel({ auth, definition }: { auth?: DeclaredAccess["auth"]; definition: DeclaredAccess["definition"] }, kept: string | null, remedy: MarkRemedy): Promise<{ accessLevel?: string }> {
  if (auth?.kind !== "user_consent") return {}
  const found = accountLevelOf(declaredLevels(auth), kept)
  if (found === "undeclared") {
    throw await remedy.refuse(`Account « ${remedy.account.label} » was connected at an access level that ${definition.label} no longer offers: it must be connected again, nothing was sent.`)
  }
  return found.level === null ? {} : { accessLevel: found.level }
}

/**
 * Le parcours au niveau que la demande nomme, et ce niveau : `full` quand elle n'en nomme pas, `null` pour un accès sans
 * niveaux. Refus (`invalid_arguments`, `access_level`) : un niveau non offert, ou nommé pour un accès sans niveaux.
 */
export function consentAtLevel(access: Opened & { auth: UserConsentAuth }, given: string | undefined): { auth: UserConsentAuth; level: string | null; offered: string[] } {
  const { auth, definition } = access
  const offered = offeredLevels(access)
  if (auth.accessLevels === null && given === undefined) return { auth, level: null, offered }
  const level = given ?? FULL_LEVEL
  if (auth.accessLevels !== null && (level === FULL_LEVEL || offered.includes(level))) return { auth: consentAt(auth, level), level, offered }
  const said = offered.length > 0 ? `has no access level ${level} (${offered.join(", ")})` : "opens without access levels: none is given"
  throw new PlatformError("invalid_arguments", `${definition.label} ${said}. Connect the account again.`, { reason: "access_level" })
}

/**
 * Refuse une demande sans niveau d'une personne qui a déjà un compte de cet accès à un niveau restreint (`invalid_arguments`,
 * `access_level`) : sans ce refus, sa reconnexion demanderait `full` et l'élargirait sans qu'elle l'ait choisi. Rien à dire
 * quand l'accès n'offre pas plusieurs niveaux (`offered`). Un compte qui ne dit pas son accès compte pour chacun.
 */
export async function requireNamedLevel(db: PlatformDb, identity: Identity, asked: { connector: string; access: string | null; label: string; offered: readonly string[] }): Promise<void> {
  if (asked.offered.length < 2) return
  const [restricted] = await inTransaction(db, "startConnectorConsent: access level", (sql) => sql<{ access_level: string }[]>`
    select access_level from platform.accounts
     where org_id = ${identity.org.id} and connector = ${asked.connector} and (access is null or access is not distinct from ${asked.access}::text)
       and owner_kind = 'user' and owner_user_id = ${identity.user.id} and access_level <> ${FULL_LEVEL} limit 1`)
  if (!restricted) return
  throw new PlatformError("invalid_arguments", `You have a ${asked.label} account connected at the access level « ${restricted.access_level} »: say which level to connect at.`, { reason: "access_level" })
}
