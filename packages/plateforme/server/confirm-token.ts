// Le jeton de confirmation d'une fonction sensible (H86, N1) : le récapitulatif servi à un assistant le porte, et seul ce
// jeton fait ensuite courir la fonction. Il lie la personne, l'organisation, la fonction, ses arguments validés, l'équipe
// et le compte résolus, et une échéance d'une heure, signés par la clé du coffre de l'hôte (`confirmationMac`). Rien en
// base : il se rejoue dans l'heure pour le même appel. Sans lui, un modèle pouvait poser `confirm: true` dès son premier
// appel, sans avoir montré le récapitulatif. Un hôte sans clé garde `confirm: true`, et son journal serveur le dit.
import { timingSafeEqual } from "node:crypto"
import { confirmationMac } from "./connectors/vault"
import { canonicalJson } from "./jobs/seal"

/** Durée de validité d'un jeton, en secondes. */
export const CONFIRM_TOKEN_TTL_S = 3600

/** Ce qu'un jeton lie : l'appel exact dont le récapitulatif a été montré. */
export type ConfirmBinding = {
  userId: string
  orgId: string
  function: string
  teamId: string | null
  accountId: string | null
  args: Record<string, unknown>
}

/** L'échéance en secondes, un point, la signature en hexadécimal. */
const TOKEN = /^(\d{1,12})\.([0-9a-f]{64})$/

let keylessWarned = false

function payload(binding: ConfirmBinding, expires: number): string {
  const { userId, orgId, teamId, accountId, args } = binding
  // Les arguments sont supposés des valeurs JSON (un Map ou un Set s'écrirait `{}`) : la garde d'inscription des fonctions
  // ERP le vérifie à l'entrée (`schemaProblem`, `catalog/erp.ts`), les fonctions natives ne prennent que du JSON.
  return canonicalJson({ user: userId, org: orgId, function: binding.function, team: teamId, account: accountId, arguments: args, expires })
}

/** Un hôte sans clé : dit une fois par processus, les fonctions sensibles d'un assistant restant confirmées par `true`. */
function warnKeyless(): void {
  if (keylessWarned) return
  keylessWarned = true
  console.warn("[platform] call: PLATFORM_VAULT_KEY is not set: an assistant confirms a sensitive function with confirm: true, without a confirmation token")
}

/** Vrai si `token` a été émis pour cet appel, par cette clé, et n'est pas échu ; faux sans clé. */
function validToken(token: string, binding: ConfirmBinding): boolean {
  const match = TOKEN.exec(token)
  if (!match) return false
  const expires = Number(match[1])
  if (expires <= Math.floor(Date.now() / 1000)) return false
  const mac = confirmationMac(payload(binding, expires))
  return mac !== null && timingSafeEqual(Buffer.from(mac, "hex"), Buffer.from(match[2], "hex"))
}

/**
 * La décision de `call` sur une fonction sensible. Hors de la porte MCP (`byToken` faux : le serveur de l'hôte,
 * l'exécutant des travaux), `confirm: true` vaut accord. Sur la porte MCP, seul le jeton du récapitulatif vaut accord quand
 * la clé est posée : `true`, un jeton échu, retouché ou émis pour un autre appel rendent un nouveau récapitulatif et son
 * jeton, sans dire ce qui a manqué ; sans clé, `true` vaut accord. `token` : celui du récapitulatif à servir, nul hors de
 * la porte MCP ou sans clé.
 */
export function confirmation(
  confirm: boolean | string | undefined,
  binding: ConfirmBinding,
  options: { byToken: boolean },
): { confirmed: true } | { confirmed: false; token: string | null } {
  if (typeof confirm === "string" && validToken(confirm, binding)) return { confirmed: true }
  if (!options.byToken) return confirm === true ? { confirmed: true } : { confirmed: false, token: null }
  const expires = Math.floor(Date.now() / 1000) + CONFIRM_TOKEN_TTL_S
  const mac = confirmationMac(payload(binding, expires))
  if (mac !== null) return { confirmed: false, token: `${expires}.${mac}` }
  warnKeyless()
  return confirm === true ? { confirmed: true } : { confirmed: false, token: null }
}
