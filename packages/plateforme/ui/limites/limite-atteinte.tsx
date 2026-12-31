// Une capacité de l'organisation atteinte ou dépassée (E12-S02, ADR-022 § 7) : à la place du geste qu'elle ferme, un
// encart qui dit la limite en clair, et ce qu'on peut faire : pour un administrateur, voir les offres de l'hôte ; pour
// les autres, s'adresser à un administrateur. Rien n'est retiré au-delà d'une limite : seul l'ajout est bloqué. Les
// phrases servent aussi le refus du service (`api/messages.ts`) : l'écran et le refus disent la même limite. Server
// Component : aucune fonction n'y est posée, le lien est une adresse. Sans lui, un geste refusé ne se saurait qu'après l'envoi.
import { Gauge } from "@phosphor-icons/react/dist/ssr/Gauge"
import type { LimitState } from "../../schemas"
import { Icon } from "../ds/react/icon"
import { Alert } from "../ds/react/primitives"

/**
 * Les limites comptées que disent les écrans (`orgLimitsSchema`) ; `host_seats_max` : les sièges d'un service ;
 * `accounts_per_owner_max` : les connecteurs d'un outil pour un propriétaire.
 */
export type NomDeLimite = "members_max" | "teams_max" | "host_seats_max" | "accounts_per_owner_max"

/** Par limite : le nom au singulier et au pluriel, puis « inclus » accordé au plafond, au singulier et au pluriel. */
const MOTS: Record<NomDeLimite, [string, string, string, string]> = {
  members_max: ["membre", "membres", "inclus", "inclus"],
  teams_max: ["équipe", "équipes", "incluse", "incluses"],
  host_seats_max: ["siège", "sièges", "inclus", "inclus"],
  accounts_per_owner_max: ["connecteur", "connecteurs", "inclus", "inclus"],
}

/** Au singulier jusqu'à 1 (« 0 équipe », « 1 membre ») ; `rang` 0 : le nom, 2 : « inclus ». */
const mot = (nom: NomDeLimite, nombre: number, rang: 0 | 2 = 0) => MOTS[nom][rang + (nombre > 1 ? 1 : 0)]

const FERMEE = "La création d'équipes n'est pas ouverte pour cette organisation."
/** Ce qui compte, quand le nom ne le dit pas : les invitations en attente (`members_max`) ; l'outil et le propriétaire, désactivés exclus. */
const SUITES: Partial<Record<NomDeLimite, string>> = {
  members_max: ", invitations en attente comprises",
  accounts_per_owner_max: ", pour un même outil et un même propriétaire, désactivés non compris",
}
const suite = (nom: NomDeLimite) => SUITES[nom] ?? ""

/** Les sièges d'un service tous attribués : la désignation d'une personne de plus est refusée. */
const SIEGES_ATTRIBUES = (max: number) =>
  max === 0 ? "Ce service n'a aucun siège dans l'offre de cette organisation." : `Tous les sièges de ce service sont attribués (${max}).`

/** Le refus du service dit en français, de sa limite et de son plafond ; `null` si le refus ne les porte pas. */
export function phraseDeLimite(nom: unknown, max: unknown): string | null {
  if ((nom !== "members_max" && nom !== "teams_max" && nom !== "host_seats_max") || typeof max !== "number") return null
  if (nom === "host_seats_max") return SIEGES_ATTRIBUES(max)
  if (nom === "teams_max" && max === 0) return FERMEE
  return `L'organisation est limitée à ${max} ${mot(nom, max)}${suite(nom)}.`
}

/** « 13 membres sur 2 inclus dans votre offre, invitations en attente comprises. », le compte face au plafond. */
export function limiteAtteinte(nom: NomDeLimite, etat: LimitState): string {
  if (nom === "teams_max" && etat.max === 0) return FERMEE
  return `${etat.used} ${mot(nom, etat.used)} sur ${etat.max} ${mot(nom, etat.max, 2)} dans votre offre${suite(nom)}.`
}

/** Le lien de l'hôte, qui apprend quelle limite relever : `<raiseUrl>?capacity=<nom>`. */
export function lienDeLimite(lien: string, nom: NomDeLimite): string {
  return `${lien}${lien.includes("?") ? "&" : "?"}capacity=${nom}`
}

const TITRES: Record<NomDeLimite, string> = { members_max: "Limite de membres", teams_max: "Limite d'équipes", host_seats_max: "Limite de sièges", accounts_per_owner_max: "Limite de connecteurs" }

type LimiteAtteinteProps = {
  nom: NomDeLimite
  etat: LimitState
  /** Qui lit : un administrateur voit les offres, les autres apprennent à qui s'adresser. */
  administrateur: boolean
  /** Où voir les offres (`raiseUrl` de l'hôte) ; `null` : pas de bouton. */
  lien: string | null
}

export function LimiteAtteinte({ nom, etat, administrateur, lien }: LimiteAtteinteProps) {
  const fermee = nom === "teams_max" && etat.max === 0
  const depassee = etat.used > etat.max
  const titre = fermee ? FERMEE : `${TITRES[nom]} ${depassee ? "dépassée" : "atteinte"}`
  const voir = administrateur && lien
  const phrases = [
    fermee ? null : limiteAtteinte(nom, etat),
    depassee && !fermee ? "Rien n'est retiré : seul l'ajout est bloqué." : null,
    administrateur ? null : "Pour en ajouter, adressez-vous à un administrateur de l'organisation.",
  ].filter(Boolean)
  return (
    // Une information posée, pas une annonce : `role="none"`, comme les autres encarts d'information des écrans.
    <Alert
      role="none"
      tone="review"
      icon={<Icon as={Gauge} size="sm" />}
      title={titre}
      actions={
        voir ? (
          <a href={lienDeLimite(lien, nom)} className="oto-btn" data-variant="primary" data-size="sm">
            Voir les offres
          </a>
        ) : undefined
      }
    >
      {phrases.length > 0 ? phrases.join(" ") : undefined}
    </Alert>
  )
}
