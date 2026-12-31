// Le texte à accepter avant de brancher un connecteur (`connecteurs-et-comptes.md` § Texte à accepter) : ce que la page de
// connexion en montre, et l'accord qu'elle renvoie, que lisent les saisies de `connectors.ts`.
import * as z from "zod/v4"
import type { AccountLevelName } from "./rules"

/** Les langues du texte de l'hôte (`agreement`). */
const agreementLocaleSchema = z.enum(["fr", "en"])
export type AgreementLocale = z.infer<typeof agreementLocaleSchema>

/** La version d'un texte : celle de l'hôte (40), `+` et l'empreinte SHA-256. */
const AGREEMENT_VERSION_MAX = 105

/** L'accord de la personne au texte d'un connecteur : la version qu'elle a lue, telle que l'écran l'a reçue, la langue où il s'est affiché, et les cases qu'elle a cochées, par leur `id`. */
export const agreementAcceptanceSchema = z
  .object({ version: z.string().min(1).max(AGREEMENT_VERSION_MAX), locale: agreementLocaleSchema, checks: z.array(z.string().max(40)).max(10) })
  .strict()
export type AgreementAcceptance = z.input<typeof agreementAcceptanceSchema>

/**
 * Ce que l'hôte ajoute au texte (`agreementDetails`), dans la langue de ses écrans. Pour un connecteur à consentement : ce qui
 * est lu, ce qui est modifié (`null` : rien), pourquoi, à qui les données vont, et la politique de confidentialité. Pour un
 * connecteur à compte rattaché : une note, au-dessus des cases.
 */
export type ConsentDetails = { reads: string; changes: string | null; purpose: string; recipients: string; privacyUrl: string }
export type LinkedAccountDetails = { note: string }
export type AgreementDetails = ConsentDetails | LinkedAccountDetails

/**
 * Le texte à accepter avant un branchement, dans la langue de la personne ; `locale` : la langue de ces mots, que l'accord
 * renvoie ; `terms` : l'adresse des conditions du service, que `text` cite, et son domaine, montré à côté ; absent quand le
 * service n'en a pas.
 */
export type AgreementView = {
  version: string
  locale: AgreementLocale
  title: string
  text: string
  checks: { id: string; label: string }[]
  button: string
  terms?: { url: string; domain: string }
  details?: AgreementDetails
}

/** Un partage en place d'un compte rattaché, que sa personne confirme à part : le compte, à qui (`name` nul : l'organisation, ou qui n'est plus membre), à quel niveau. */
export type AgreementShare = { account: string; subject: "org" | "team" | "user"; name: string | null; level: AccountLevelName }

/**
 * Ce que la page de connexion fait accepter avant son geste ; vide : rien. `connected` : un compte de la personne tient déjà,
 * et l'accord se donne sans rien rebrancher (`POST hosted-link/terms`) ; `shares` : ses partages en place, à confirmer à part.
 */
export type ConnectionTerms = { terms?: AgreementView; connected?: true; shares?: AgreementShare[] }
