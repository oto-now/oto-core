// À qui le jeton d'une requête a été émis, et le refus des gestes réservés à la session web de la personne
// (`connecteurs-et-comptes.md` § Texte à accepter, § Prestataire montré à l'adoption). La porte lit le jeton (`tokenHolder`,
// `mcp/auth.ts`) ; le service qui réserve un geste n'en reçoit que ce mot.
import { PlatformError } from "./errors"

/** À qui un jeton a été émis : la session web de la personne, un client qu'elle a autorisé (un assistant), ou nul ne le dit. */
export type TokenHolder = "web" | "assistant" | "unknown"

/** Le refus d'un geste réservé à la session web (`forbidden`, raison `web_session_required`) ; pour un jeton d'origine inconnue, le log dit ce que l'hôte règle. */
export function webSessionRequired(holder: Exclude<TokenHolder, "web">, message: string, details: Record<string, string> = {}): PlatformError {
  if (holder === "unknown") console.error("[platform] this gesture needs to know the web session: set PLATFORM_OIDC_CLIENT_ID to the client of the web sign-in, and have the issuer name the client in its tokens (client_id or azp)")
  return new PlatformError("forbidden", message, { reason: "web_session_required", ...details })
}
