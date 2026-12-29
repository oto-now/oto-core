/**
 * Les formes de secrets reconnues à leur seule écriture, une fois pour le serveur (la définition d'un connecteur privé,
 * `server/private-connectors/literals.ts`) et pour `org export`, qui en compte dans les contenus sans les montrer.
 */

/**
 * Une clé à préfixe connu, n'importe où dans la valeur, après un caractère qui n'est ni lettre ni chiffre : Stripe
 * (secrète ou restreinte), Supabase, GitHub, GitLab, npm, Slack, Anthropic et OpenAI, AWS, Google, SendGrid, clé privée
 * PEM. Le préfixe seul ne suffit pas : un corps de 20 caractères au moins le suit. Chaque essai lit au plus son préfixe
 * et 20 caractères avant d'échouer, ou réussit : lecture linéaire (`security-patterns.md § Validation des inputs`).
 */
export const KEY_PREFIX = /(?:^|[^A-Za-z0-9])(?:(?:[sr]k_(?:live|test)_|sb_secret_|gh[pousr]_|github_pat_|glpat-|npm_|xox[abposr]-|sk-)[A-Za-z0-9_-]{20,}|A[KS]IA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|SG\.[\w-]{16,}\.[\w-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY)/

/**
 * Un JWT : `eyJ` (un objet JSON en base64url), puis trois parties séparées par des points, la signature pouvant être
 * vide. Un essai ne commence qu'après un caractère hors de `[\w-]` : deux essais ne relisent jamais la même suite.
 */
export const JWT = /(?:^|[^\w-])eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/

const EVERY = [KEY_PREFIX, JWT].map((shape) => new RegExp(shape.source, 'g'))

/**
 * Combien de secrets aux formes ci-dessus un texte porte : un nombre, jamais la valeur ni sa place.
 * @param {string} text
 */
export function countSecretShapes(text) {
  return EVERY.reduce((found, shape) => found + (text.match(shape)?.length ?? 0), 0)
}
