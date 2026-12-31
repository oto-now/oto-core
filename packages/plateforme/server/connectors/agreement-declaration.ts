// La déclaration du texte à accepter avant de brancher un connecteur (`connecteurs-et-comptes.md` § Texte à accepter) : un
// seul texte, écrit par l'hôte (`registerConnectors`, `agreement`) en français et en anglais, pour une clé, un consentement
// ou un compte rattaché ; le paquet n'en contient aucun. Contrôlée ici, au montage, avec ce que l'hôte y ajoute par
// connecteur (`agreementDetails`, `sharesKeep`) ; composée pour chacun dans `agreement-text.ts`, exigée dans
// `agreement.ts`. Module à part : la déclaration des connecteurs ne lit ni la base ni le registre des connexions.
import type { AgreementDetails, ConsentDetails, LinkedAccountDetails } from "../../schemas/agreement"
import { CatalogRegistrationError } from "../catalog/registration-error"
import { isJsonObject } from "../json"
import type { ConnectorDefinition } from "./definition"
import { accessesOf } from "./definition-accesses"

/** Un texte de l'hôte dans les deux langues. */
export type AgreementWords = { fr: string; en: string }
/** Une case à cocher, nommée par son `id`. */
export type AgreementCheck = { id: string; label: AgreementWords }

/**
 * Le texte à accepter avant tout branchement. `version` : à changer pour redemander l'accord de tous ; le paquet y ajoute
 * l'empreinte du texte composé pour chaque connecteur, et tout autre changement redemande l'accord de lui-même. `text` : du
 * texte simple, ses retours à la ligne gardés. `checks` : une case au moins, toutes exigées. Deux repères : `{service}`, le
 * nom du connecteur, exigé dans le titre ou le texte, admis partout ; `{terms}`, l'adresse des conditions du service (`terms`
 * de la définition), exigé une fois dans le texte de chaque langue, nulle part ailleurs. `textWithoutTerms` et
 * `checksWithoutTerms` : ceux d'un connecteur dont le service n'a pas de conditions (`terms: { none }`), toujours exigés : une
 * organisation peut servir un connecteur privé dans ce cas.
 */
export type Agreement = {
  version: string
  title: AgreementWords
  text: AgreementWords
  checks: readonly AgreementCheck[]
  button: AgreementWords
  textWithoutTerms: AgreementWords
  checksWithoutTerms: readonly AgreementCheck[]
}

const LOCALES = ["fr", "en"] as const
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/
const CHECK_ID = /^[a-z][a-z0-9_]{0,39}$/
const TEXT_MAX = 20_000
const LABEL_MAX = 500
const TITLE_MAX = 200
const BUTTON_MAX = 60
const CHECKS_MAX = 10
const KEYS = new Set(["version", "title", "text", "checks", "button", "textWithoutTerms", "checksWithoutTerms"])

const isWords = (value: unknown, max: number): value is AgreementWords =>
  isJsonObject(value) && LOCALES.every((locale) => typeof value[locale] === "string" && value[locale].trim() !== "" && value[locale].length <= max)

/** Les repères d'un texte : ce qui se lit entre accolades. */
const marksOf = (text: string): string[] => text.match(/\{[^{}]*\}/g) ?? []
const timesTerms = (text: string) => marksOf(text).filter((mark) => mark === "{terms}").length

function checksProblem(name: string, checks: unknown): string | null {
  if (!Array.isArray(checks) || checks.length === 0 || checks.length > CHECKS_MAX) return `needs 1 to ${CHECKS_MAX} ${name}.`
  const ids = checks.map((check: unknown) => (isJsonObject(check) ? check.id : undefined))
  if (ids.some((id) => typeof id !== "string" || !CHECK_ID.test(id)) || new Set(ids).size !== ids.length) return `needs ${name} with distinct ids in lowercase ASCII letters, digits and _.`
  return checks.every((check: { label?: unknown }) => isWords(check.label, LABEL_MAX)) ? null : `needs for each of ${name} a label in fr and en, 1 to ${LABEL_MAX} characters each.`
}

