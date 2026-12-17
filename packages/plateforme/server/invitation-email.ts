// L'email d'une invitation en mode OIDC, celui de la plateforme par le relais SMTP de l'hôte, et le contrat commun aux
// deux envois (`InvitationEmail`, `EMAIL_NOT_SENT`). Lu par `invitations.ts`, qui garde le lien magique de Supabase :
// sans ce module, `invitations.ts` passait le plafond de lignes, et il reste le seul fichier Supabase de l'invitation.
import { readBrand } from "./brand"
import { isPlatformError, PlatformError } from "./errors"
import type { Identity } from "./identity"
import { invitationMail, mailSender, type MailContent } from "./mail"

/** Le refus d'un email qui n'est pas parti, l'invitation retirée (AC17, AC-a8b). */
export const EMAIL_NOT_SENT = "The invitation email could not be sent; the invitation was withdrawn. Try again."

/**
 * L'envoi de l'email d'une invitation, préparé avant son insertion : une configuration qui manque
 * refuse avant qu'aucune invitation n'existe. Rend, après l'envoi, le refus à servir une fois
 * l'invitation retirée, ou `null`.
 */
export type InvitationEmail = (email: string) => Promise<PlatformError | null>

/** L'origine d'une adresse, `""` quand elle est illisible : `invitationMail` la refuse alors. */
function originOf(address: string): string {
  try {
    return new URL(address).origin
  } catch {
    // Illisible : aucune origine, et l'email refusé avant l'invitation.
    return ""
  }
}

/**
 * Mode OIDC (E01-S11 a2, AC-a8) : l'email de la plateforme, envoyé par le relais SMTP de l'hôte, à la
 * marque de l'organisation (`readBrand`) et au nom de qui invite s'il est connu, avec le lien
 * `<origine>/login` sur l'adresse d'où l'on invite, celle de `redirectTo` (hypothèse N2), avec les paramètres que l'hôte
 * ajoute à ses liens (`params`). Les variables
 * du relais et le modèle se contrôlent ici, avant l'insertion ; chaque refus part au log.
 */
export function platformEmail(identity: Identity, to: string, redirectTo: string, params?: Readonly<Record<string, string>>): InvitationEmail {
  const send = mailSender()
  let content: MailContent
  try {
    const origin = originOf(redirectTo)
    content = invitationMail({ to, brand: readBrand(identity.org), inviterName: identity.member.profile.name ?? null, origin, ...(params ? { params } : {}) })
  } catch (error) {
    // Le modèle est pur et n'écrit rien : son refus (une origine ni `http:` ni `https:`) part au log ici.
    console.error("[platform] inviteMember: invitation email refused before the invitation, the request origin is not http(s)")
    throw error
  }
  return async () => {
    try {
      await send(content)
      return null
    } catch (error) {
      // `mailSender` a écrit au log le code du relais, jamais son adresse ; une autre erreur remonte.
      if (!isPlatformError(error)) throw error
      return new PlatformError("internal", EMAIL_NOT_SENT)
    }
  }
}
