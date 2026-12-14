// La frontière d'un corps multipart que le moteur compose à la main (`multipart-related.ts`, et chaque multipart d'un
// message construit, `message-compose.ts`) : 144 bits tirés au hasard, en lettres, chiffres, `-` et `_` (base64url,
// 24 caractères, sous les 70 de la RFC 2046, § 5.1.1 ; aucun caractère à citer dans l'en-tête). Un module à lui, pour
// que les cas communs avec la lib injectent les leurs.
import { randomBytes } from "node:crypto"

/** Une frontière neuve. */
export function drawBoundary(): string {
  return randomBytes(18).toString("base64url")
}
