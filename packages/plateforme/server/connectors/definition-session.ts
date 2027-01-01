// Les deux authentifications par mot de passe qu'une session suit (`connecteurs-et-comptes.md` § Connexion par session, § Connecteur
// couru par l'hôte), telles qu'un connecteur les déclare. À part de `definition.ts`, pour le garder à sa taille.
import type { ConnectorBodyCondition } from "./definition"

/**
 * Un identifiant et un mot de passe échangés contre un cookie de session (`session-login.ts`), pour un connecteur partagé
 * seulement. `loginPath`, sous l'adresse du connecteur, reçoit en `POST` JSON les champs du compte `login` et `password`, chacun
 * sous son nom ; `session` : où lire le cookie dans la réponse, et son motif (`^NOM=[classe]+$`) ; `expiresIn` : où lire sa durée
 * (`3600`, `"3600s"`), et celle à prendre sans elle ; `closed` : la condition sur une réponse JSON 2xx qui dit la session fermée,
 * en plus d'un 401 et d'une page HTML à la place d'un document ; `closedPage` : le texte, 3 à 80 caractères ASCII visibles, qui
 * seul dit qu'une telle page est celle d'une session fermée, lu dans ses 300 premiers octets (sans lui, toute page HTML l'est).
 */
export type ConnectorSessionLogin = {
  readonly kind: "session_login"
  readonly loginPath: string
  readonly login: string
  readonly password: string
  readonly session: { readonly path: string; readonly pattern: string }
  readonly expiresIn?: { readonly path?: string; readonly default?: number }
  readonly closed?: ConnectorBodyCondition
  readonly closedPage?: string
  readonly in: "cookie"
}

/**
 * Un identifiant et un mot de passe échangés contre une session par le code de l'hôte (`host-runner.ts`), qui court aussi les
 * fonctions du connecteur : `login` et `password`, deux champs du compte. Réservé aux connecteurs que l'hôte déclare avec ce
 * code (`runners`).
 */
export type ConnectorHostSession = { readonly kind: "host_session"; readonly login: string; readonly password: string }