/** Les repères mal placés d'un texte dont les champs sont déjà contrôlés. */
function marksProblem(agreement: Agreement): string | null {
  const { title, text, checks, button, textWithoutTerms, checksWithoutTerms } = agreement
  const every = [title, text, button, textWithoutTerms, ...[...checks, ...checksWithoutTerms].map(({ label }) => label)]
  for (const locale of LOCALES) {
    const unknown = every.flatMap((words) => marksOf(words[locale])).find((mark) => mark !== "{service}" && mark !== "{terms}")
    if (unknown) return `has an unknown mark ${unknown} (${locale}): only {service} and {terms} are replaced.`
    if (timesTerms(text[locale]) !== 1) return `needs {terms}, the address of the service's terms, exactly once in text (${locale}).`
    if (every.some((words) => words !== text && timesTerms(words[locale]) > 0)) return `has {terms} outside text (${locale}).`
    for (const body of [text, textWithoutTerms]) {
      if (![title[locale], body[locale]].some((words) => marksOf(words).includes("{service}"))) return `needs {service}, the name of the connector, in title or ${body === text ? "text" : "textWithoutTerms"} (${locale}).`
    }
  }
  return null
}

function agreementProblem(agreement: unknown): string | null {
  if (!isJsonObject(agreement)) return "must be an object."
  const unknown = Object.keys(agreement).find((key) => !KEYS.has(key))
  if (unknown !== undefined) return `has an unknown key ${unknown}.`
  if (typeof agreement.version !== "string" || !VERSION.test(agreement.version)) return "needs a version of 1 to 40 letters, digits, dots, _ or -."
  if (!isWords(agreement.title, TITLE_MAX)) return `needs a title in fr and en, 1 to ${TITLE_MAX} characters each.`
  if (!isWords(agreement.text, TEXT_MAX)) return `needs a text in fr and en, 1 to ${TEXT_MAX} characters each.`
  if (!isWords(agreement.button, BUTTON_MAX)) return `needs a button in fr and en, 1 to ${BUTTON_MAX} characters each.`
  if (!isWords(agreement.textWithoutTerms, TEXT_MAX)) return `needs textWithoutTerms, for a service without terms, in fr and en, 1 to ${TEXT_MAX} characters each.`
  return (
    checksProblem("checks", agreement.checks) ??
    checksProblem("checksWithoutTerms", agreement.checksWithoutTerms) ??
    marksProblem(agreement as unknown as Agreement)
  )
}

/** Le texte de l'hôte contrôlé ; `null` : il n'en déclare pas. */
export function checkedAgreement(given: Agreement | undefined): Agreement | null {
  if (given === undefined) return null
  const problem = agreementProblem(given)
  if (problem) throw new CatalogRegistrationError(`agreement ${problem}`)
  return given
}

const DETAIL_MAX = 500
const DETAIL_TEXTS = ["reads", "purpose", "recipients"] as const
const DETAIL_KEYS = new Set<string>([...DETAIL_TEXTS, "changes", "privacyUrl"])

const isDetail = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && value.length <= DETAIL_MAX

const isPageAddress = (value: unknown): value is string => {
  if (typeof value !== "string" || !URL.canParse(value)) return false
  const { protocol, username, password } = new URL(value)
  return protocol === "https:" && username === "" && password === ""
}

