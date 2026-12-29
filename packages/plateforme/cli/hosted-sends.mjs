/**
 * Les comptes hébergés dans un export (`administration-et-cellule.md` § Export et import d'une organisation) : la liste
 * des envois que reçoit une personne, et ce que chaque notice en dit. La règle de lecture est celle de l'écran et vit au
 * serveur (`server/connectors/exported-sends.ts`), qui connaît les connecteurs de l'hôte et la clé du coffre ; la commande
 * seule ne les a pas : elle refuse l'archive d'une personne que cela concerne, plutôt que d'en rendre une incomplète.
 */
import { OrgExportRefusal } from './org-scope.mjs'

/** @typedef {import('./hosted-sends.mjs').HostedConnector} HostedConnector */

/** Ce que l'opérateur lit quand la commande seule exporte une organisation que ces comptes concernent. */
export const HOSTED_UNKNOWN =
  "  comptes hébergés : cette commande ne connaît pas les connecteurs de l'hôte, la notice ne les nomme pas ; exportOrganization (/operator) le fait"

/**
 * Un envoi, ou un compte relié chez un tiers, dans l'organisation ou, avec `person`, de cette personne.
 * @type {typeof import('./hosted-sends.mjs').holdsHosted}
 */
export async function holdsHosted(sql, { org, person }) {
  const [row] = await sql`
    select exists (select 1 from platform.connector_sends s where s.org_id = ${org} and (${person}::uuid is null or ${person}::uuid in (s.user_id, s.holder_user_id)))
        or exists (select 1 from platform.accounts a where a.org_id = ${org} and a.linked_id is not null and (${person}::uuid is null or a.owner_user_id = ${person}::uuid)) as held`
  return row.held
}

/** @type {typeof import('./hosted-sends.mjs').sendsOf} */
export async function sendsOf(sql, hosted, who) {
  if (hosted) return hosted.read(sql, who)
  if (await holdsHosted(sql, who)) {
    throw new OrgExportRefusal("cette personne a des envois ou un compte hébergé, que cette commande ne sait pas lire : passer par exportOrganization (/operator), dans un processus qui déclare les connecteurs de l'hôte")
  }
  return null
}

/** « A », « A ou B », « A, B ou C ». */
const either = (/** @type {readonly HostedConnector[]} */ connectors) => {
  const labels = connectors.map(({ label }) => label)
  return labels.length < 2 ? labels.join('') : `${labels.slice(0, -1).join(', ')} ou ${labels.at(-1)}`
}

/** @type {typeof import('./hosted-sends.mjs').personSendsNote} */
export function personSendsNote(connectors, contact) {
  // Des envois restés d'un connecteur que l'hôte n'ouvre plus : la liste est là, sans le nommer.
  const names = either(connectors.filter(({ listed }) => listed)) || 'reliés'
  return `Cette archive contient la liste des envois faits depuis 90 jours avec vos comptes ${names}, par votre assistant ou par celui d’une personne à qui vous les avez partagés, et de ceux que votre assistant a faits avec un compte partagé avec vous : date, compte, action, résultat, destinataire et, si ce n’est pas vous, auteur, sans le texte des messages. Elle ne contient pas les accords que vous avez donnés avant de relier un compte : pour en recevoir une copie, écrivez à ${contact}.`
}

/** @type {typeof import('./hosted-sends.mjs').unreadableNote} */
export function unreadableNote(unreadable) {
  return `Cet export est incomplet : ${unreadable} envoi(s) de la liste n’ont pas leur destinataire, que nous n’avons pas pu lire. Ils portent « destinataire_illisible ».`
}

/** @type {typeof import('./hosted-sends.mjs').organisationHostedNote} */
export function organisationHostedNote(connectors) {
  if (connectors.length === 0) return null
  const sends = connectors.some(({ listed }) => listed) ? ', et la liste de leurs envois,' : ''
  return `Les accords donnés par vos membres avant de relier un compte ${either(connectors)}${sends} ne sont pas dans cette archive : chaque personne peut demander les siens.`
}
