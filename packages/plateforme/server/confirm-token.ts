// Le jeton de confirmation d'une fonction sensible (H86, N1) : le récapitulatif servi à un assistant le porte, et seul ce
// jeton fait ensuite courir la fonction, une fois (`confirm-use.ts`). Il lie l'appel exact (la personne, l'organisation, la
// fonction, ses arguments validés, l'équipe et le compte résolus), ce que le récapitulatif a montré, et une échéance de dix
// minutes, signés par la clé du coffre de l'hôte (`confirmationMac`). Un tirage le rend propre à son récapitulatif : deux
// récapitulatifs servis ensemble ont deux jetons. Sans lui, un modèle pouvait poser `confirm: true` dès son premier appel,
// sans avoir montré le récapitulatif. Un hôte sans clé garde `confirm: true`, et son journal serveur le dit.
import { randomBytes, timingSafeEqual } from "node:crypto"
import { confirmationMac } from "./connectors/vault"
import { canonicalJson } from "./jobs/seal"

/** Durée de validité d'un jeton, en secondes. */
export const CONFIRM_TOKEN_TTL_S = 600

/** L'appel exact qu'un jeton lie. */
export type ConfirmBinding = {
  userId: string
  orgId: string
  function: string
  teamId: string | null
  accountId: string | null
  args: Record<string, unknown>
}

/** L'échéance en secondes, le tirage, l'empreinte de ce qui a été montré, puis la signature, en hexadécimal, séparés d'un point. */
const TOKEN = /^(\d{1,12})\.([0-9a-f]{16})\.([0-9a-f]{32})\.([0-9a-f]{64})$/

let keylessWarned = false

/** L'empreinte signée d'un appel, la même à chaque appel identique ; `null` sans clé de coffre. */
export function callDigest(binding: ConfirmBinding): string | null {
  const { userId, orgId, teamId, accountId, args } = binding
  // Les arguments sont supposés des valeurs JSON (un Map ou un Set s'écrirait `{}`) : la garde d'inscription des fonctions
  // ERP le vérifie à l'entrée (`schemaProblem`, `catalog/erp.ts`), les fonctions natives ne prennent que du JSON.
  return confirmationMac(canonicalJson({ user: userId, org: orgId, function: binding.function, team: teamId, account: accountId, arguments: args }))
}

/** La signature d'un texte par la clé de l'hôte, que `callDigest` a déjà trouvée. */
function signed(value: Record<string, unknown>): string {
  const mac = confirmationMac(canonicalJson(value))
  if (mac === null) throw new Error("[platform] call: the vault key vanished during a call")
  return mac
}

/** L'empreinte signée de ce qu'un récapitulatif montre : son texte et ses données. */
const shownDigest = (shown: Record<string, unknown>): string => signed({ shown }).slice(0, 32)

/** La signature d'un jeton : l'appel, l'échéance, le tirage et ce qui a été montré. */
const tokenMac = (call: string, expires: string, nonce: string, seen: string): string => signed({ call, expires, nonce, seen })

/** Le jeton neuf du récapitulatif `shown` de l'appel `call` (`callDigest`). */
export function issueToken(call: string, shown: Record<string, unknown>): string {
  const expires = String(Math.floor(Date.now() / 1000) + CONFIRM_TOKEN_TTL_S)
  const nonce = randomBytes(8).toString("hex")
  const seen = shownDigest(shown)
  return [expires, nonce, seen, tokenMac(call, expires, nonce, seen)].join(".")
}

/**
 * Ce que vaut `token` pour cet appel et ce qu'il montre maintenant : `valid` ; `changed`, émis pour lui et non échu, mais
 * ce qu'il montrerait n'est plus ce qui a été montré ; `null`, tout autre (échu, retouché, d'un autre appel ou d'une autre
 * clé), sans dire ce qui a manqué.
 */
export function tokenVerdict(token: string, call: string, shown: Record<string, unknown>): "valid" | "changed" | null {
  const match = TOKEN.exec(token)
  if (!match) return null
  const [, expires, nonce, seen, mac] = match
  if (Number(expires) <= Math.floor(Date.now() / 1000)) return null
  if (!timingSafeEqual(Buffer.from(tokenMac(call, expires, nonce, seen), "hex"), Buffer.from(mac, "hex"))) return null
  return seen === shownDigest(shown) ? "valid" : "changed"
}

/** Un hôte sans clé : dit une fois par processus, les fonctions sensibles d'un assistant restant confirmées par `true`. */
export function warnKeyless(): void {
  if (keylessWarned) return
  keylessWarned = true
  console.warn("[platform] call: PLATFORM_VAULT_KEY is not set: an assistant confirms a sensitive function with confirm: true, without a confirmation token")
}
