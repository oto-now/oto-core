"use client"

// Les sièges d'un service payé par l'application (écran Connecteurs, `connecteurs-et-comptes.md` § Sièges désignés) :
// pour qui administre l'organisation, l'équipe plateforme sous accès en cours comprise, là où le connecteur se configure
// (sa fiche d'ajout et son détail), et en îlot sur l'écran pour un connecteur qui n'a plus de fiche d'ajout : le plafond, les sièges attribués, les comptes
// connectés, puis les désignations dans leur ordre (qui, depuis quand, au-delà du plafond ou non, compte connecté ou
// non). L'administrateur attribue un siège à un membre (`POST admin/connector-seats/<connecteur>`, `{ userId }`) et en
// retire un (`DELETE admin/connector-seats/<connecteur>/<personne>`), après une question qui dit le compte désactivé avec
// lui ; `assignConnectorSeat` et `removeConnectorSeat` décident le droit et le plafond. Un plafond illisible (`null`) ou
// nul (0), ou un connecteur qui n'est pas actif dans l'organisation (désactivé, ou jamais adopté) mais garde des
// désignations, ne laisse que la liste et le retrait. Un membre lit seulement s'il a un siège. Sans ce module, les sièges ne se désigneraient que par l'API.
import { useState } from "react"
import type { ConnectorSeat, ConnectorSeats, OrgConnectorSeats } from "../../../schemas"
import { appelerPlateforme } from "../../api/client"
import { messageDErreur } from "../../api/messages"
import { ActionPlateforme } from "../../components/action-plateforme"
import { Avatar, Button } from "../../ds/react/primitives"
import { Row, RowList } from "../../ds/react/row-list"
import { pluriel } from "../../equipes/libelles"
import { dateLisible } from "../../format/dates"
import { useRafraichir } from "../../hote/rafraichir"
import { ChampDAjoutDAcces, type Candidat } from "../../noeud/champ-d-ajout-d-acces"
import { Ilot } from "../ilot"
import { REFUS_DES_SIEGES } from "./refus-des-connecteurs"
import { Section } from "./section-du-detail"

/** Une personne de l'organisation, à qui attribuer un siège. */
export type PersonneDuSiege = { id: string; nom: string }

const MOTS_DU_CHAMP = { ajouter: "Attribuer un siège à un membre", rienTrouve: "Aucun membre de ce nom." }

/** « 2 sièges attribués sur 3 · 1 compte connecté » : l'en-tête de l'îlot ; sans « sur » quand le plafond n'a pas été lu. */
export function compteDesSieges({ max, used, linked }: Pick<ConnectorSeats, "max" | "used" | "linked">): string {
  const attribues = `${pluriel(used, "siège attribué", "sièges attribués")}${max === null ? "" : ` sur ${max}`}`
  return `${attribues} · ${pluriel(linked, "compte connecté", "comptes connectés")}`
}

/** L'état d'une désignation hors des `max` premières : elle ne branche aucun compte. */
function auDelaDuPlafond(max: number): string {
  if (max === 0) return "L'offre n'ouvre aucun siège : ne peut pas se connecter"
  if (max === 1) return "Au-delà de l'unique siège : ne peut pas se connecter"
  return `Au-delà des ${max} sièges : ne peut pas se connecter`
}

/** La ligne fine d'une désignation : depuis quand, par qui quand l'annuaire le nomme. */
function depuis(siege: ConnectorSeat): string {
  const date = dateLisible(siege.assignedAt)
  const par = siege.assignedBy?.name ? ` par ${siege.assignedBy.name}` : ""
  return `Depuis le ${date ?? "?"}${par}`
}

/** La question du retrait : le compte connecté de la personne part avec son siège. */
function questionDuRetrait(siege: ConnectorSeat, outil: string): string {
  const suite = siege.linked
    ? `Son compte ${outil} connecté sera désactivé, et cette personne ne pourra le reconnecter sans un nouveau siège.`
    : `Cette personne ne pourra plus connecter de compte ${outil}.`
  return `Retirer le siège de ${siege.user.name} ? ${suite}`
}

