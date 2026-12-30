// La description d'un connecteur traduite dans la langue des écrans (`translatedDescriptions` de `registerConnectors`,
// `connecteurs-et-comptes.md` § Avant de saisir une clé) : ce que la personne lit avant de confier sa clé. L'hôte traduit, il
// n'écrit rien d'autre : il redonne le texte traduit, et une description changée depuis arrête la déclaration, plutôt que de
// montrer une traduction qui ne dit plus la même chose.
import { CatalogRegistrationError } from "../catalog/registration-error"
import { isJsonObject } from "../json"
import type { ConnectorDefinition } from "./definition"
import { CONNECTOR_DESCRIPTION_MAX } from "./presentation-declaration"

/** `source` : la description du connecteur, mot pour mot ; `text` : sa traduction dans la langue des écrans. */
export type TranslatedDescription = { source: string; text: string }

/** Les traductions contrôlées, par connecteur : un connecteur déclaré qui demande une clé, et sa description d'aujourd'hui. */
export function checkedTranslatedDescriptions(definitions: readonly ConnectorDefinition[], given: Readonly<Record<string, TranslatedDescription>> | undefined): Map<string, string> {
  const texts = new Map<string, string>()
  for (const [name, translation] of Object.entries(given ?? {})) {
    const head = `Translated description for ${name}`
    const definition = definitions.find((candidate) => candidate.name === name)
    const accesses = definition?.accesses ?? (definition ? [definition] : [])
    if (!accesses.some((access) => access.credential?.some((field) => field.holder !== "host"))) {
      throw new CatalogRegistrationError(`${head}: no connector of this name with a key to enter is declared.`)
    }
    if (!isJsonObject(translation) || Object.keys(translation).some((key) => key !== "source" && key !== "text")) throw new CatalogRegistrationError(`${head} must be an object with source and text only.`)
    if (translation.source !== definition?.description) throw new CatalogRegistrationError(`${head}: source is not the description of the connector, word for word. It may have changed: translate it again.`)
    if (typeof translation.text !== "string" || !translation.text.trim() || translation.text.length > CONNECTOR_DESCRIPTION_MAX) {
      throw new CatalogRegistrationError(`${head} needs text, 1 to ${CONNECTOR_DESCRIPTION_MAX} characters.`)
    }
    texts.set(name, translation.text)
  }
  return texts
}