/** Les précisions d'un connecteur à consentement, tout ou rien. */
function consentDetails(head: string, detail: Readonly<Record<string, unknown>>): ConsentDetails {
  const unknown = Object.keys(detail).find((key) => !DETAIL_KEYS.has(key))
  if (unknown !== undefined) throw new CatalogRegistrationError(`${head}: unknown key ${unknown}.`)
  const { reads, purpose, recipients, changes, privacyUrl } = detail
  if (!isDetail(reads) || !isDetail(purpose) || !isDetail(recipients)) {
    const empty = DETAIL_TEXTS.find((key) => !isDetail(detail[key]))
    throw new CatalogRegistrationError(`${head} needs ${empty}, a text of 1 to ${DETAIL_MAX} characters.`)
  }
  if (changes !== null && !isDetail(changes)) throw new CatalogRegistrationError(`${head} needs changes, a text of 1 to ${DETAIL_MAX} characters, or null when nothing is changed.`)
  if (!isPageAddress(privacyUrl)) throw new CatalogRegistrationError(`${head} needs privacyUrl, an https address.`)
  return { reads, changes, purpose, recipients, privacyUrl }
}

/** La note d'un connecteur à compte rattaché, seule. */
function linkedAccountDetails(head: string, detail: Readonly<Record<string, unknown>>): LinkedAccountDetails {
  const unknown = Object.keys(detail).find((key) => key !== "note")
  if (unknown !== undefined) throw new CatalogRegistrationError(`${head}: unknown key ${unknown}, a connector with an accountIdentity takes a note alone.`)
  if (!isDetail(detail.note)) throw new CatalogRegistrationError(`${head} needs note, a text of 1 to ${DETAIL_MAX} characters.`)
  return { note: detail.note }
}

/**
 * Ce que l'hôte ajoute au texte pour un connecteur, dans la langue de ses écrans : pour un consentement, ce qui est lu, ce
 * qui est modifié (`null` : rien), pourquoi, à qui vont les données et sa politique de confidentialité ; pour un compte
 * rattaché, une note.
 */
export function checkedAgreementDetails(definitions: readonly ConnectorDefinition[], given: Readonly<Record<string, AgreementDetails>> | undefined): Map<string, AgreementDetails> {
  const details = new Map<string, AgreementDetails>()
  for (const [name, detail] of Object.entries(given ?? {})) {
    const head = `agreementDetails for ${name}`
    const definition = definitions.find((candidate) => candidate.name === name)
    const linked = definition?.accountIdentity !== undefined
    const consents = accessesOf(definition).some((access) => access.auth?.kind === "oauth2_user")
    if (!linked && !consents) throw new CatalogRegistrationError(`${head}: no connector of this name with an oauth2_user access or an accountIdentity is declared.`)
    if (!isJsonObject(detail)) throw new CatalogRegistrationError(`${head} must be an object.`)
    details.set(name, linked ? linkedAccountDetails(head, detail) : consentDetails(head, detail))
  }
  return details
}

/**
 * Les fonctions sensibles, par leur nom court, qu'une personne à qui un compte rattaché est partagé garde tant que celle du
 * compte n'a pas accepté le texte courant et confirmé ses partages ; toute autre fonction sensible du connecteur lui est
 * refusée d'ici là, même ajoutée plus tard. Une liste vide les ferme toutes ; un connecteur absent les laisse toutes.
 */
export function checkedSharesKeep(definitions: readonly ConnectorDefinition[], given: Readonly<Record<string, readonly string[]>> | undefined): Map<string, readonly string[]> {
  const kept = new Map<string, readonly string[]>()
  for (const [name, functions] of Object.entries(given ?? {})) {
    const definition = definitions.find((candidate) => candidate.name === name)
    if (definition?.accountIdentity === undefined) throw new CatalogRegistrationError(`sharesKeep for ${name}: no connector of this name with an accountIdentity is declared.`)
    if (!Array.isArray(functions)) throw new CatalogRegistrationError(`sharesKeep for ${name} needs a list of function names.`)
    const known = new Set(definition.functions.filter((fn) => fn.class === "sensitive").map((fn) => fn.name.split(".").at(-1)))
    const unknown = functions.filter((fn) => !known.has(fn))
    if (unknown.length > 0) throw new CatalogRegistrationError(`sharesKeep for ${name}: ${unknown.map(String).join(", ")} is no sensitive function of this connector (${[...known].join(", ")}).`)
    kept.set(name, functions)
  }
  return kept
}
