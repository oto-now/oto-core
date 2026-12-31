/**
 * `oto-platform erasures send` et `erasures replay` sur la ligne de commande : leurs options, ce qu'elles exigent, leur aide,
 * et leur lancement (`index.mjs`, `usage.mjs`). Le geste lui-même : `erasures-send.mjs` et `erasures-replay.mjs`.
 */

/** Les options qu'`erasures replay` est seule à prendre, pour `parseArgs`. */
export const ERASURES_OPTIONS = /** @type {const} */ ({
  since: { type: 'string' },
  until: { type: 'string' },
  list: { type: 'string' },
  skip: { type: 'string', multiple: true },
  reviewed: { type: 'string', multiple: true },
  expect: { type: 'string' },
  confirm: { type: 'string', multiple: true },
})

/** Les options que chaque sous-commande admet. */
export const ERASURES_COMMANDS = {
  send: ['db-url'],
  replay: ['db-url', 'since', 'until', 'list', 'skip', 'reviewed', 'by', 'yes', 'expect', 'confirm', 'without-storage', 'accept-unrevoked'],
}

/** Ce qui manque à la ligne de commande, ou `null`. @param {string} subcommand @param {Record<string, unknown>} values */
export function erasuresProblem(subcommand, values) {
  if (subcommand === 'replay' && (!values.since || !values.until)) return '« erasures replay » attend --since <AAAA-MM-JJ> et --until <instant de la perte>'
  if (values.yes && (!values.by || !values.expect)) return '« erasures replay --yes » attend --by <email> et --expect <empreinte>'
  return null
}

/** Lance la sous-commande, chargée à la demande : le pilote Postgres et le client du stockage ne servent qu'ici. @param {any} options */
export async function runErasures(options) {
  const { dbUrl, since, until, skip, reviewed, by, expect, confirm } = options
  const shared = { dbUrl, env: process.env, print: (line) => console.log(line), printError: (line) => console.error(line) }
  if (options.subcommand === 'send') return (await import('./erasures-send.mjs')).erasuresSendCommand(shared)
  const { erasuresReplayCommand } = await import('./erasures-replay.mjs')
  return erasuresReplayCommand({
    ...shared, since, until, origin: options.list, skip, reviewed, by, expect, confirm,
    yes: options.yes === true, withoutStorage: options['without-storage'] === true, acceptUnrevoked: options['accept-unrevoked'] === true,
  })
}

/** L'aide des deux sous-commandes, dans l'usage de la commande. */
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
    --db-url  adresse de la base sans mot de passe (Adresse de la base, ci-dessus)

  erasures replay [--db-url <url>] --since <AAAA-MM-JJ> --until <instant> [--list <id>] [--skip <clé ou motif> …]
                  [--reviewed <n°> …] [--without-storage] [--accept-unrevoked] [--yes --by <email> --expect <empreinte> [--confirm <nom> …]]
    Après la restauration d'une sauvegarde, service arrêté, migrations appliquées : refait les effacements et
    les retraits d'accès du stockage que la base restaurée ne connaît pas. Sans --yes, dit chacun, n'écrit
    rien et rend une empreinte. Ce qui ne se refait pas seul (règles d'accès, contenus déplacés ou passés à une
    personne ou à une équipe, équipes supprimées, secrets et applications OAuth
    saisis de nouveau, ouvertures de connecteurs changées, autorisations à révoquer chez un tiers, noms
    d'origine oubliés, entrée sans invitation, second facteur exigé ou levé), ou laisse un doute dans la base
    restaurée, est nommé avec son numéro,
    à revoir à la main : il le reste, code 1 avec --yes, jusqu'à ce que la base soit dans l'état voulu ou que
    --reviewed l'acquitte ; levé en route par un autre geste, le doute se règle au passage suivant. Gardez le
    service fermé d'ici là. Une ligne née après l'effacement est laissée ;
    relancée, la commande ne refait rien deux fois. Un geste refusé est nommé,
    n'arrête pas les autres et reste à refaire (code 1). Un objet mal formé, mal signé, d'une autre liste ou
    postérieur à la perte arrête tout (code 1). Mêmes variables que erasures send (et
    PLATFORM_ERASURES_SIGNING_KEY_PREVIOUS, l'ancien secret de signature s'il a changé), avec une clé qui lit et
    liste les versions ; celles du stockage des fichiers si une organisation est à supprimer.
    --db-url           adresse de la base sans mot de passe (Adresse de la base, ci-dessus)
    --since            jour de la sauvegarde restaurée (UTC)
    --until            instant de la perte, avec son fuseau (2027-01-31T08:30Z) : rien de postérieur ne compte
    --list             liste à rejouer, si la sauvegarde est d'avant la migration qui a créé la sienne
    --skip             clé d'un objet à écarter, une fois regardé, ou motif qui écarte tous les siens : unsigned
                       (non signés ou illisibles, comptés), late (signés, mais postérieurs à la perte, nommés un à
                       un à juger à la main) ; répétable, inscrit au journal admin, retenu aux passages suivants
                       pour le même --until
    --reviewed         numéro d'une ligne à revoir, regardée et laissée ainsi ; répétable, inscrit au journal admin
    --without-storage  hôte sans stockage de fichiers, comme pour org delete
    --accept-unrevoked supprime une organisation ou une personne dont des comptes tiennent une autorisation chez un
                       tiers, sans la révoquer, comme pour org delete ; sans elle, la ligne est refusée
    --yes              refait (sans lui, rien n'est écrit)
    --by               email d'un membre de l'équipe plateforme (platform_staff), au nom de qui refaire
    --expect           l'empreinte de l'essai à blanc relu ; rien n'est refait si elle a changé
    --confirm          nom court de chaque organisation, adresse de chaque personne à supprimer (son identifiant si la base
                       n'a pas d'adresse), lus dans l'essai à blanc ; répétable`
