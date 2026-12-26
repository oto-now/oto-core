// Email d'invitation envoyé par la plateforme elle-même, hors Supabase (E01-S11 a2, fiche D54,
// HN-E01S11-3) : en mode OIDC, personne d'autre ne l'envoie. Un modèle en français à la marque de
// l'organisation (nom affiché et logo lus par `readBrand`), puis l'envoi par le relais SMTP de l'hôte
// (`PLATFORM_SMTP_URL` : Brevo par son relais, comme tout autre fournisseur) au nom de
// `PLATFORM_MAIL_FROM`. `invitations.ts` s'y branche ensuite (partie a2-wire) ; sur Supabase, Supabase
// envoie toujours son propre email.
//
// Le relais lui-même (variables, TLS, délais, code d'un échec) et l'habillage du HTML vivent dans
// `cli/mail.mjs` : la commande `oto-platform comments notify` envoie l'email groupé des commentaires
// par le même relais, dans les deux modes, et ne charge pas ce module.
//
// Textes repris des modèles Supabase d'E02-S01 (`pnpm auth:settings`) : « Vous êtes invité·e à
// rejoindre… », « Si vous n'attendiez pas cette invitation, ignorez ce message. » Retiré : « Ce lien
// ne sert qu'une fois » : le lien mène ici à la page de connexion, pas à un jeton.
import { escapeHtml, failureCode, mailStyles, relaySettings as readRelaySettings, smtpTransport } from "../cli/mail.mjs"
import { webUrl } from "../schemas/oauth"
import type { Brand } from "./brand"
import { PlatformError } from "./errors"

/** Ce que le branchement passe au modèle : l'adresse invitée, la marque lue par `readBrand`, qui invite, l'origine. */
export type InvitationMailInput = {
  /** L'adresse invitée : le destinataire, et celle avec laquelle se connecter pour que l'invitation soit acceptée. */
  to: string
  brand: Pick<Brand, "displayName" | "logoUrl">
  /** Nom de qui invite ; `null` quand il n'est pas connu. */
  inviterName: string | null
  /** Origine `http:` ou `https:` de l'adresse d'où l'on invite (`identityLinkOrigin` de la porte, l'adresse du MCP admin) : le lien mène à `<origine>/login`, avec l'adresse invitée. */
  origin: string
  /** Les paramètres que l'hôte ajoute à chaque lien de l'organisation (`OrgLinkBase`), après ceux du paquet. */
  params?: Readonly<Record<string, string>>
}

/** Un email prêt à partir ; l'expéditeur vient de l'hôte (`PLATFORM_MAIL_FROM`), jamais du message. */
export type MailContent = { to: string; subject: string; text: string; html: string }

/** Ce qu'il faut d'un transport : le `sendMail` de nodemailer, ou un transport de capture dans les tests. */
export type MailTransport = { sendMail(message: MailContent & { from: string }): Promise<unknown> }

/** La phrase d'invitation, sans point final ; pour le HTML, ses deux noms arrivent échappés. */
function invitedBy(inviterName: string | null, orgName: string): string {
  return inviterName ? `${inviterName} vous invite à rejoindre ${orgName}` : `Vous êtes invité·e à rejoindre ${orgName}`
}

/**
 * Le HTML d'un email de la plateforme : la carte à la marque de l'organisation (logo, nom en titre), « Bonjour, », puis
 * `body`, que l'appelant a échappé ; une ligne nulle ne compte pas.
 */
export function brandedHtml(brand: Pick<Brand, "displayName" | "logoUrl">, body: (styles: ReturnType<typeof mailStyles>) => readonly (string | null)[]): string {
  // Les couleurs et le logo de la plateforme que l'hôte donne à ses emails (`PLATFORM_MAIL_*`), le neutre sans eux.
  const styles = mailStyles(process.env)
  // Le logo est décoratif : le nom affiché le suit en titre, et le texte reste lisible images bloquées. Celui de
  // l'organisation, sinon celui de la plateforme.
  const logoUrl = brand.logoUrl ?? styles.logoUrl
  const logo = logoUrl
    ? `<img src="${escapeHtml(logoUrl)}" alt="" height="40" style="display:block;height:40px;width:auto;max-width:200px;margin:0 0 24px">`
    : null
  return [
    "<!doctype html>",
    '<html lang="fr">',
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>',
    `<body style="${styles.body}">`,
    `<div style="${styles.card}">`,
    logo,
    `<h1 style="margin:0 0 24px;font-size:22px;line-height:1.3">${escapeHtml(brand.displayName)}</h1>`,
    '<p style="margin:0 0 16px">Bonjour,</p>',
    ...body(styles),
    "</div>",
    "</body>",
    "</html>",
  ]
    .filter((line) => line !== null)
    .join("\n")
}

function invitationHtml(input: InvitationMailInput, loginUrl: string): string {
  const org = escapeHtml(input.brand.displayName)
  const link = escapeHtml(loginUrl)
  const inviter = input.inviterName === null ? null : escapeHtml(input.inviterName)
  return brandedHtml(input.brand, (styles) => [
    `<p style="margin:0 0 16px">${invitedBy(inviter, org)}.</p>`,
    `<p style="margin:0 0 24px">Pour accepter l'invitation, créez votre compte avec l'adresse <strong>${escapeHtml(input.to)}</strong>, ou connectez-vous avec elle si vous en avez déjà un.</p>`,
    `<p style="margin:0 0 24px"><a href="${link}" style="${styles.button}">Accepter l'invitation</a></p>`,
    `<p style="${styles.note}">Le bouton ne s'ouvre pas ? Copiez cette adresse dans votre navigateur : ${link}</p>`,
    `<p style="${styles.note}">Si vous n'attendiez pas cette invitation, ignorez ce message.</p>`,
  ])
}

