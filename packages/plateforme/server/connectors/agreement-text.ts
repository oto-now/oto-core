// Le texte de l'hôte composé pour un connecteur (`connecteurs-et-comptes.md` § Texte à accepter) : son nom et l'adresse de ses
// conditions à la place des repères, ce que l'hôte y ajoute pour lui, puis sa version, celle de l'hôte et l'empreinte de tout
// ce qui s'affiche. Composé une fois, à la déclaration : ce que la personne lit, ce que son accord cite et ce que la preuve
// garde sont le même objet. Sans l'empreinte, un texte changé sans nouvelle version passerait pour celui qui a été accepté.
import { createHash } from "node:crypto"
import type { AgreementDetails } from "../../schemas/agreement"
import { hostAgreement, type DeclaredConnector } from "../catalog/connector-source"
import { CatalogRegistrationError } from "../catalog/registration-error"
import type { Agreement, AgreementCheck, AgreementWords } from "./agreement-declaration"
import type { ConnectorAccessFields, ConnectorDefinition } from "./definition"
import { accessesOf } from "./definition-accesses"

/** Ce qu'un texte porte dans la forme rangée avant l'empreinte. */
type AgreementBody = { title: AgreementWords; text: AgreementWords; checks: AgreementCheck[]; button: AgreementWords }
/** Tout ce que la personne lit, dans les deux langues : ce que la preuve garde. */
export type AgreementContent = AgreementBody & { service: string; terms: string | null; details: AgreementDetails | null }

/**
 * Le texte d'un connecteur. `connector` : le nom sous lequel ses accords et ses comptes se rangent (la clé d'un connecteur
 * privé, jamais son espace, que deux organisations peuvent porter). `version` : celle que l'accord cite, `<version de l'hôte>+<empreinte du contenu>` ; `hostVersion`
 * et `wording` (l'empreinte du même contenu, l'adresse des conditions remplacée par son repère) décident de redemander : une
 * adresse corrigée ne redemande rien. `template` : le texte dans la forme d'avant l'empreinte, l'adresse à son repère, auquel
 * un accord d'alors se compare ; `null` quand des précisions s'y ajoutent, qu'aucun texte d'alors ne portait.
 */
export type ConnectorAgreement = {
  connector: string
  version: string
  hostVersion: string
  wording: string
  content: AgreementContent
  template: AgreementBody | null
  sharesKeep: readonly string[] | null
}

const TERMS = "{terms}"

/** Un JSON dont l'écriture ne dépend que du contenu : clés triées, à tout niveau. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (typeof value !== "object" || value === null) return JSON.stringify(value)
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`
}

/** L'empreinte d'un texte montré, dans toutes ses langues. */
export const fingerprint = (content: object) => createHash("sha256").update(canonical(content), "utf8").digest("hex")

/** Ce qu'un accès demande à la personne : une clé, un consentement, son compte chez le tiers ; rien quand seule la clé de l'hôte sert. */
export function asksAgreement(definition: Pick<ConnectorDefinition, "accountIdentity">, access: Partial<ConnectorAccessFields>): boolean {
  if (definition.accountIdentity !== undefined || access.auth?.kind === "oauth2_user") return true
  return (access.credential ?? []).some((field) => field.holder !== "host")
}

