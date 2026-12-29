// Coffre du paquet (`connecteurs-et-comptes.md` § Coffre et secret à l'appel ; NFR-ADMIN-01) : le secret d'un compte
// réel (ses champs) et le jeton d'un échange, chiffrés par le serveur de l'hôte avant d'être écrits, déchiffrés pour le
// seul appel au tiers. Le format vit dans `cli/vault.mjs`, partagé avec la commande `oto-platform accounts secret` ; ce
// module lit la clé de l'hôte à l'usage (jamais au démarrage : un hôte sans connecteur réel ne la pose pas) et traduit
// les refus du coffre en erreurs du paquet. Pas de Supabase Vault : le paquet reste portable sur un Postgres nu (ADR-012).
// Rotation : un chiffré se lit sous la clé courante ou sous `PLATFORM_VAULT_KEY_PREVIOUS` ; tout chiffrement et toute
// empreinte (HMAC) se font sous la clé courante seule. Aucune empreinte n'est durable : un jeton de confirmation vit dix
// minutes et l'empreinte de son appel une heure, celle d'un destinataire sert vingt-quatre heures aux plafonds d'envoi, une preuve PKCE le temps d'un consentement, l'empreinte d'un travail le temps qu'il court. Un travail identique
// en cours au moment de la bascule n'est plus dédoublonné une fois : son empreinte se recalcule sous la nouvelle clé.
import { createHmac } from "node:crypto"
import { open, openCredential, parseVaultKey, readVaultKeys, seal, sealCredential, TOKEN_COLUMN, VAULT_KEY_VARIABLE, VaultError } from "../../cli/vault.mjs"
import { PlatformError } from "../errors"
import { PlatformConfigError } from "../sql"

type Env = Record<string, string | undefined>

/** Le secret d'un compte ouvert : ses champs, ou le secret brut d'un seul champ posé au format v1. */
export type OpenedCredential = { fields: Record<string, string> } | { single: string }

/** Une lecture de clé ; absente ou mal écrite, `PlatformConfigError` qui nomme la variable (la porte la journalise). */
function configured<T>(read: () => T): T {
  try {
    return read()
  } catch (error) {
    if (error instanceof VaultError) throw new PlatformConfigError(error.message)
    throw error
  }
}

/** La clé courante de l'hôte, la seule qui chiffre et signe. */
function vaultKey(env: Env): Buffer {
  return configured(() => parseVaultKey(env[VAULT_KEY_VARIABLE]))
}

/** Les clés qui déchiffrent : la courante, puis la précédente quand elle est posée. */
function decryptionKeys(env: Env): Buffer[] {
  return configured(() => readVaultKeys(env))
}

/**
 * Un chiffré illisible (clé changée, chiffré d'un autre compte ou d'une autre colonne) est une panne de l'hôte : sa
 * cause part au log serveur, sans le chiffré, et l'appel échoue en `internal`.
 */
function opened<T>(accountId: string, what: string, work: () => T): T {
  try {
    return work()
  } catch (error) {
    if (!(error instanceof VaultError)) throw error
    console.error(`[platform] vault: ${what} of account ${accountId} unreadable (another key, another account or an unknown format)`)
    throw new PlatformError("internal", "Internal error.")
  }
}

/** Le chiffré des champs du secret de `accountId`, à écrire dans `accounts.secret_ciphertext`. */
export function encryptCredential(accountId: string, fields: Readonly<Record<string, string>>, env: Env = process.env): string {
  return sealCredential(vaultKey(env), accountId, fields)
}

/** Le secret de `accountId`, lu dans `accounts.secret_ciphertext`. */
export function decryptCredential(accountId: string, ciphertext: string, env: Env = process.env): OpenedCredential {
  const keys = decryptionKeys(env)
  return opened(accountId, "secret", () => openCredential(keys, accountId, ciphertext))
}

/** Le chiffré du jeton d'un échange, à écrire dans `accounts.token_ciphertext`. */
export function encryptToken(accountId: string, token: string, env: Env = process.env): string {
  return seal(vaultKey(env), accountId, TOKEN_COLUMN, token)
}

/** Le jeton d'un échange de `accountId`, lu dans `accounts.token_ciphertext`. */
export function decryptToken(accountId: string, ciphertext: string, env: Env = process.env): string {
  const keys = decryptionKeys(env)
  return opened(accountId, "token", () => open(keys, accountId, TOKEN_COLUMN, ciphertext).text)
}

/**
 * La preuve PKCE (`code_verifier`) d'un consentement, tirée de son `state` par la clé de l'hôte (HMAC-SHA-256, préfixe
 * `pkce/`) : 43 caractères base64url, rien à garder en base, et nul ne la refait sans la clé.
 */
export function consentVerifier(state: string, env: Env = process.env): string {
  return createHmac("sha256", vaultKey(env)).update(`pkce/${state}`, "utf8").digest("base64url")
}

