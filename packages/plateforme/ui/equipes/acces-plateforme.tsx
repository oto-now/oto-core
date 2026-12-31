// Les accès de l'équipe Oto, sous les membres pour qui administre (E05-S03, AC18 ; fiches D2 et D17) : les accès de l'équipe plateforme
// à l'organisation, datés, révocables par l'administrateur ; à côté, les membres ajoutés par le
// staff, qu'une révocation ne retire pas. Server Component, réutilisable par l'écran d'administration des accès
// (E08-S03) ; la révocation est un geste confirmé.
//
// Absent d'oto-frontend, qui n'a pas de rôle plateforme : écrit d'après H73 et la fiche D2, une ligne
// datée par accès, accordé comme révoqué ; depuis E05-S09 (partie d1), sur les classes du design system
// porté (tableau, badge d'état, lecture en échec), comme les tableaux voisins.
import type { PlatformAccessOverview, PlatformAccessView, StaffAddedMemberView } from "../../schemas"
import type { Resultat } from "../api/resultat"
import type { LienDeLHote } from "../arbre/navigateur-d-arbre"
import { ActionPlateforme } from "../components/action-plateforme"
import { Badge } from "../ds/react/primitives"
import { dateLisible } from "../format/dates"
import { ErreurDeLecture } from "../components/erreur-de-lecture"
import { motifDAcces, pluriel } from "./libelles"
import { TableauFixe } from "./tableau-fixe"

/** Le titre du tableau, qui reçoit le focus quand « Révoquer l'accès » part avec la relecture. */
const ANCRE_DES_ACCES = "acces-plateforme"
const TITRE_DES_AJOUTS = "acces-plateforme-ajouts"

type AccesPlateformeProps = {
  resultat: Resultat<PlatformAccessOverview>
  nomOrganisation: string
  /** Pour « Réessayer » : le lien de l'hôte et l'adresse de l'écran. */
  Lien: LienDeLHote
  ici: string
}

/** Qui porte l'accès : son nom, ou « Membre de l'équipe Oto » s'il n'est plus lisible. */
function porteur(acces: PlatformAccessView): string {
  return acces.name ?? "Membre de l'équipe Oto"
}

function par(nom: string | null): string {
  return nom ?? "un membre de l'équipe Oto"
}

/** Où en est l'accès : en cours, avec sa fin ou sans date de fin ; révoqué ; ou arrivé à son terme. */
function etatDe(acces: PlatformAccessView) {
  const fin = dateLisible(acces.expiresAt)
  if (acces.revokedAt) return `Révoqué le ${dateLisible(acces.revokedAt) ?? "?"} par ${par(acces.revokedByName)}`
  if (!acces.open) return `Terminé le ${fin ?? "?"}`
  return (
    <span key="etat" className="flex flex-col items-start">
      <Badge tone="ok">En cours</Badge>
      <span className="oto-caption">{fin ? `jusqu'au ${fin}` : "sans date de fin"}</span>
    </span>
  )
}

function cellulesDAcces(acces: PlatformAccessView, nomOrganisation: string, decide: boolean) {
  const motif = motifDAcces(acces.reason)
  return [
    <span key="personne" className="flex flex-col">
      <span>{porteur(acces)}</span>
      {acces.email && <span className="oto-caption">{acces.email}</span>}
    </span>,
    <span key="accord" className="flex flex-col">
      <span>{`accordé le ${dateLisible(acces.grantedAt) ?? "?"} par ${par(acces.grantedByName)}`}</span>
      {motif && <span className="oto-caption">{`Motif : ${motif}`}</span>}
    </span>,
    etatDe(acces),
    !acces.open ? null : (
      <ActionPlateforme
        libelle="Révoquer l'accès"
        nomAccessible={`Révoquer l'accès (${porteur(acces)})`}
        requete={{ methode: "POST", ressource: `platform-access/${acces.id}/revoke`, corps: {} }}
        confirmation={{
          question: `Révoquer l'accès de ${porteur(acces)} à ${nomOrganisation} ? Cette personne n'y entrera plus par cet accès.${decide ? " L'équipe Oto ne pourra plus s'en ouvrir depuis oto.now sans votre autorisation." : ""}`,
          libelleConfirmer: "Révoquer l'accès",
        }}
        ancre={ANCRE_DES_ACCES}
        taille="sm"
      />
    ),
  ]
}