/** Le texte composé d'un connecteur ; lève quand sa définition ne dit pas les conditions de son service. */
export function composedAgreement(agreement: Agreement, definition: ConnectorDefinition, given: { details: AgreementDetails | null; sharesKeep: readonly string[] | null }): ConnectorAgreement {
  const { name, label: service, terms } = definition
  if (terms === undefined) {
    throw new CatalogRegistrationError(
      `Connector ${name} has no terms: with an agreement, each connector a person connects declares the address of its service's terms (terms: { url, checkedOn }), or why there is none (terms: { none: "open_data" | "no_terms" | "not_found" }).`,
    )
  }
  if (/[{}]/.test(service)) throw new CatalogRegistrationError(`Connector ${name}: its label must not contain { or }, which mark what the agreement replaces.`)
  const url = terms.url ?? null
  const words = ({ fr, en }: AgreementWords): AgreementWords => ({ fr: fr.replaceAll("{service}", () => service), en: en.replaceAll("{service}", () => service) })
  const checks = url === null ? agreement.checksWithoutTerms : agreement.checks
  const body: AgreementBody = {
    title: words(agreement.title),
    text: words(url === null ? agreement.textWithoutTerms : agreement.text),
    checks: checks.map(({ id, label }) => ({ id, label: words(label) })),
    button: words(agreement.button),
  }
  const linked = (text: string) => (url === null ? text : text.replaceAll(TERMS, () => url))
  const { details, sharesKeep } = given
  const content: AgreementContent = { ...body, text: { fr: linked(body.text.fr), en: linked(body.text.en) }, service, terms: url, details }
  return {
    connector: name,
    version: `${agreement.version}+${fingerprint(content)}`,
    hostVersion: agreement.version,
    wording: fingerprint({ ...content, text: body.text, terms: url === null ? null : TERMS }),
    content,
    template: details === null ? body : null,
    sharesKeep,
  }
}

/** Le connecteur, son texte posé sur chaque accès qui demande une clé, un consentement ou un compte à la personne ; tel quel si aucun. */
function withText(connector: DeclaredConnector, composed: () => ConnectorAgreement): DeclaredConnector {
  const { definition } = connector
  if (!accessesOf(definition).some((access) => asksAgreement(definition, access))) return connector
  const agreement = composed()
  return { ...connector, accesses: connector.accesses.map((access) => (asksAgreement(definition, access.definition) ? { ...access, agreement } : access)) }
}

/**
 * Un connecteur privé, le texte de l'hôte posé comme sur ceux de l'instance, sous sa clé (`connecteurs-prives.md` § Texte à
 * accepter) ; sans texte déclaré, tel quel. Une version enregistrée avant que ses conditions soient demandées reste servie :
 * sans elles, elles sont dites introuvables, et les accolades de son libellé ne se lisent pas. Le refuser couperait ses comptes.
 */
export function withPrivateAgreement(connector: DeclaredConnector, key: string): DeclaredConnector {
  const agreement = hostAgreement()
  if (agreement === null) return connector
  const { label, terms = { none: "not_found" } } = connector.definition
  const named = { ...connector.definition, name: key, label: label.replace(/[{}]/g, "").trim() || key, terms }
  return withText(connector, () => composedAgreement(agreement, named, { details: null, sharesKeep: null }))
}

/** Ce que l'hôte donne pour le texte à accepter, contrôlé (`GivenAgreement`). */
type Given = { agreement: Agreement | null; details: ReadonlyMap<string, AgreementDetails>; sharesKeep: ReadonlyMap<string, readonly string[]> }

/** Ce que l'hôte donne pour un texte qu'il ne déclare pas serait ignoré en silence. */
function requireNothingGiven(given: Given, linked: Iterable<string>): void {
  const [first] = linked
  if (first !== undefined) throw new CatalogRegistrationError(`Hosted links for ${first} need an agreement: give registerConnectors the text each person accepts before connecting their account.`)
  const orphan = given.details.size > 0 ? "agreementDetails" : given.sharesKeep.size > 0 ? "sharesKeep" : null
  if (orphan) throw new CatalogRegistrationError(`${orphan} needs an agreement: give registerConnectors the text it goes with.`)
}

/**
 * Les connecteurs déclarés, le texte composé posé sur chaque accès qui demande une clé, un consentement ou un compte à la
 * personne ; sans `agreement`, tels quels. Une fois chaque définition contrôlée : le texte cite son libellé et ses conditions.
 */
export function withAgreements(connectors: readonly DeclaredConnector[], given: Given, linked: Iterable<string>): DeclaredConnector[] {
  const { agreement } = given
  if (agreement === null) {
    requireNothingGiven(given, linked)
    return [...connectors]
  }
  return connectors.map((connector) => {
    const { definition } = connector
    return withText(connector, () => composedAgreement(agreement, definition, { details: given.details.get(definition.name) ?? null, sharesKeep: given.sharesKeep.get(definition.name) ?? null }))
  })
}
