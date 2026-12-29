"use client"

// L'arbre que montre le rail, tenu à jour sans recharger la page (E11-S20). Le layout de l'hôte le sert au premier
// rendu et à chaque relecture de la page, mais Next ne rejoue pas un layout à la navigation client : le rail relit
// alors son arbre seul, par `GET /api/platform/nodes/tree` (le service du layout, sous la session), quand l'adresse
// change, au retour sur l'onglet ou la fenêtre (5 s au moins après la relecture précédente, HN-E11S20-2), et à chaque
// relecture de la page (`useRafraichir`, qui suit chaque geste, HN-E11S20-1). L'arbre montré reste pendant la
// lecture et sur un échec (HN-E11S20-3) ; une relecture demandée pendant qu'une autre est en vol en fait suivre une
// seule (HN-E11S20-4). Les équipes de l'organisation et celles de la personne se relisent avec l'arbre
// (`include=teams`) : sans elles, une équipe rejointe ou créée après l'ouverture de la page restait rangée avec les
// équipes d'avant (« Partagé avec vous », « Tout le monde ») jusqu'au rechargement.
import { useCallback, useEffect, useRef, useState } from "react"
import { appelerPlateforme } from "../api/client"
import type { EquipeDeLArbre } from "../arbre/types"
import type { DonneesDuRail } from "./types"

type ArbreDuRail = DonneesDuRail["arbre"]
type ArbreLu = NonNullable<ArbreDuRail["data"]>
/** Ce que le layout sert au rail et que ses relectures remplacent : l'arbre, les équipes et celles de la personne. */
type LectureDuRail = Pick<DonneesDuRail, "arbre" | "equipes" | "equipesDeLaPersonne">
type Relu = Omit<ArbreLu, "favorites"> & { favorites?: unknown; teams?: unknown; memberOf?: unknown }

/** L'événement de la fenêtre qui demande au rail de relire son arbre : les gestes sont montés hors du rail (la page). */
const RELIRE_LE_RAIL = "oto:relire-le-rail"
/** Le délai minimal entre deux relectures dues au retour sur l'onglet ou la fenêtre (AC-4). */
const DELAI_DE_RETOUR_MS = 5_000
/** Les échecs d'affilée à partir desquels le rail dit, discrètement, que son arbre n'est plus actualisé (AC-6). */
const ECHECS_DITS = 3

/** Demande au rail monté de relire son arbre ; sans rail monté, rien ne part. */
export function relireLeRail(): void {
  window.dispatchEvent(new Event(RELIRE_LE_RAIL))
}

/** Écoute chaque relecture du rail (après chaque geste) : le panneau d'une équipe s'y relit ; rend le retrait de l'écoute. */
export function surRelectureDuRail(relire: () => void): () => void {
  window.addEventListener(RELIRE_LE_RAIL, relire)
  return () => window.removeEventListener(RELIRE_LE_RAIL, relire)
}

/** Une réponse qui a la forme de l'arbre servi par le layout ; toute autre compte comme un échec. */
function estUnArbre(data: unknown): data is Relu {
  return typeof data === "object" && data !== null && "tree" in data && Array.isArray(data.tree) && "truncated" in data && typeof data.truncated === "boolean"
}

const estUneListe = <T>(valeur: unknown, element: (un: unknown) => un is T): valeur is T[] => Array.isArray(valeur) && valeur.every(element)
const estUneEquipe = (un: unknown): un is Required<EquipeDeLArbre> =>
  typeof un === "object" && un !== null && "slug" in un && typeof un.slug === "string" && "name" in un && typeof un.name === "string" && "folder" in un && typeof un.folder === "string"
const estUnSlug = (un: unknown): un is string => typeof un === "string"

async function lireLArbre(): Promise<Relu | null> {
  const lu = await appelerPlateforme<unknown>({ methode: "GET", ressource: "nodes/tree?include=teams" })
  return lu.erreur === undefined && estUnArbre(lu.data) ? lu.data : null
}

/**
 * Ce qu'une relecture réussie remplace : l'arbre, et les équipes quand la réponse les porte. Les équipes de la personne
 * ne se relisent que si l'hôte les a servies : sans elles, le rail d'avant, à toute relecture.
 */
