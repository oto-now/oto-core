// La lecture d'un compte de l'organisation, sans décision ni secret : sa rangée (`accountRows`, colonnes listées), son
// propriétaire décrit (`accountOwner`) et le refus d'un geste sur le compte d'un membre parti (`departedAccountRefusal`).
// Module de base, que lisent `accounts.ts` et ses voisins comme `rules.ts` : il n'importe aucun service, pour ne fermer
// aucun cycle d'import avec le catalogue.
import type { Owner } from "../access"
import { declaredConnector } from "../catalog/connector-source"
import { PlatformError } from "../errors"
import type { Tx } from "../sql"

/** Propriétaire d'un compte, décrit comme le lit le modèle : « team Ventes », « organisation », « personal ». */
export type AccountOwner = Owner & { description: string }

/**
 * Un compte lu, et le nom de son équipe propriétaire (`team_name`, sous RLS : `null` quand elle ne se lit pas) ; ses
 * réglages en clair, les noms des champs posés de son secret et la date de la dernière saisie, jamais le secret.
 */
export type AccountRow = {
  id: string
  label: string
  connector: string
  mode: string
  status: string
  owner_kind: string
  owner_team_id: string | null
  owner_user_id: string | null
  team_name: string | null
  settings: Record<string, string>
  secret_fields: string[]
  secret_updated_at: string | null
  status_reason: string | null
  description: string | null
  /** `health -> 'mark'`, lu par `markOf`. */
  mark: unknown
  /** `health -> 'last_probe'`, lu par `lastProbeOf`. */
  last_probe: unknown
  /**
   * Compte personnel dont la personne n'est plus membre de l'organisation (`droits-d-acces.md` § Partage d'un compte
   * de connecteur) : il cesse de servir aux autres, rien n'est supprimé. Seul point qui dit qu'un propriétaire n'est
   * plus là : une pause, quand elle existera, s'y ajoutera.
   */
  owner_left: boolean
  /** La liaison du secret d'un compte d'un connecteur privé (`account-outdated.ts`) ; `null` : aucun secret, ou un connecteur de l'instance. */
  secret_origin: string | null
  /** L'accès qui ouvre le compte, pour un connecteur à plusieurs accès ; `null` pour un connecteur à un seul. */
  access: string | null
  /** Le niveau d'accès choisi au consentement (`levels.ts`, `accountLevelOf`) ; `null` : aucun gardé. */
  access_level: string | null
  /** L'application OAuth de l'organisation qui a connecté le compte (`org-application.ts`) ; `null` : celle de l'hôte, ou sans consentement. */
  application_id: string | null
  /** La date de création (ISO 8601, UTC). */
  created_at: string
  /** Qui l'a ajouté (`auth.uid()` de la session qui l'a inséré) ; `null` : inconnu, ou oublié par `forget_user`. */
  created_by: string | null
}

/**
 * Les comptes de l'organisation : ceux d'un connecteur, un seul par son identifiant, les comptes personnels d'une
 * personne, ou tous (un filtre absent, `null`, ne retient rien). Colonnes listées, jamais `secret_ciphertext`, que la
 * base n'accorde pas à `authenticated`.
 */
export function accountRows(sql: Tx, orgId: string, only: { connector?: string; id?: string; ownerUserId?: string } = {}) {
  return sql<AccountRow[]>`
    select a.id, a.label, a.connector, a.mode, a.status, a.owner_kind, a.owner_team_id, a.owner_user_id, t.name as team_name,
           a.settings, a.secret_fields, to_json(a.secret_updated_at) #>> '{}' as secret_updated_at, a.status_reason, a.description,
           a.health -> 'mark' as mark, a.health -> 'last_probe' as last_probe,
           a.owner_kind = 'user' and not exists (select 1 from platform.members m where m.org_id = a.org_id and m.user_id = a.owner_user_id) as owner_left,
           a.secret_origin, a.access, a.access_level, a.application_id, to_json(a.created_at) #>> '{}' as created_at, a.created_by
      from platform.accounts a left join platform.teams t on t.id = a.owner_team_id
     where a.org_id = ${orgId}
       and a.connector = coalesce(${only.connector ?? null}, a.connector)
       and a.id = coalesce(${only.id ?? null}::uuid, a.id)
       and (${only.ownerUserId ?? null}::uuid is null or (a.owner_kind = 'user' and a.owner_user_id = ${only.ownerUserId ?? null}::uuid))`
}

/** Le propriétaire d'une rangée, décrit (`AccountOwner`). */
export function accountOwner(row: AccountRow): AccountOwner {
  if (row.owner_kind === "team") {
    return { kind: "team", teamId: row.owner_team_id, userId: null, description: `team ${row.team_name ?? "?"}` }
  }
  if (row.owner_kind === "user") return { kind: "user", teamId: null, userId: row.owner_user_id, description: "personal" }
  return { kind: "org", teamId: null, userId: null, description: "organisation" }
}

/**
 * Le refus d'un geste sur le compte personnel d'une personne qui n'est plus membre de l'organisation (`owner_left`), quel
 * que soit le niveau de l'appelant : nul ne s'en sert ni ne le partage plus, son administrateur le supprime ou en retire
 * les partages (décidé par Alexis le 15/12/2026). `gesture` : le geste refusé, en tête de phrase (« Sharing »).
 */
export function departedAccountRefusal(gesture: string, label: string): PlatformError {
  return new PlatformError(
    "forbidden",
    `${gesture} « ${label} » is not possible: it is the personal account of a former member, which nobody uses any more. An administrator deletes it or removes its shares.`,
  )
}

/**
 * Le refus d'une règle d'accès sur un compte dont le connecteur déclare que ses comptes ne se partagent jamais
 * (`accountsNeverShared`, `droits-d-acces.md` § Compte jamais partagé) : `forbidden`, `details.reason` `never_shared`.
 */
export function neverSharedRefusal(account: { label: string; connector: string }): PlatformError {
  const tool = declaredConnector(account.connector)?.definition.label ?? account.connector
  return new PlatformError(
    "forbidden",
    `Account « ${account.label} » cannot be shared: accounts of ${tool} are personal, and only their owner uses them. No access rule can be set on it; each person connects their own account.`,
    { reason: "never_shared" },
  )
}