function ajout(membre: StaffAddedMemberView): string {
  if (membre.via === "staff") return "de l'équipe Oto, actuelle ou passée"
  const quand = membre.joinedAt ? ` le ${dateLisible(membre.joinedAt) ?? "?"}` : ""
  return `invité par ${par(membre.invitedByName)}${quand}`
}

/** Fiche D17, option A : ce que révoquer un accès ne retire pas ; rien quand il n'y a personne. */
function AjoutesParLeStaff({ membres, nomOrganisation }: { membres: StaffAddedMemberView[]; nomOrganisation: string }) {
  if (membres.length === 0) return null
  return (
    <section aria-labelledby={TITRE_DES_AJOUTS} className="flex flex-col gap-2">
      <h2 id={TITRE_DES_AJOUTS} className="oto-label">
        Membres de l&apos;équipe Oto, ou invités par elle
      </h2>
      <p className="oto-caption">{`Pour qu'une personne n'entre plus dans ${nomOrganisation}, retirez-la des membres : son accès en cours se ferme aussi.`}</p>
      <ul className="oto-row-list" data-rules="">
        {membres.map((membre) => (
          <li key={membre.userId} className="oto-row">{`${membre.name} (${membre.email}) : ${ajout(membre)}`}</li>
        ))}
      </ul>
    </section>
  )
}

/** Après une révocation du client : ce qui est fermé, ce qui reste ouvert, et le geste qui autorise de nouveau. */
function Blocage({ block, enCours, decide }: { block: NonNullable<PlatformAccessOverview["block"]>; enCours: number; decide: boolean }) {
  const reste = enCours === 0 ? "Aucun accès n'est en cours." : `${pluriel(enCours, "accès est encore", "accès sont encore")} en cours : révoquez-${enCours > 1 ? "les" : "le"} pour y mettre fin.`
  return (
    <div className="flex flex-col items-start gap-2">
      <p>{`Depuis le ${dateLisible(block.since) ?? "?"}, l'équipe Oto ne peut plus s'ouvrir d'accès depuis oto.now sans votre autorisation. ${reste}`}</p>
      {decide && (
        <ActionPlateforme
          libelle="Autoriser de nouveau l'équipe Oto"
          nomAccessible="Autoriser de nouveau l'équipe Oto"
          requete={{ methode: "POST", ressource: "platform-access/allow", corps: {} }}
          confirmation={{ question: "Autoriser l'équipe Oto à s'ouvrir de nouveau des accès, de 7 jours et motivés ? Aucun ne s'ouvre maintenant.", libelleConfirmer: "Autoriser" }}
          ancre={ANCRE_DES_ACCES}
          taille="sm"
        />
      )}
    </div>
  )
}

export function AccesPlateforme({ resultat, nomOrganisation, Lien, ici }: AccesPlateformeProps) {
  if (resultat.error !== undefined) return <ErreurDeLecture message={resultat.error} href={ici} Lien={Lien} />
  const { accesses, addedByStaff, block, decides } = resultat.data
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <h2 id={ANCRE_DES_ACCES} tabIndex={-1} className="oto-label">
          {`Accès de l'équipe Oto à ${nomOrganisation}`}
        </h2>
        {block && <Blocage block={block} enCours={accesses.filter((acces) => acces.open).length} decide={decides} />}
        {accesses.length === 0 ? (
          <p>{`Aucun accès de l'équipe Oto n'a été accordé à ${nomOrganisation}.`}</p>
        ) : (
          <TableauFixe
            nommePar={ANCRE_DES_ACCES}
            etroit="cards"
            entetes={["Personne", "Accord", "État", "Action"]}
            lignes={accesses.map((acces) => ({ cle: acces.id, cellules: cellulesDAcces(acces, nomOrganisation, decides) }))}
          />
        )}
      </section>
      <AjoutesParLeStaff membres={addedByStaff} nomOrganisation={nomOrganisation} />
    </div>
  )
}
