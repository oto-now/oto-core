// La liaison d'un secret d'un connecteur privé (`connecteurs-prives-exposition.md` § Origine d'un secret) : la valeur
// gardée avec lui (`secret_origin` d'un compte, d'une application OAuth, d'une demande de consentement), comparée à celle
// de la définition qui l'enverrait. Une clé : les origines où elle part, triées. Un consentement (`oauth2_user`) : le
// mode, puis l'origine de chaque rôle, dans un ordre fixe, car chaque rôle reçoit autre chose : deux hôtes échangés
// feraient partir le secret de l'application vers l'API sans qu'une liste d'origines change. Sans ce module, un mode ou
// un rôle qui change ne se verrait pas, et un secret partirait où nul ne l'a accepté. Pur, sans import : lu par la
// déclaration, les comptes et les textes sans fermer de cycle.

/** La clé interne d'un connecteur privé, celle que nomment ses comptes (`platform.private_connectors.name`). */
export const PRIVATE_KEY = /^custom_[0-9a-f]{8}$/

/** Ce que reçoit une adresse d'un consentement, dans l'ordre où la liaison les écrit. */
export const BOUND_ROLES = ["token", "authorize", "api", "identity"] as const
export type BoundRole = (typeof BOUND_ROLES)[number]

/** Une adresse d'une liaison : son origine, et son rôle pour un consentement (`null` : reçoit la clé). */
export type BoundAddress = { role: BoundRole | null; origin: string }

/** Le premier mot de la liaison d'un consentement : une clé et un consentement du même hôte ne se confondent jamais. */
const CONSENT = "oauth2_user"

/** La liaison d'un consentement : le mode, puis l'origine de chaque rôle présent, un hôte répété s'il en tient deux. */
export function consentBinding(origins: Partial<Record<BoundRole, string>>): string {
  return [CONSENT, ...BOUND_ROLES.flatMap((role) => (origins[role] ? [`${role}=${origins[role]}`] : []))].join(" ")
}

/** Vrai pour la liaison d'un consentement, faux pour celle d'une clé. */
export function isConsentBinding(binding: string): boolean {
  return binding === CONSENT || binding.startsWith(`${CONSENT} `)
}

/** Les adresses d'une liaison, dans son ordre : celles d'une clé sans rôle, celles d'un consentement chacune avec le sien. */
export function boundAddresses(binding: string): BoundAddress[] {
  const words = binding.split(" ").filter(Boolean)
  if (!isConsentBinding(binding)) return words.map((origin) => ({ role: null, origin }))
  return words.slice(1).flatMap((word): BoundAddress[] => {
    const role = BOUND_ROLES.find((candidate) => word.startsWith(`${candidate}=`))
    return role ? [{ role, origin: word.slice(role.length + 1) }] : []
  })
}
