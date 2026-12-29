/**
 * Les gestes d'un opérateur qui demandent les connecteurs de l'hôte (`@otomata_tech/oto_platform/operator`) : l'export d'une
 * organisation ou d'une personne (`administration-et-cellule.md` § Export et import d'une organisation), et les deux
 * suppressions qui révoquent chez le tiers avant d'effacer (`connecteurs-et-comptes.md` § Déconnecter et supprimer). Appelés par un
 * script de l'hôte qui déclare ses connecteurs (`registerConnectors`), porte la clé du coffre et leur passe
 * `revokingAuthorizations` ou `exportedSends` de `/server`, jamais par une requête. Ils prennent la connexion d'administration
 * (`admin-url.mjs`), que le serveur qui répond aux clients n'a pas, et que `/server` ne lit donc nulle part. Sans ce
 * module, la commande du paquet, qui ne connaît pas les connecteurs de l'hôte, ne pourrait qu'effacer, et une personne ne
 * recevrait pas ses envois.
 */
import { adminDbUrl } from './admin-url.mjs'
import { orgDeleteCommand } from './org-delete.mjs'
import { orgExportCommand } from './org-export.mjs'
import { personForgetCommand } from './person-forget.mjs'

/** L'adresse d'administration et les sorties, communes aux gestes. */
function connection({ print = (line) => console.log(line), printError = (line) => console.error(line) }) {
  const address = adminDbUrl({ flag: undefined, env: process.env })
  if ('problem' in address) throw new Error(address.problem)
  return { dbUrl: address.url, print, printError }
}

function operator({ authorizations, ...output }) {
  if (!authorizations) throw new Error('authorizations manquant : passer revokingAuthorizations, de @otomata_tech/oto_platform/server')
  return { ...connection(output), authorizations }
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

/**
 * `oto-platform org export`, avec les comptes hébergés de l'hôte : mêmes contrôles, même archive, même code de sortie. Celle
 * d'une personne (`privateSpace`) porte la liste de ses envois ; celle de l'organisation nomme ce qui n'y est pas.
 * @type {typeof import('./operator.mjs').exportOrganization}
 */
export async function exportOrganization({ hosted, org, withoutStorage = false, dryRun = false, print, printError, ...request }) {
  if (!hosted) throw new Error('hosted manquant : passer exportedSends, de @otomata_tech/oto_platform/server')
  return orgExportCommand({ ...connection({ print, printError }), hosted, withoutStorage, env: process.env, request: { ...request, slug: org, dryRun } })
}
