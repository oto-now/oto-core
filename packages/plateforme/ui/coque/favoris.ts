"use client"

// Les favoris de la personne, partagés entre le rail, la palette et l'étoile de la page ouverte : frères chez l'hôte, ils
// se parlent par ce module, comme la page ouverte (`noeud-ouvert.ts`). Le rail y annonce ce que sert l'arbre ; un geste
// se montre avant la réponse, et se défait si elle le refuse. Sans lui, l'étoile et le rail diraient deux états.
import { useEffect, useState, useSyncExternalStore } from "react"
import { nodeFavoriteSchema } from "../../schemas"
import { appelerPlateforme } from "../api/client"
import { messageDErreur } from "../api/messages"
import { FAVORIS } from "./libelles"
import { relireLeRail } from "./use-arbre-du-rail"

/** Les chemins des favoris montrés, et ceux des lignes du rail : un contenu qui n'en a pas ne se garde pas. */
type Montres = { favoris: readonly string[]; lignes: ReadonlySet<string> }

let servis: readonly string[] | null = null
let retenus: readonly string[] = []
let lignes: ReadonlySet<string> = new Set()
let montres: Montres | null = null
/** Les gestes partis, sans réponse encore : l'état demandé, par chemin. */
const enVol = new Map<string, boolean>()
const abonnes = new Set<() => void>()

const avec = (chemins: readonly string[], chemin: string, favori: boolean) => (favori ? (chemins.includes(chemin) ? chemins : [...chemins, chemin]) : chemins.filter((un) => un !== chemin))

function annoncer() {
  montres = servis === null ? null : { favoris: [...enVol].reduce((chemins, [chemin, favori]) => avec(chemins, chemin, favori), retenus), lignes }
  for (const abonne of abonnes) abonne()
}

function abonner(abonne: () => void) {
  abonnes.add(abonne)
  return () => {
    abonnes.delete(abonne)
  }
}

/** Annonce les favoris que sert l'arbre du rail et ses lignes ; `undefined`, un hôte sans favoris : ni section, ni étoile. */
export function useAnnonceDesFavoris(servisParLArbre: readonly string[] | undefined, lignesDuRail: ReadonlySet<string>): void {
  useEffect(() => {
    lignes = lignesDuRail
    // Une relecture seule remplace ce que les gestes ont changé : un rendu sur les mêmes favoris servis les garde.
    if (servis !== (servisParLArbre ?? null)) {
      servis = servisParLArbre ?? null
      retenus = servis ?? []
    }
    annoncer()
  }, [servisParLArbre, lignesDuRail])
  useEffect(
    () => () => {
      servis = null
      annoncer()
    },
    [],
  )
}

/** Les favoris annoncés par le rail ; `null` au rendu serveur, et sans rail qui les serve. */
export function useFavoris(): Montres | null {
  return useSyncExternalStore(
    abonner,
    () => montres,
    () => null,
  )
}

export type GesteDeFavori = {
  /** Ajoute (`true`) ou retire un favori ; pendant qu'un geste du même contenu attend sa réponse, rien. */
  garder: (cible: { chemin: string; nom: string }, favori: boolean) => Promise<void>
  /** Le geste fait, pour une région de statut ; vide sinon. */
  annonce: string
  refus: string | null
}

export function useGesteDeFavori(): GesteDeFavori {
  const [annonce, setAnnonce] = useState("")
  const [refus, setRefus] = useState<string | null>(null)
  const garder: GesteDeFavori["garder"] = async ({ chemin, nom }, favori) => {
    const corps = nodeFavoriteSchema.safeParse({ path: chemin, favorite: favori })
    if (!corps.success || enVol.has(chemin)) return
    setRefus(null)
    setAnnonce("")
    enVol.set(chemin, favori)
    annoncer()
    const reponse = await appelerPlateforme<unknown>({ methode: "POST", ressource: "nodes/favorite", corps: corps.data })
    enVol.delete(chemin)
    if (reponse.erreur) setRefus(messageDErreur(reponse.erreur, FAVORIS.refus))
    else {
      retenus = avec(retenus, chemin, favori)
      setAnnonce(favori ? FAVORIS.ajoute(nom) : FAVORIS.retire(nom))
    }
    annoncer()
    relireLeRail()
  }
  return { garder, annonce, refus }
}
