// Les codes d'erreur propres à un tiers à son point de jeton, ramenés à ceux de la RFC 6749 § 5.2. Module feuille : le client
// HTTP (`http.ts`) et le consentement (`oauth-user.ts`) le lisent. Sans lui, un code refusé ou une autorisation révoquée chez
// un tiers qui a ses propres mots passerait pour une panne, et le compte ne serait jamais dit à reconnecter.

/** Slack (`{ "ok": false, "error": "invalid_code" }`, souvent en HTTP 200) et Zoho (`invalid_code`, même pour un jeton révoqué). */
const ALIASES: Readonly<Record<string, string>> = {
  invalid_code: "invalid_grant",
  invalid_refresh_token: "invalid_grant",
  invalid_client_id: "invalid_client",
  bad_client_secret: "invalid_client",
  invalid_client_secret: "invalid_client",
}

/** Le code de la RFC 6749 § 5.2 qui dit la même chose ; un autre se garde tel quel. */
export const rfcTokenError = (code: string): string => (Object.hasOwn(ALIASES, code) ? ALIASES[code] : code)
