// La valeur au chemin pointé d'une réponse JSON : ce que lisent le moteur, la table d'erreurs, la connexion par session et la
// sonde. Module feuille, sans import du moteur : sans lui, l'authentification (`auth.ts`, `session-login.ts`), que le moteur
// importe, devrait importer le moteur.
import { isJsonObject } from "../json"

/** La valeur au chemin pointé (`items`, `data.next_cursor`, `lines.0.id`), `undefined` s'il manque. */
export function valueAt(value: unknown, path: string): unknown {
  let current = value
  for (const segment of path.split(".")) {
    if (isJsonObject(current)) current = current[segment]
    else if (Array.isArray(current) && /^\d+$/.test(segment)) current = current[Number(segment)]
    else return undefined
  }
  return current
}