function apresRelecture(avant: LectureDuRail, relu: Relu): LectureDuRail {
  const favoris = estUneListe(relu.favorites, estUnSlug) ? relu.favorites : avant.arbre.data?.favorites
  return {
    arbre: { data: { tree: relu.tree, truncated: relu.truncated, ...(favoris ? { favorites: favoris } : {}) } },
    equipes: estUneListe(relu.teams, estUneEquipe) ? { data: relu.teams.map(({ slug, name, folder }) => ({ slug, name, folder })) } : avant.equipes,
    equipesDeLaPersonne: avant.equipesDeLaPersonne !== undefined && estUneListe(relu.memberOf, estUnSlug) ? relu.memberOf : avant.equipesDeLaPersonne,
  }
}

type Etat = { servi: LectureDuRail; lu: LectureDuRail; echecs: number }

/** L'état quand le layout sert autre chose : chaque valeur qu'il sert de nouveau remplace la relue, les autres restent. */
function nouveauService(etat: Etat, servi: LectureDuRail): Etat {
  const garde = <K extends keyof LectureDuRail>(cle: K): LectureDuRail[K] => (etat.servi[cle] === servi[cle] ? etat.lu[cle] : servi[cle])
  const lu = { arbre: garde("arbre"), equipes: garde("equipes"), equipesDeLaPersonne: garde("equipesDeLaPersonne") }
  return { servi, lu, echecs: etat.servi.arbre === servi.arbre ? etat.echecs : 0 }
}

/**
 * L'arbre du rail et ses équipes : ce que sert le layout (`servi`) au départ, puis chaque valeur qu'il sert de nouveau
 * (AC-8), et entre-temps ce que rend chaque relecture réussie. `enPanne` : trois relectures d'affilée en échec.
 */
export function useArbreDuRail(servi: LectureDuRail, chemin: string): LectureDuRail & { enPanne: boolean } {
  const [etat, setEtat] = useState<Etat>({ servi, lu: servi, echecs: 0 })
  if (etat.servi.arbre !== servi.arbre || etat.servi.equipes !== servi.equipes || etat.servi.equipesDeLaPersonne !== servi.equipesDeLaPersonne) {
    setEtat(nouveauService(etat, servi))
  }
  // `derniere` : le départ de la dernière relecture, ou le montage ; lu par le seul retour sur l'onglet.
  const suivi = useRef({ enVol: false, encore: false, derniere: 0 })

  const relire = useCallback(async function relireUneFois(): Promise<void> {
    const lecture = suivi.current
    if (lecture.enVol) {
      lecture.encore = true
      return
    }
    lecture.enVol = true
    lecture.derniere = Date.now()
    const relu = await lireLArbre()
    lecture.enVol = false
    setEtat((avant) => (relu ? { ...avant, lu: apresRelecture(avant.lu, relu), echecs: 0 } : { ...avant, echecs: avant.echecs + 1 }))
    if (!lecture.encore) return
    lecture.encore = false
    await relireUneFois()
  }, [])

  // Une navigation client : le layout n'est pas rejoué (AC-3). Le premier rendu ne relit pas, l'arbre vient d'être servi.
  const cheminVu = useRef(chemin)
  useEffect(() => {
    if (cheminVu.current === chemin) return
    cheminVu.current = chemin
    void relire()
  }, [chemin, relire])

  useEffect(() => {
    suivi.current.derniere = Date.now()
    const auRetour = () => {
      if (document.visibilityState !== "visible" || Date.now() - suivi.current.derniere < DELAI_DE_RETOUR_MS) return
      void relire()
    }
    const surDemande = () => void relire()
    document.addEventListener("visibilitychange", auRetour)
    window.addEventListener("focus", auRetour)
    window.addEventListener(RELIRE_LE_RAIL, surDemande)
    return () => {
      document.removeEventListener("visibilitychange", auRetour)
      window.removeEventListener("focus", auRetour)
      window.removeEventListener(RELIRE_LE_RAIL, surDemande)
    }
  }, [relire])

  return { ...etat.lu, enPanne: etat.echecs >= ECHECS_DITS }
}
