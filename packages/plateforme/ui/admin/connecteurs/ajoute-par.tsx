// « Ajouté par … le … » sous le nom d'un connecteur d'équipe ou de l'organisation (écran Connecteurs, le détail) : le
// prénom de qui l'a ajouté et son avatar, celui de la liste des membres (ses initiales sans photo), « vous » pour qui
// regarde, « une personne qui n'est plus membre » sans avatar. Jamais l'email : seul le nom de l'annuaire est servi.
import type { AccountView } from "../../../schemas"
import { Avatar } from "../../ds/react/primitives"
import { dateLisible } from "../../format/dates"
import { prenomDe } from "./libelles-des-partages"

/**
 * Rien quand on ne sait pas qui l'a ajouté (`createdBy` nul) ni quand, ni pour un connecteur personnel, que son
 * propriétaire suffit à dire.
 */
export function AjoutePar({ compte, moi }: { compte: AccountView; moi: string }) {
  const date = dateLisible(compte.createdAt)
  const auteur = compte.createdBy
  if (compte.owner.kind === "user" || !auteur || !date) return null
  const soi = auteur.userId === moi
  // Partie de l'organisation, la personne n'a plus de nom dans l'annuaire : ni prénom ni avatar.
  const qui = soi ? "vous" : auteur.name ? prenomDe(auteur.name) : "une personne qui n'est plus membre"
  return (
    <span className="oto-caption inline-flex flex-wrap items-center gap-1">
      Ajouté par{" "}
      {auteur.name && <Avatar name={auteur.name} size="sm" self={soi} aria-hidden="true" />}
      {" "}
      {qui} le {date}
    </span>
  )
}
