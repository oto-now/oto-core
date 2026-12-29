/**
 * Les deux suppressions d'un opérateur qui révoquent chez le tiers avant d'effacer (`connecteurs-et-comptes.md` §
 * Déconnecter et supprimer) : une organisation, une personne (`@otomata_tech/oto_platform/operator`). Appelées par un
 * script de l'hôte qui déclare ses connecteurs (`registerConnectors`), porte la clé du coffre et leur passe
 * `revokingAuthorizations` de `/server`, jamais par une requête. Elles prennent la connexion d'administration
 * (`admin-url.mjs`), que le serveur qui répond aux clients n'a pas, et que `/server` ne lit donc nulle part. Sans ce
 * module, la commande du paquet, qui ne connaît pas les connecteurs de l'hôte, ne pourrait qu'effacer.
 */
import { adminDbUrl } from './admin-url.mjs'
import { orgDeleteCommand } from './org-delete.mjs'
import { personForgetCommand } from './person-forget.mjs'

/** L'adresse d'administration et les sorties, communes aux deux gestes. */
function operator({ authorizations, print = (line) => console.log(line), printError = (line) => console.error(line) }) {
  if (!authorizations) throw new Error('authorizations manquant : passer revokingAuthorizations, de @otomata_tech/oto_platform/server')
  const address = adminDbUrl({ flag: undefined, env: process.env })
  if ('problem' in address) throw new Error(address.problem)
  return { dbUrl: address.url, print, printError, authorizations }
}

/**
 * `oto-platform org delete`, en révoquant : mêmes contrôles, même compte rendu, même code de sortie (0 compté ou supprimé,
 * 1 refusé ou en échec). `by` : l'email d'un membre de l'équipe plateforme, exigé avec `yes`. Le stockage se lit dans
 * `PLATFORM_STORAGE_*`, ou `withoutStorage`.
 * @type {typeof import('./operator.mjs').deleteOrganization}
 */
export async function deleteOrganization({ org, by, withoutStorage = false, yes = false, acceptUnrevoked = false, ...output }) {
  return orgDeleteCommand({ ...operator(output), org, by, yes, withoutStorage, acceptUnrevoked, env: process.env })
}

/**
 * Oublie une personne (`platform.forget_user`), en révoquant d'abord les autorisations de ses comptes, dans toutes les
 * organisations. `by` : l'email d'un membre de l'équipe plateforme, exigé avec `yes`. Sans `yes`, compte et n'écrit rien. Ce que la base refuserait l'est avant toute révocation.
 * @type {typeof import('./operator.mjs').forgetPerson}
 */
export async function forgetPerson({ person, by, yes = false, acceptUnrevoked = false, ...output }) {
  return personForgetCommand({ ...operator(output), person, by, yes, acceptUnrevoked })
}
