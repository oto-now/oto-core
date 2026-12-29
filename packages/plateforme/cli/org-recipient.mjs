/**
 * À qui se remet l'archive d'un export (`org-export.mjs`) : l'organisation, ou une seule personne pour son espace privé.
 * La clé qui ouvre l'une n'ouvre jamais l'autre : le journal d'administration garde les empreintes des clés employées,
 * sous-clés comprises, et une clé qui a déjà servi pour un autre destinataire est refusée.
 */
import { OrgExportRefusal, splitScopes } from './org-scope.mjs'

/** @typedef {import('postgres').Sql} Sql */

/**
 * La personne que désigne une adresse : celle d'un membre, ou celle sous laquelle une personne partie avait accepté son
 * invitation. Refusée si elle en désigne plusieurs, ou aucune qui ait un espace privé dans cette organisation.
 * @param {Sql} sql
 * @param {string} org
 * @param {string} email
 * @returns {Promise<string>}
 */
export async function privateOwner(sql, org, email) {
  const address = email.trim().toLowerCase()
  const people = await sql`
    select user_id as id from platform.members where org_id = ${org} and lower(email) = ${address}
    union
    select accepted_by from platform.invitations where org_id = ${org} and lower(email) = ${address} and accepted_by is not null`
  const { spaces } = await splitScopes(sql, org)
  if (people.length !== 1 || !spaces.get(people[0].id)?.nodes.length) {
    throw new OrgExportRefusal("--private-space : cette adresse ne désigne pas exactement un propriétaire d'espace privé de cette organisation")
  }
  return people[0].id
}

/**
 * Refuse une clé déjà employée pour un autre destinataire : une autre personne, ou une autre organisation (`person` nul,
 * l'archive de l'organisation). Une ligne purgée, ou vidée par `org delete`, ne sait plus rien de sa clé : l'opérateur
 * vérifie toujours l'empreinte avec le destinataire.
 * @param {Sql} sql
 * @param {string[]} keys  empreintes de la clé et de ses sous-clés
 * @param {{ org: string, person: string | null }} recipient
 */
export async function refuseReusedKey(sql, keys, { org, person }) {
  const [used] = await sql`
    select 1 from platform.admin_journal
     where method = 'cli' and tool = 'org' and op = 'export' and args -> 'cles' ?| ${keys}::text[]
       and (args ->> 'personne' is distinct from ${person}::text or (${person}::text is null and org_id is distinct from ${org})) limit 1`
  if (used) throw new OrgExportRefusal("--public-key : cette clé, ou une de ses sous-clés, a déjà servi pour un autre destinataire ; chaque personne et chaque organisation donne la sienne")
}
