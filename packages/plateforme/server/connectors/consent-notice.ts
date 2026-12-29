// Ce que la personne lit avant de partir donner son consentement chez un tiers (`connecteurs-et-comptes.md` § Avant le
// départ) : écrit par l'hôte, qui seul sait à qui vont les données et où se lit sa politique de confidentialité, dans la
// langue de ses écrans. Tout ou rien : un texte incomplet arrête la déclaration plutôt que de s'afficher à moitié.
import type { ConsentNotice } from "../../schemas/connectors"
import { CatalogRegistrationError } from "../catalog/erp"
import { isJsonObject } from "../json"

const MAX_TEXT = 500
const TEXTS = ["reads", "purpose", "recipients"] as const
const KEYS = new Set<string>([...TEXTS, "changes", "privacyUrl"])

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && value.length <= MAX_TEXT

const isPageAddress = (value: unknown): value is string => {
  if (typeof value !== "string" || !URL.canParse(value)) return false
  const { protocol, username, password } = new URL(value)
  return protocol === "https:" && username === "" && password === ""
}

/** Les textes d'avant consentement contrôlés, par connecteur ; `consents` : ce nom est-il celui d'un connecteur déclaré dont un accès est `oauth2_user` ? */
export function checkedConsentNotices(consents: (name: string) => boolean, given: Readonly<Record<string, ConsentNotice>> | undefined): Map<string, ConsentNotice> {
  const notices = new Map<string, ConsentNotice>()
  for (const [name, notice] of Object.entries(given ?? {})) {
    const head = `Consent notice for ${name}`
    if (!consents(name)) throw new CatalogRegistrationError(`${head}: no connector of this name with an oauth2_user access is declared.`)
    if (!isJsonObject(notice)) throw new CatalogRegistrationError(`${head} must be an object.`)
    const unknown = Object.keys(notice).find((key) => !KEYS.has(key))
    if (unknown !== undefined) throw new CatalogRegistrationError(`${head}: unknown key ${unknown}.`)
    const empty = TEXTS.find((key) => !isText(notice[key]))
    if (empty) throw new CatalogRegistrationError(`${head} needs ${empty}, a text of 1 to ${MAX_TEXT} characters.`)
    const { reads, purpose, recipients, changes, privacyUrl } = notice
    if (changes !== null && !isText(changes)) throw new CatalogRegistrationError(`${head} needs changes, a text of 1 to ${MAX_TEXT} characters, or null when nothing is changed.`)
    if (!isPageAddress(privacyUrl)) throw new CatalogRegistrationError(`${head} needs privacyUrl, an https address.`)
    notices.set(name, { reads, changes, purpose, recipients, privacyUrl })
  }
  return notices
}