/**
 * La signature d'un jeton de confirmation (`confirm-token.ts`) par la clé de l'hôte (HMAC-SHA-256, préfixe `confirm/`),
 * en hexadécimal : un mot sans séparateur, que la pseudonymisation ne coupe pas. `null` sans clé posée : l'hôte sans
 * coffre garde `confirm: true` ; une clé mal écrite reste une panne de l'hôte (`PlatformConfigError`).
 */
export function confirmationMac(payload: string, env: Env = process.env): string | null {
  if (!env[VAULT_KEY_VARIABLE]?.trim()) return null
  return createHmac("sha256", vaultKey(env)).update(`confirm/${payload}`, "utf8").digest("hex")
}

/**
 * Le chiffré d'un texte d'un travail en tâche de fond (`jobs/seal.ts`) : ses arguments ou son issue, sous `subject` (son
 * empreinte, son identifiant) et `column`, liés au chiffré comme l'est un compte : un chiffré d'un autre travail ou d'une
 * autre colonne ne s'ouvre pas.
 */
export function encryptJobText(subject: string, column: string, text: string, env: Env = process.env): string {
  return seal(vaultKey(env), subject, column, text)
}

/** Le texte d'un travail ; illisible (autre clé, autre travail, autre colonne), panne de l'hôte, sans le chiffré au log. */
export function decryptJobText(subject: string, column: string, ciphertext: string, env: Env = process.env): string {
  const text = openedText({ what: "job", subject, column }, ciphertext, env)
  if (text === null) throw new PlatformError("internal", "Internal error.")
  return text
}

/** Le chiffré d'un texte d'un envoi (`connector_sends`) : son destinataire ou l'identifiant du message, lié à sa ligne et à `column`. */
export function encryptSendText(sendId: string, column: SendColumn, text: string, env: Env = process.env): string {
  return seal(vaultKey(env), sendId, column, text)
}

/** Le texte d'un envoi ; `null` : illisible, dit au log sans le chiffré. Sans clé de coffre, panne de l'hôte. */
export function decryptSendText(sendId: string, column: SendColumn, ciphertext: string, env: Env = process.env): string | null {
  return openedText({ what: "send", subject: sendId, column }, ciphertext, env)
}

type SendColumn = "target_ciphertext" | "message_ciphertext"

/** Le texte en clair ; `null` : illisible, avec une ligne au log qui nomme la ligne et la colonne, jamais une valeur. */
function openedText({ what, subject, column }: { what: "job" | "send"; subject: string; column: string }, ciphertext: string, env: Env): string | null {
  const keys = decryptionKeys(env)
  try {
    return open(keys, subject, column, ciphertext).text
  } catch (error) {
    if (!(error instanceof VaultError)) throw error
    console.error(`[platform] vault: ${column} of ${what} ${subject} unreadable (another key, another ${what} or an unknown format)`)
    return null
  }
}

/** La colonne du secret d'une application OAuth (`private_connector_applications`), liée à son chiffré. */
const APPLICATION_SECRET_COLUMN = "client_secret_ciphertext"

/**
 * Le chiffré du secret de l'application OAuth d'un connecteur privé (`private-connectors/application.ts`), lié à ce
 * connecteur (`connectorId`, sa ligne) : copié sur un autre, il ne s'ouvre pas.
 */
export function encryptApplicationSecret(connectorId: string, secret: string, env: Env = process.env): string {
  return seal(vaultKey(env), connectorId, APPLICATION_SECRET_COLUMN, secret)
}

/** Le secret de l'application OAuth d'un connecteur privé ; illisible, panne de l'hôte, sans le chiffré au log. */
export function decryptApplicationSecret(connectorId: string, ciphertext: string, env: Env = process.env): string {
  const keys = decryptionKeys(env)
  try {
    return open(keys, connectorId, APPLICATION_SECRET_COLUMN, ciphertext).text
  } catch (error) {
    if (!(error instanceof VaultError)) throw error
    console.error(`[platform] vault: OAuth application of private connector ${connectorId} unreadable (another key, another connector or an unknown format)`)
    throw new PlatformError("internal", "Internal error.")
  }
}

/**
 * L'empreinte d'un texte par la clé de l'hôte (HMAC-SHA-256, préfixe `job/`) : deux travaux identiques ont la même, et nul
 * ne la refait sans la clé, ni ne retrouve les arguments d'un travail depuis elle.
 */
export function jobDigest(text: string, env: Env = process.env): string {
  return createHmac("sha256", vaultKey(env)).update(`job/${text}`, "utf8").digest("base64url")
}

/**
 * Les empreintes d'un destinataire d'envoi (`send-limits.ts`) par la clé de l'hôte (HMAC-SHA-256, préfixe `send/`), sous la
 * clé courante d'abord, puis sous la précédente : une rotation n'oublie pas les envois des dernières vingt-quatre heures.
 */
export function sendDigests(text: string, env: Env = process.env): string[] {
  return decryptionKeys(env).map((key) => createHmac("sha256", key).update(`send/${text}`, "utf8").digest("base64url"))
}
