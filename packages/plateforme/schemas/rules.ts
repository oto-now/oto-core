// Règles d'accès sur un nœud (E05-S03, H65, H66, fiche D4) : un schéma pour le formulaire (ui/),
// l'API (api/) et les services (server/). Les types de sortie sont ceux que rend `server/rules.ts`
// et que le panneau `ReglesDuNoeud` reçoit tels quels.
import * as z from "zod/v4"
import { nodePathSchema } from "./nodes"
import type { TeamGuest } from "./teams"

/** Les quatre niveaux, du plus bas au plus haut (H65 : 0 aucun … 3 gestion). */
export const ACCESS_LEVEL_NAMES = ["none", "read", "write", "manage"] as const

const accessLevelSchema = z.enum(ACCESS_LEVEL_NAMES)

export type AccessLevelName = z.infer<typeof accessLevelSchema>

/** Une règle vise une équipe ou une personne de l'organisation (H82). */
const ruleSubjectSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("team"), id: z.uuid() }),
  z.object({ kind: z.literal("user"), id: z.uuid() }),
])

export type RuleSubject = z.infer<typeof ruleSubjectSchema>

export const setNodeRuleSchema = z.object({
  path: nodePathSchema,
  subject: ruleSubjectSchema,
  level: accessLevelSchema,
})

export type NodeRulesView = {
  path: string
  title: string
  /**
   * Propriétaire effectif (H52) : l'équipe et ses responsables (`leadName` les joint par « , »,
   * `leadCount` les compte : E05-S13), l'organisation, ou la personne (`userId`, qu'aucune règle ne nomme sur son
   * propre Privé : `owner_subject`).
   */
  owner: { kind: "org" | "team" | "user"; teamId?: string; teamName?: string; leadName?: string; leadCount?: number; userId?: string; userName?: string }
  /** Niveau de l'appelant sur le nœud, calculé par le service (`nodeLevel`, E01-S07). */
  viewerLevel: 0 | 1 | 2 | 3
  /** Les règles des équipes et des personnes. */
  rules: { id: string; subject: { kind: "team" | "user"; id: string; name: string }; level: AccessLevelName }[]
  /**
   * L'accès général (ADR-014, AC-b13) : la règle de toute l'organisation sur le nœud, s'il en porte une ;
   * absent ou `null` : seulement les personnes ajoutées.
   */
  general?: { id: string; level: AccessLevelName } | null
  /**
   * Les membres de l'équipe propriétaire effective, chacun avec son niveau sur le nœud (`level`), celui qu'il aurait sans
   * sa règle nominative sur ce nœud (`inherited`) et cette règle (`ruleId`, `null` sans elle), par nom (1.4.12, droits
   * par personne) ; absent ou vide hors d'une équipe.
   */
  people?: { userId: string; name: string; lead: boolean; level: AccessLevelName; inherited: AccessLevelName; ruleId: string | null }[]
  /**
   * L'accès par défaut de l'équipe propriétaire effective, lu avec `people` : le niveau d'un membre sans règle qui le nomme
   * ni responsabilité (`level`), celui qu'il aurait sans la règle de l'équipe sur ce nœud (`inherited`) et cette règle
   * (`ruleId`) ; absent ou `null` hors d'une équipe.
   */
  team?: { teamId: string; level: AccessLevelName; inherited: AccessLevelName; ruleId: string | null } | null
  /**
   * L'accès de toute l'organisation, lu avec `people` : son niveau réel sur le nœud, règle d'un dossier au-dessus comprise
   * (`level`), et celui qu'il aurait sans la règle d'organisation du nœud même (`inherited`) ; absent ou `null` dans Privé.
   */
  organisation?: { level: AccessLevelName; inherited: AccessLevelName } | null
  /**
   * Les sujets qu'on peut ajouter, sur demande (`subjects`) : le nom de l'organisation, ses équipes et ses membres, lus avec
   * les règles ; « Droits de Tout le monde… » du rail les lit avec la racine, que la page d'un nœud lit à part.
   */
  subjects?: { organisation: string; teams: { id: string; name: string }[]; people: { id: string; name: string }[] }
  /**
   * Les invités de l'équipe dont le dossier porte ce nœud (le premier segment de son chemin), lus avec `people`, pour les
   * membres de cette équipe et les administrateurs seuls : chacun avec la règle du dossier (`TeamGuest`) et son niveau réel
   * sur ce nœud (`here`), une règle plus proche comprise ; absent ou `null` hors d'une équipe, ou pour un autre lecteur.
   */
  teamGuests?: { team: { id: string; slug: string; name: string; folder: string }; guests: (TeamGuest & { here: AccessLevelName })[] } | null
}