type LigneProps = { siege: ConnectorSeat; rang: number; max: number | null; connecteur: string; outil: string; ancre: string }

/** Une désignation : la personne, depuis quand, son état (au-delà du plafond s'il est lu, compte connecté) et « Retirer ». */
function LigneDeSiege({ siege, rang, max, connecteur, outil, ancre }: LigneProps) {
  const auDela = max !== null && rang >= max
  const etat = auDela ? auDelaDuPlafond(max) : siege.linked ? "Compte connecté" : "Pas encore connecté"
  return (
    <Row
      lead={<Avatar name={siege.user.name} size="sm" aria-hidden="true" />}
      end={
        <ActionPlateforme
          libelle="Retirer"
          nomAccessible={`Retirer le siège de ${siege.user.name}`}
          requete={{ methode: "DELETE", ressource: `admin/connector-seats/${encodeURIComponent(connecteur)}/${encodeURIComponent(siege.user.id)}` }}
          confirmation={{ question: questionDuRetrait(siege, outil), libelleConfirmer: "Retirer le siège" }}
          ancre={ancre}
          messages={REFUS_DES_SIEGES}
          taille="sm"
        />
      }
    >
      <span className="ms-2 flex min-w-0 flex-1 flex-col">
        <span className="truncate">{siege.user.name}</span>
        <span className="oto-caption">
          {depuis(siege)} · <span className="oto-etat" data-state={auDela ? "review" : siege.linked ? "ok" : undefined}>{etat}</span>
        </span>
      </span>
    </Row>
  )
}

/** Les sièges d'un connecteur tels qu'un administrateur les configure. */
export type SiegesAdministres = {
  connecteur: string
  /** Le nom lisible de l'outil. */
  outil: string
  /** Le plafond de l'hôte (`null` : illisible) et les sièges, tels que les lit un administrateur. */
  sieges: ConnectorSeats
  /** Le connecteur est actif dans l'organisation ; sinon, il ne reste que ses désignations à retirer. */
  actif: boolean
  /** Le connecteur a été adopté dans l'organisation, actif ou désactivé depuis ; sinon, ses sièges ont été désignés d'avance. */
  adopte: boolean
  /** Les membres de l'organisation : ceux qui n'ont pas de siège sont proposés. */
  personnes: readonly PersonneDuSiege[]
  /** Qui regarde : « M'attribuer un siège » tant qu'il n'en a pas. */
  moi: string
}

/** Il y a quelque chose à attribuer ou à retirer : ni un plafond à 0 ni un connecteur inactif sans désignation. */
export const siegesAMontrer = ({ sieges, actif }: Pick<SiegesAdministres, "sieges" | "actif">): boolean => sieges.used > 0 || (actif && sieges.max !== 0)

/**
 * Les gestes et la liste des sièges d'un connecteur. Un connecteur désactivé ou jamais adopté, un plafond illisible ou à 0
 * n'offrent pas d'attribution : la liste et le retrait restent.
 */
