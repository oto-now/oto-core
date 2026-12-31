/**
 * `oto-platform erasures send` sur la ligne de commande : ses options, son aide et son lancement (`index.mjs`, `usage.mjs`).
 * Le geste lui-même : `erasures-send.mjs`.
 */

/** Les options que chaque sous-commande admet. */
export const ERASURES_COMMANDS = {
  send: ['db-url'],
}

/** Lance la sous-commande, chargée à la demande : le pilote Postgres et le client du stockage ne servent qu'ici. @param {any} options */
export async function runErasures(options) {
  const { erasuresSendCommand } = await import('./erasures-send.mjs')
  return erasuresSendCommand({ dbUrl: options.dbUrl, env: process.env, print: (line) => console.log(line), printError: (line) => console.error(line) })
}

/** L'aide de la sous-commande, dans l'usage de la commande. */
export const ERASURES_USAGE = `  erasures send [--db-url <url>]
    Dépose hors de la base, un objet chacun, les effacements et les retraits d'accès que la base tient en
    attente (nature, identifiants techniques, date ; ni nom ni contenu). À lancer toutes les quelques
    minutes par la tâche planifiée de l'hôte. Le stockage, un bucket à part de celui des fichiers, se lit
    dans PLATFORM_ERASURES_ENDPOINT, _BUCKET, _REGION, _ACCESS_KEY_ID et _SECRET_ACCESS_KEY, exigées ; la clé
    n'a besoin que du droit d'écrire. Chaque objet est signé avec PLATFORM_ERASURES_SIGNING_KEY, un autre
    secret, exigé aussi. Dans une base copiée ou restaurée, rien n'est déposé (code 1).
    Un stockage qui refuse : code 1, ce qui attend est compté et repris à la passe suivante. Une ligne
    reste 120 jours en base, déposée ou non : le stockage doit garder ses objets plus longtemps que la plus
    vieille sauvegarde, et moins de 120 jours.
    --db-url  adresse de la base sans mot de passe (Adresse de la base, ci-dessus)`
