// Les sièges d'un connecteur tels qu'un administrateur les configure, et la règle qui dit s'il y a lieu de les montrer. Sans
// « use client » : l'écran, rendu par le serveur, appelle cette règle ; dans le module des gestes, elle ne s'appellerait pas.
import type { ConnectorSeats } from "../../../schemas"

/** Une personne de l'organisation, à qui attribuer un siège. */
export type PersonneDuSiege = { id: string; nom: string }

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

/** La personne qui regarde a-t-elle un siège ? `undefined` : ses sièges ne se configurent pas ici. */
export const aMonSiege = (administres: SiegesAdministres | undefined): boolean | undefined => administres?.sieges.seats.some(({ user }) => user.id === administres.moi)
