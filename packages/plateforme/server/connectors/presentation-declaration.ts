// Ce que l'assistant et l'écran Connecteurs montrent d'un outil, au-delà de son libellé : sa description, écrite pour
// l'assistant, son logo et son domaine, d'où l'écran tire son logo sans logo déclaré (`connector.description`, le
// `logo.png` et `connector.logo_domain` du format de `connectors`). Contrôlés à la déclaration (`registerConnectors`) :
// sans ce module, une description vide ou démesurée serait servie telle quelle avec chaque contrat, un logo qui n'est
// pas une image PNG serait servi en `image/png` depuis l'origine de l'application, et un domaine mal formé irait jusqu'à
// l'écran.
import type { ConnectorDefinition } from "./definition"

/** La description d'un connecteur, plus longue que celle d'une fonction (1 000). */
export const CONNECTOR_DESCRIPTION_MAX = 2000

/**
 * Le domaine d'un outil : un nom de domaine en minuscules, deux étiquettes au moins, la dernière en lettres ; ni
 * schéma, ni port, ni chemin, ni point final.
 */
const LOGO_DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

/** Le logo déclaré d'un connecteur, en octets : celui que la fabrique de `connectors` contrôle (16 Ko au plus). */
export const CONNECTOR_LOGO_BYTES_MAX = 16 * 1024
const CONNECTOR_LOGO_SIDE = 64
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const IHDR = [0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]

/** Les octets d'un logo déclaré, base64 standard avec remplissage ; `null` pour toute autre écriture. */
export function connectorLogoBytes(logo: string): Uint8Array | null {
  const bytes = Buffer.from(logo, "base64")
  // `Buffer` saute ce qui n'est pas du base64 : seule l'écriture canonique, réencodée à l'identique, est admise.
  return bytes.byteLength > 0 && bytes.toString("base64") === logo ? new Uint8Array(bytes) : null
}

/** Le problème du logo déclaré : une image PNG carrée de 64 × 64 pixels, 16 Ko au plus ; `null` : aucun. */
function logoProblem(name: string, logo: unknown): string | null {
  const bytes = typeof logo === "string" ? connectorLogoBytes(logo) : null
  if (!bytes) return `${name}: logo must be standard base64 with padding.`
  if (bytes.byteLength > CONNECTOR_LOGO_BYTES_MAX) return `${name}: logo must be ${CONNECTOR_LOGO_BYTES_MAX} bytes at most.`
  // La signature, puis le premier bloc, `IHDR` de 13 octets, dont la largeur et la hauteur ouvrent les données.
  const header = [...PNG_SIGNATURE, ...IHDR]
  if (bytes.byteLength < 24 || header.some((byte, index) => bytes[index] !== byte)) return `${name}: logo must be a PNG image.`
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(16) !== CONNECTOR_LOGO_SIDE || view.getUint32(20) !== CONNECTOR_LOGO_SIDE) {
    return `${name}: logo must be ${CONNECTOR_LOGO_SIDE}x${CONNECTOR_LOGO_SIDE} pixels.`
  }
  return null
}

/** Le problème de la description, du logo ou du domaine d'un connecteur, tous facultatifs ; `null` : aucun. */
export function presentationProblem(definition: ConnectorDefinition): string | null {
  const { name, description, logo, logoDomain } = definition
  if (description !== undefined && (typeof description !== "string" || !description.trim() || description.length > CONNECTOR_DESCRIPTION_MAX)) {
    return `${name}: description must be 1 to ${CONNECTOR_DESCRIPTION_MAX} characters.`
  }
  if (logo !== undefined) {
    const problem = logoProblem(name, logo)
    if (problem) return problem
  }
  if (logoDomain !== undefined && (typeof logoDomain !== "string" || !LOGO_DOMAIN.test(logoDomain))) {
    return `${name}: logoDomain must be a lowercase domain name, without scheme, port or path (example.com).`
  }
  return null
}
