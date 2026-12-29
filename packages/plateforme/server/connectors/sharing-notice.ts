// Le rappel montré à qui partage un compte personnel (`droits-d-acces.md` § Rappel avant un partage) : l'hôte l'écrit par
// connecteur (`registerConnectors`, `sharingNotices`), en français et en anglais ; le paquet n'en contient aucun. Contrôlé
// ici, au montage ; `setAccountRule` ne pose la règle qu'une fois le rappel confirmé, par quelque porte qu'elle vienne.
import { CatalogRegistrationError } from "../catalog/registration-error"
import { PlatformError } from "../errors"
import { isJsonObject } from "../json"
import type { ConnectorDefinition } from "./definition"

type SharingNoticeText = { fr: string; en: string }

/**
 * Le rappel d'un connecteur. `person` : le partage à une personne ; `group` : à une équipe ou à toute l'organisation, où
 * il peut dire que les personnes qui la rejoindront ensuite en bénéficient aussi. `{name}`, exigé dans chaque texte, y
 * prend le nom du bénéficiaire (« Paul Martin », « L'équipe Ventes », « Toute l'organisation »), en tête de phrase.
 */
export type SharingNotice = { person: SharingNoticeText; group: SharingNoticeText }

/** Le bénéficiaire d'une règle, son nom lu dans l'organisation. */
export type NoticeSubject = { kind: "user" | "team"; name: string } | { kind: "org" }

const TEXT_MAX = 1_000
const NAME = "{name}"

const inBoth = (value: unknown): value is SharingNoticeText =>
  isJsonObject(value) && [value.fr, value.en].every((text) => typeof text === "string" && text.length <= TEXT_MAX && text.includes(NAME))

/** Les rappels de l'hôte, contrôlés : chacun d'un connecteur déclaré dont les comptes se partagent, complet dans les deux langues. */
export function checkedSharingNotices(definitions: readonly ConnectorDefinition[], given: Readonly<Record<string, SharingNotice>> | undefined): Map<string, SharingNotice> {
  const accepted = new Map<string, SharingNotice>()
  for (const [name, notice] of Object.entries(given ?? {})) {
    const definition = definitions.find((candidate) => candidate.name === name)
    if (definition === undefined) throw new CatalogRegistrationError(`Sharing notice for ${name}: no connector of this name is declared.`)
    if (definition.accountsNeverShared === true) throw new CatalogRegistrationError(`Sharing notice for ${name}: its accounts are never shared, nobody would read it.`)
    if (!isJsonObject(notice) || !inBoth(notice.person) || !inBoth(notice.group)) {
      throw new CatalogRegistrationError(`Sharing notice for ${name} needs person and group, each in fr and en, 1 to ${TEXT_MAX} characters with ${NAME}, the name of who receives the share.`)
    }
    accepted.set(name, notice)
  }
  return accepted
}

/**
 * La confirmation demandée avant de poser la règle : `needs_confirmation`, raison `sharing_notice`, le rappel au nom du
 * bénéficiaire dans les deux langues. Rien n'est posé.
 */
export function sharingNoticeRefusal(notice: SharingNotice, subject: NoticeSubject): PlatformError {
  const names =
    subject.kind === "org"
      ? { fr: "Toute l'organisation", en: "The whole organisation" }
      : subject.kind === "team"
        ? { fr: `L'équipe ${subject.name}`, en: `Team ${subject.name}` }
        : { fr: subject.name, en: subject.name }
  const text = subject.kind === "user" ? notice.person : notice.group
  const said = { fr: text.fr.replaceAll(NAME, () => names.fr), en: text.en.replaceAll(NAME, () => names.en) }
  return new PlatformError("needs_confirmation", said.en, { reason: "sharing_notice", notice: said })
}