function CorpsDesSieges({ connecteur, outil, sieges, actif, adopte, personnes, moi }: SiegesAdministres) {
  const { max } = sieges
  const rafraichir = useRafraichir()
  const [enCours, setEnCours] = useState(false)
  const [erreur, setErreur] = useState("")
  const ancre = `sieges-${connecteur}`
  const designees = new Set(sieges.seats.map((siege) => siege.user.id))
  const candidats: Candidat[] = personnes.filter((personne) => !designees.has(personne.id)).map(({ id, nom }) => ({ kind: "user", id, nom }))

  const moiSansSiege = candidats.find((candidat) => candidat.id === moi)

  async function attribuer(candidat: Candidat): Promise<boolean> {
    setEnCours(true)
    setErreur("")
    const reponse = await appelerPlateforme({ methode: "POST", ressource: `admin/connector-seats/${encodeURIComponent(connecteur)}`, corps: { userId: candidat.id } })
    setEnCours(false)
    if (reponse.erreur) {
      setErreur(messageDErreur(reponse.erreur, REFUS_DES_SIEGES))
      return false
    }
    rafraichir()
    return true
  }

  return (
      <div className="flex flex-col gap-3">
        <p className="oto-caption">
          Seules les personnes qui ont un siège peuvent connecter leur compte {outil}, dans l&apos;ordre de leur attribution, jusqu&apos;au plafond de
          l&apos;offre. Retirer un siège désactive le compte qui va avec.
        </p>
        {!adopte ? (
          <p role="status" className="oto-caption">
            {outil} n&apos;a pas encore été adopté par l&apos;organisation : vous pouvez consulter et retirer les sièges désignés d&apos;avance, pas en
            attribuer.
          </p>
        ) : !actif ? (
          <p role="status" className="oto-caption">
            {outil} n&apos;est plus actif dans l&apos;organisation : vous pouvez consulter et retirer les sièges, pas en attribuer.
          </p>
        ) : max === null ? (
          <p role="status" className="oto-caption">
            Le plafond de l&apos;offre n&apos;a pas pu être lu : vous pouvez consulter et retirer les sièges, pas en attribuer. Réessayez plus tard.
          </p>
        ) : max === 0 ? (
          <p className="oto-caption">L&apos;offre n&apos;ouvre plus aucun siège : retirez ceux qui restent.</p>
        ) : (
          <>
            {sieges.used >= max && <p className="oto-caption">Tous les sièges sont attribués : retirez-en un pour en attribuer un autre.</p>}
            {moiSansSiege && sieges.used < max && (
              <div>
                <Button type="button" variant="secondary" size="sm" disabled={enCours} onClick={() => void attribuer(moiSansSiege)}>
                  M&apos;attribuer un siège
                </Button>
              </div>
            )}
            <ChampDAjoutDAcces candidats={candidats} ajouter={attribuer} enCours={enCours} mots={MOTS_DU_CHAMP} />
          </>
        )}
        {erreur && (
          <p role="alert" className="oto-caption">
            {erreur}
          </p>
        )}
        <RowList aria-label={`Les sièges ${outil}`} className="flex flex-col gap-1" empty={<p className="oto-caption">Aucun siège attribué pour l&apos;instant.</p>}>
          {sieges.seats.map((siege, rang) => (
            <LigneDeSiege key={siege.user.id} siege={siege} rang={rang} max={max} connecteur={connecteur} outil={outil} ancre={ancre} />
          ))}
        </RowList>
      </div>
  )
}

/** Dans la fiche d'ajout et le détail d'un connecteur, avec les autres réglages de ce connecteur. */
export function SectionDesSieges(props: SiegesAdministres) {
  return (
    <Section titre={`Sièges ${props.outil}`} id={`sieges-${props.connecteur}`}>
      <p className="oto-caption">{compteDesSieges(props.sieges)}</p>
      <CorpsDesSieges {...props} />
    </Section>
  )
}

/** En îlot sur l'écran, pour un connecteur que la fenêtre d'ajout n'offre pas : ses sièges restent à portée. */
export function SiegesDuConnecteur(props: SiegesAdministres) {
  return (
    <Ilot id={`sieges-${props.connecteur}`} titre={`Sièges ${props.outil}`} compte={compteDesSieges(props.sieges)}>
      <CorpsDesSieges {...props} />
    </Ilot>
  )
}

/** Ce qu'un membre lit de ses sièges : pour chaque service dont l'offre ouvre des sièges (le service l'a filtré), s'il en a un. */
export function MesSieges({ sieges }: { sieges: readonly (OrgConnectorSeats & { outil: string })[] }) {
  return (
    <Ilot id="mes-sieges" titre="Vos sièges">
      <ul className="flex flex-col gap-1 text-sm text-ink">
        {sieges.map(({ connector, outil, held }) => (
          <li key={connector}>{held ? `Un siège ${outil} vous est attribué.` : `${outil} : aucun siège ne vous est attribué. Demandez-en un à un administrateur.`}</li>
        ))}
      </ul>
    </Ilot>
  )
}