/**
 * L'email d'invitation, en français : sujet, texte et HTML, au nom affiché et au logo de
 * l'organisation, avec le nom de qui invite s'il est connu et le lien `<origine>/login`, qui mène à la
 * connexion chez l'émetteur de l'hôte (AC-a8). Le lien porte, sous leurs noms OIDC, l'adresse invitée
 * (`login_hint`) et la création de compte en premier écran (`first_screen=register`) : l'invité n'a
 * le plus souvent pas encore de compte ; un hôte OIDC les transmet à son émetteur, un autre les ignore. Aux couleurs et au logo de
 * plateforme de l'hôte (`PLATFORM_MAIL_*`, `mailStyles`), lus dans l'environnement ; le HTML échappe tout ce qu'il reçoit,
 * et une origine que `webUrl` refuse (ni `http:` ni `https:`, illisible, ou à identifiants) lève
 * `internal` avant qu'un lien n'existe : l'origine du MCP admin prend le protocole dans `x-forwarded-proto`,
 * qu'un proxy peut transmettre du client, et un lien n'interpole jamais un autre protocole
 * (`security-patterns.md § XSS Prevention`).
 */
export function invitationMail(input: InvitationMailInput): MailContent {
  const { to, brand, inviterName } = input
  const origin = webUrl(input.origin)
  if (!origin) throw new PlatformError("internal", "The email cannot be sent: the request origin is not a readable http:// or https:// address.")
  const lien = new URL("/login", origin)
  lien.searchParams.set("login_hint", to)
  lien.searchParams.set("first_screen", "register")
  for (const [name, value] of Object.entries(input.params ?? {})) lien.searchParams.set(name, value)
  const loginUrl = lien.href
  const text = [
    "Bonjour,",
    "",
    `${invitedBy(inviterName, brand.displayName)}.`,
    "",
    `Pour accepter l'invitation, créez votre compte avec l'adresse ${to}, ou connectez-vous avec elle si vous en avez déjà un :`,
    loginUrl,
    "",
    "Si vous n'attendiez pas cette invitation, ignorez ce message.",
  ].join("\n")
  return {
    to,
    subject: inviterName ? invitedBy(inviterName, brand.displayName) : `Invitation à rejoindre ${brand.displayName}`,
    text,
    html: invitationHtml(input, loginUrl),
  }
}

/** Refus de configuration : la variable nommée au log serveur et dans le message, jamais sa valeur. */
function configurationError(problem: string): PlatformError {
  console.error(`[platform] mail: ${problem}`)
  return new PlatformError("internal", `The email cannot be sent: ${problem}.`)
}

const UNREADABLE_RELAY = "PLATFORM_SMTP_URL is not a readable smtp:// or smtps:// address"

function relaySettings(): { url: string; from: string } {
  const settings = readRelaySettings(process.env)
  if ("missing" in settings) {
    const { missing } = settings
    throw configurationError(`${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} not set in the host environment`)
  }
  if ("unreadable" in settings) throw configurationError(UNREADABLE_RELAY)
  return settings
}

/** Le transport du relais (`smtpTransport`, TLS exigé) ; une adresse que nodemailer refuse : la même réponse qu'une adresse illisible. */
function smtpRelay(url: string): MailTransport {
  const relay = smtpTransport(url)
  if (!relay) throw configurationError(UNREADABLE_RELAY)
  return relay
}

/**
 * L'hôte a un relais d'envoi : les deux variables posées, l'adresse du relais lisible. Ce que l'écran des commentaires
 * lit pour annoncer l'email groupé (`NodeCommentsView.mailEnabled`) ; sans relais, aucun email ne part et rien ne l'annonce.
 */
export function mailRelayConfigured(): boolean {
  return "url" in readRelaySettings(process.env)
}

/**
 * L'envoi par le relais SMTP de l'hôte, au nom de `PLATFORM_MAIL_FROM` ; `transport` remplace le
 * relais (transport de capture des tests). Les deux variables se lisent ici, avant tout envoi :
 * l'appelant obtient l'envoi avant de créer ce qu'il annonce (AC-a8b : l'invitation n'est pas créée
 * quand une variable manque), et aucun message ne part sans elles. Une variable absente, ou une
 * adresse de relais illisible, lève `internal` en la nommant, jamais sa valeur. Un relais qui refuse,
 * ne répond pas ou ne passe pas en TLS lève `internal` ; son code part au log serveur, jamais son
 * message, où peuvent figurer l'adresse du relais et le destinataire.
 */
export function mailSender(transport?: MailTransport): (content: MailContent) => Promise<void> {
  const { url, from } = relaySettings()
  const relay = transport ?? smtpRelay(url)
  return async (content) => {
    try {
      await relay.sendMail({ ...content, from })
    } catch (error) {
      console.error("[platform] mail: the SMTP relay did not take the message", failureCode(error))
      throw new PlatformError("internal", "The email could not be sent.")
    }
  }
}
