/**
 * Le relais SMTP de l'hôte et l'habillage commun des emails du paquet, dans un module que la commande charge sans
 * compilation : `oto-platform comments notify` (`comments-notify.mjs`) envoie l'email groupé des commentaires par le
 * même relais que l'invitation (`server/mail.ts`), sous la même règle TLS et les mêmes délais. Sans ce module partagé,
 * la commande recopierait la règle TLS du serveur, et l'une des deux copies finirait par envoyer en clair.
 */
import { createTransport } from 'nodemailer'

/** Les deux variables du relais : son adresse, et l'expéditeur. */
export const RELAY_VARIABLES = /** @type {const} */ (['PLATFORM_SMTP_URL', 'PLATFORM_MAIL_FROM'])

/**
 * Délais du relais. Ceux de nodemailer (2 minutes pour la connexion, 30 s pour l'accueil, 10 minutes d'inactivité)
 * visent l'envoi en lot ; ici, l'admin qui invite attend la réponse de sa requête, et un relais qui ne répond pas doit
 * la faire échouer sous la minute, celle d'une fonction de l'hôte ou d'un proxy devant lui (AC-a8b). Passés à côté de
 * `url`, ils ne s'appliquent que depuis nodemailer 10.0.0 : avant, ils seraient perdus sans bruit.
 */
const RELAY_LIMITS = { dnsTimeout: 5_000, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000 }

/**
 * Une adresse de relais `smtp:` ou `smtps:` que l'analyseur d'URL lit. Contrôlée avant nodemailer, qui la relit par
 * l'analyseur ancien de Node : un port illisible y fait écrire à Node un avertissement qui recopie l'adresse entière,
 * mot de passe compris (DEP0170) ; une autre adresse que `smtp:` ou `smtps:` partirait sans bruit vers un autre relais
 * (localhost pour une adresse sans protocole).
 * @param {string} value
 */
function isRelayAddress(value) {
  try {
    const { protocol } = new URL(value)
    return protocol === 'smtp:' || protocol === 'smtps:'
  } catch {
    return false
  }
}

/**
 * Le relais lu dans l'environnement de l'hôte : son adresse et l'expéditeur ; sinon les variables absentes (`missing`),
 * ou une adresse de relais illisible (`unreadable`). Jamais une valeur dans un refus.
 * @param {Record<string, string | undefined>} env
 * @returns {{ url: string, from: string } | { missing: string[] } | { unreadable: true }}
 */
export function relaySettings(env) {
  const url = env.PLATFORM_SMTP_URL?.trim()
  const from = env.PLATFORM_MAIL_FROM?.trim()
  if (!url || !from) return { missing: [url ? null : RELAY_VARIABLES[0], from ? null : RELAY_VARIABLES[1]].filter((name) => name !== null) }
  if (!isRelayAddress(url)) return { unreadable: true }
  return { url, from }
}

/**
 * Le transport SMTP de nodemailer, créé sans se connecter : la connexion s'ouvre à l'envoi. TLS exigé : en `smtp://`,
 * nodemailer ne passe en STARTTLS que si le relais l'annonce, et qui retire l'annonce sur le chemin lirait en clair le
 * mot de passe du relais, puis le message ; exigé, STARTTLS est demandé même sans annonce et l'envoi refusé sans lui,
 * avant AUTH. Un relais de développement sans TLS l'annule par `?requireTLS=false` dans l'adresse, dont nodemailer fait
 * passer les options devant celles d'ici (depuis sa version 10.0.0, comme les délais). `null` quand nodemailer refuse
 * l'adresse : son analyseur ancien refuse des hôtes que `new URL` accepte (`smtp://ho%20st`), et son erreur porte
 * l'adresse entière (`ERR_INVALID_URL`, champ `input`), qui ne sort donc jamais d'ici.
 * @param {string} url
 * @returns {{ sendMail(message: { from: string, to: string, subject: string, text: string, html: string }): Promise<unknown> } | null}
 */
export function smtpTransport(url) {
  try {
    return createTransport({ url, requireTLS: true, ...RELAY_LIMITS })
  } catch {
    return null
  }
}

/**
 * Ce qu'un log ou un journal garde d'un échec du relais : le code de nodemailer et la réponse SMTP, jamais le message,
 * où peuvent figurer l'adresse du relais et le destinataire.
 * @param {unknown} error
 * @returns {string}
 */