export type RuledNodeView = { path: string; title: string; rulesCount: number }

/**
 * Les niveaux d'un compte de connecteur, du plus bas au plus haut : ceux d'un nœud, plus `sensitive`, entre l'écriture
 * et la gestion, qu'exige une fonction sensible (`droits-d-acces.md` § Partage d'un compte de connecteur).
 */
export const ACCOUNT_LEVEL_NAMES = ["none", "read", "write", "sensitive", "manage"] as const

const accountLevelSchema = z.enum(ACCOUNT_LEVEL_NAMES)

export type AccountLevelName = z.infer<typeof accountLevelSchema>

/** Le sujet d'une règle sur un compte : une équipe, une personne, ou l'organisation entière (partage des comptes). */
const accountRuleSubjectSchema = z.discriminatedUnion("kind", [...ruleSubjectSchema.options, z.object({ kind: z.literal("org") })])

export type AccountRuleSubject = z.infer<typeof accountRuleSubjectSchema>

/**
 * Une règle sur un compte de connecteur (E08-S06, N10) : le compte, le sujet, le niveau de l'échelle des comptes ;
 * `confirm` : le rappel de l'hôte est montré (`needs_confirmation`, raison `sharing_notice`), et le partage demande une confirmation.
 */
export const setAccountRuleSchema = z.object({
  accountId: z.uuid(),
  subject: accountRuleSubjectSchema,
  level: accountLevelSchema,
  confirm: z.boolean().optional(),
})

const ORG_MANAGE_WARNING = {
  fr: "Chaque membre pourra partager ce compte avec d'autres et retirer leurs partages.",
  en: "Every member will be able to share this account with others and remove their shares.",
}

const OWNER_ONLY_ORG_MANAGE_WARNING = {
  fr: "Chaque membre pourra retirer les partages de ce compte ; seule la personne du compte pourra le partager.",
  en: "Every member will be able to remove the shares of this account; only its owner will be able to share it.",
}

/**
 * Ce qu'ouvre une règle qui donne la gestion d'un compte à toute l'organisation, `null` pour toute autre : l'écran
 * Connecteurs le dit avant d'envoyer, `admin_connector add_account_rule` dans sa réponse. N'exige rien, ne refuse rien.
 * `ownerOnlyShare` (`AccountView`) : le compte ne se partage que par sa personne, les autres n'en retirent que les partages.
 */
export function orgManageWarning(rule: { subject: AccountRuleSubject; level: AccountLevelName }, ownerOnlyShare?: boolean): typeof ORG_MANAGE_WARNING | null {
  if (rule.subject.kind !== "org" || rule.level !== "manage") return null
  return ownerOnlyShare ? OWNER_ONLY_ORG_MANAGE_WARNING : ORG_MANAGE_WARNING
}

/**
 * Une ligne du journal des partages d'un compte (`listAccountShareJournal`) : qui a posé (`set`, `previous` : le niveau
 * remplacé) ou retiré (`removed`, `level` : celui qui partait) quelle règle, vers qui, quand. `subject.name` nul : une
 * équipe supprimée ou une personne qui n'est plus membre ; `by` nul : un geste hors d'une session (outillage, import),
 * `by.name` nul : son auteur n'est plus membre.
 */
export type AccountShareEventView = {
  at: string
  action: "set" | "removed"
  subject: { kind: "team" | "user" | "org"; name: string | null }
  level: AccountLevelName
  previous: AccountLevelName | null
  by: { name: string | null } | null
}
