// La déclaration du texte à accepter avant de brancher un compte rattaché (`connecteurs-et-comptes.md` § Texte à accepter) :
// l'hôte l'écrit (`registerConnectors`, `hostedTerms`), en français et en anglais, avec sa version et ses cases ; le
// paquet n'en contient aucun. Contrôlée ici, au montage ; l'accord se juge dans `hosted-terms.ts`. Module à part : la
// déclaration des connecteurs ne lit ni la base ni le registre des connexions.
import { CatalogRegistrationError } from "../catalog/registration-error"
import { isJsonObject } from "../json"
import type { ConnectorDefinition } from "./definition"

/** Un texte de l'hôte dans les deux langues. */
export type HostedTermsText = { fr: string; en: string }

/**
 * Le texte à accepter avant le branchement d'un connecteur à `accountIdentity`. `version` : change à chaque changement
 * du texte ou des cases ; toute autre valeur que celle déjà acceptée redemande l'accord. `text` : du texte simple, ses
 * retours à la ligne gardés. `checks` : une case au moins, toutes exigées, chacune nommée par son `id`. `title`, le titre
 * au-dessus du texte, et `button`, le libellé du bouton : facultatifs, ceux du paquet à défaut. `sharesKeep` : les
 * fonctions sensibles, par leur nom court, qu'une personne à qui le compte est partagé garde tant que celle du compte n'a
 * pas accepté cette version ; toute autre fonction sensible du connecteur lui est refusée d'ici là, même ajoutée plus tard.
 * Une liste vide les ferme toutes. Absent : le partage les garde toutes. N'entre pas dans la preuve : il ne se lit pas.
 */
export type HostedTerms = { version: string; title?: HostedTermsText; text: HostedTermsText; checks: readonly { id: string; label: HostedTermsText }[]; button?: HostedTermsText; sharesKeep?: readonly string[] }

const VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/
const CHECK_ID = /^[a-z][a-z0-9_]{0,39}$/
const TEXT_MAX = 20_000
const LABEL_MAX = 500
const TITLE_MAX = 200
const BUTTON_MAX = 60
const CHECKS_MAX = 10

const inBoth = (value: unknown, max: number): value is HostedTermsText =>
  isJsonObject(value) && [value.fr, value.en].every((text) => typeof text === "string" && text.trim() !== "" && text.length <= max)

/** Le problème d'un texte déclaré ; `null` : aucun. */
function termsProblem(terms: unknown): string | null {
  if (!isJsonObject(terms) || typeof terms.version !== "string" || !VERSION.test(terms.version)) return "need a version of 1 to 40 letters, digits, dots, _ or -."
  if (!inBoth(terms.text, TEXT_MAX)) return `need a text in fr and en, 1 to ${TEXT_MAX} characters each.`
  if (terms.title !== undefined && !inBoth(terms.title, TITLE_MAX)) return `have a title: it needs fr and en, 1 to ${TITLE_MAX} characters each.`
  if (terms.button !== undefined && !inBoth(terms.button, BUTTON_MAX)) return `have a button: it needs fr and en, 1 to ${BUTTON_MAX} characters each.`
  const { checks } = terms
  if (!Array.isArray(checks) || checks.length === 0 || checks.length > CHECKS_MAX) return `need 1 to ${CHECKS_MAX} checks.`
  const ids = checks.map((check: unknown) => (isJsonObject(check) ? check.id : undefined))
  if (ids.some((id) => typeof id !== "string" || !CHECK_ID.test(id)) || new Set(ids).size !== ids.length) return "need checks with distinct ids in lowercase ASCII letters, digits and _."
  return checks.every((check: { label?: unknown }) => inBoth(check.label, LABEL_MAX)) ? null : `need for each check a label in fr and en, 1 to ${LABEL_MAX} characters each.`
}

const both = ({ fr, en }: HostedTermsText): HostedTermsText => ({ fr, en })

/** Ce que la preuve garde d'un texte : ses mots exacts dans les deux langues, sans rien d'autre que la déclaration porterait. */
export const termsContent = ({ title, text, checks, button }: HostedTerms) => ({
  ...(title ? { title: both(title) } : {}),
  text: both(text),
  checks: checks.map(({ id, label }) => ({ id, label: both(label) })),
  ...(button ? { button: both(button) } : {}),
})

/** Le problème de `sharesKeep` : une fonction que le connecteur n'a pas, ou qui n'est pas sensible, ne se retient pas. */
function sharesKeepProblem({ sharesKeep }: HostedTerms, definition: ConnectorDefinition): string | null {
  if (sharesKeep === undefined) return null
  if (!Array.isArray(sharesKeep)) return "have sharesKeep: it needs a list of function names."
  const known = new Set(definition.functions.filter((fn) => fn.class === "sensitive").map((fn) => fn.name.split(".").at(-1)))
  const unknown = sharesKeep.filter((name) => !known.has(name))
  return unknown.length === 0 ? null : `have sharesKeep: ${unknown.map(String).join(", ")} is no sensitive function of this connector (${[...known].join(", ")}).`
}

/**
 * Les textes de l'hôte, contrôlés : chacun d'un connecteur déclaré qui a une `accountIdentity`, complet dans les deux
 * langues ; et un pour chaque connecteur dont les comptes se branchent par un lien hébergé (`linked`, ceux de
 * `hostedLinks`), sans quoi rien n'est déclaré et l'application ne démarre pas.
 */
export function checkedHostedTerms(definitions: readonly ConnectorDefinition[], linked: Iterable<string>, given: Readonly<Record<string, HostedTerms>> | undefined): Map<string, HostedTerms> {
  const accepted = new Map<string, HostedTerms>()
  for (const [name, terms] of Object.entries(given ?? {})) {
    const definition = definitions.find((candidate) => candidate.name === name)
    if (definition?.accountIdentity === undefined) {
      throw new CatalogRegistrationError(`Hosted terms for ${name}: no connector of this name with an accountIdentity is declared.`)
    }
    const problem = termsProblem(terms) ?? sharesKeepProblem(terms, definition)
    if (problem) throw new CatalogRegistrationError(`Hosted terms for ${name} ${problem}`)
    accepted.set(name, terms)
  }
  for (const name of linked) {
    if (!accepted.has(name)) {
      throw new CatalogRegistrationError(`Hosted links for ${name} need hosted terms: give registerConnectors a hostedTerms.${name}, the text each person accepts before connecting their account.`)
    }
  }
  return accepted
}