export function failureCode(error) {
  if (typeof error !== 'object' || error === null) return 'unknown'
  const code = 'code' in error && typeof error.code === 'string' ? error.code : 'unknown'
  return 'responseCode' in error && typeof error.responseCode === 'number' ? `${code} ${error.responseCode}` : code
}

const HTML_ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

/**
 * Un texte de l'organisation, de la personne ou de l'hôte posé dans le HTML : ni balise, ni sortie d'attribut.
 * @param {string} text
 * @returns {string}
 */
export function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (character) => HTML_ENTITIES[character])
}

/**
 * Les couleurs et le logo que l'hôte donne aux emails du paquet (l'invitation, l'email groupé des commentaires) : le
 * fond du bouton et son texte, l'encre du texte, les filets, le fond de la page autour de la carte, et le logo de la plateforme, montré quand l'organisation
 * n'a pas le sien. Chacune facultative : absente, l'habillage neutre reste.
 */
export const MAIL_STYLE_VARIABLES = /** @type {const} */ ({
  button: 'PLATFORM_MAIL_BUTTON_COLOR',
  buttonText: 'PLATFORM_MAIL_BUTTON_TEXT_COLOR',
  ink: 'PLATFORM_MAIL_INK_COLOR',
  hairline: 'PLATFORM_MAIL_HAIRLINE_COLOR',
  background: 'PLATFORM_MAIL_BACKGROUND_COLOR',
  logoUrl: 'PLATFORM_MAIL_LOGO_URL',
})

/** Une couleur `#rgb` ou `#rrggbb`, seule forme admise : la valeur entre telle quelle dans un attribut `style`. */
const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

/**
 * Une adresse de logo `https:` lisible, de 2048 caractères au plus ; sinon `null`.
 * @param {unknown} value
 * @returns {string | null}
 */
export function httpsLogo(value) {
  if (typeof value !== 'string' || value.length > 2048) return null
  try {
    return new URL(value).protocol === 'https:' ? value : null
  } catch {
    return null
  }
}

/**
 * L'habillage des emails : le fond, la carte, le bouton, la note de fin, le filet d'une section et celui d'une
 * citation, aux couleurs de l'hôte (`MAIL_STYLE_VARIABLES`), et le logo de la plateforme (`null` sans lui). Une couleur
 * qui n'est pas `#rgb` ou `#rrggbb`, un logo qui n'est pas en `https:` ne comptent pas : la valeur neutre reste. Sans
 * variable, l'habillage d'avant, au caractère près (`MAIL_STYLES`).
 * @param {Readonly<Record<string, string | undefined>>} env
 */
export function mailStyles(env) {
  const color = (/** @type {string} */ name, /** @type {string} */ fallback) => {
    const value = env[name]?.trim()
    return value && COLOR.test(value) ? value : fallback
  }
  const button = color(MAIL_STYLE_VARIABLES.button, '#18181b')
  const buttonText = color(MAIL_STYLE_VARIABLES.buttonText, '#ffffff')
  const ink = color(MAIL_STYLE_VARIABLES.ink, '#18181b')
  const background = color(MAIL_STYLE_VARIABLES.background, '#f4f4f5')
  // Un seul filet donné par l'hôte sert aux deux : la section et la citation, de deux gris voisins sans lui.
  const hairline = color(MAIL_STYLE_VARIABLES.hairline, '')
  return {
    body: `margin:0;padding:24px 12px;background-color:${background};color:${ink};font-family:Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5`,
    card: 'max-width:560px;margin:0 auto;padding:32px;background-color:#ffffff;border-radius:8px',
    button: `display:inline-block;padding:12px 24px;background-color:${button};color:${buttonText};border-radius:6px;text-decoration:none;font-weight:bold`,
    note: 'margin:0 0 16px;font-size:14px;color:#52525b',
    section: `margin:0 0 24px;padding:20px 0 0;border-top:1px solid ${hairline || '#e4e4e7'}`,
    quote: `margin:0 0 16px;padding:0 0 0 12px;border-left:3px solid ${hairline || '#d4d4d8'};color:#3f3f46`,
    logoUrl: httpsLogo(env[MAIL_STYLE_VARIABLES.logoUrl]?.trim()),
  }
}

/** L'habillage neutre, sans couleur de l'hôte. */
export const MAIL_STYLES = mailStyles({})
