"use client"

// Les listes que la frappe ouvre dans l'éditeur riche (étape 3) : le choix d'un bloc après « / », les contenus à citer
// après « @ » ou `[[`, sous le curseur. Elles reprennent les listes de l'éditeur actuel (`ListeDesChoix`, `ListeACiter`)
// et leur recherche (`useRechercheDeContenus`) ; tant qu'une liste est ouverte, elle prend ↑, ↓, Entrée, Tab et Échap,
// et le document la désigne (`aria-activedescendant`). Échap la ferme jusqu'à la saisie suivante.
import { useEffect, useId, useLayoutEffect, useState } from "react"
import type { Editor } from "@tiptap/core"
import type { SearchMatch } from "../../../schemas/search"
import { useRechercheDeContenus } from "../../api/use-recherche-de-contenus"
import { ListeDesChoix, type ChoixDeBarre } from "../editeur/choix-de-bloc"
import { idDOption, ListeACiter } from "../editeur/citer"
import { useCheminDeLaFile } from "../editeur/file-d-operations"
import type { GestesDeLaVue } from "./extensions-de-la-vue"
import type { FichiersEtCadres } from "./fichiers-et-cadres"
import { choisir, choixDeLaBarre, citer, saisieAuCurseur, type Saisie } from "./saisies"

const cleDe = (saisie: Saisie) => `${saisie.genre}:${saisie.de}`

type ListesProps = { editor: Editor; clavierRef: GestesDeLaVue["clavier"]; fichiers: FichiersEtCadres }

export function ListesDeSaisie({ editor, clavierRef, fichiers }: ListesProps) {
  const id = useId()
  const chemin = useCheminDeLaFile()
  const recherche = useRechercheDeContenus()
  const [saisie, setSaisie] = useState<Saisie | null>(null)
  const [fermee, setFermee] = useState<string | null>(null)
  const [actif, setActif] = useState(0)
  const ouverte = saisie !== null && cleDe(saisie) !== fermee ? saisie : null

  useEffect(() => {
    const suivre = () => {
      const lue = editor.view.hasFocus() ? saisieAuCurseur(editor.state) : null
      setSaisie((avant) => (avant?.genre === lue?.genre && avant?.de === lue?.de && avant?.a === lue?.a && avant?.requete === lue?.requete ? avant : lue))
      // Une saisie finie (rien au curseur) : la prochaine s'ouvre, même à la même place.
      if (!lue) setFermee(null)
    }
    const evenements = ["selectionUpdate", "transaction", "focus", "blur"] as const
    for (const evenement of evenements) editor.on(evenement, suivre)
    return () => {
      for (const evenement of evenements) editor.off(evenement, suivre)
    }
  }, [editor])

  // Une saisie qui change remet l'option active à la première, et relance la recherche d'une citation.
  // « / » ouvert : l'état du stockage se lit, pour proposer Image et Fichier.
  const barreOuverte = ouverte?.genre === "bloc"
  const { connaitreLeStockage } = fichiers
  useEffect(() => {
    if (barreOuverte) connaitreLeStockage()
  }, [barreOuverte, connaitreLeStockage])
  const requete = ouverte?.genre === "citation" ? ouverte.requete : null
  const { chercher, recents } = recherche
  const [suivie, setSuivie] = useState({ requete, chemin })
  if (suivie.requete !== requete || suivie.chemin !== chemin) {
    setSuivie({ requete, chemin })
    setActif(0)
  }
  useEffect(() => {
    if (requete === null) chercher("")
    else if (requete === "") recents(chemin)
    else chercher(requete)
    // `chercher` et `recents` changent à chaque rendu du crochet : seule la requête relance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requete, chemin])

  const choix: readonly ChoixDeBarre[] = ouverte?.genre === "bloc" ? choixDeLaBarre(ouverte.requete, fichiers.stockageActif) : []
  const trouves: readonly SearchMatch[] = ouverte?.genre === "citation" && "trouves" in recherche.resultat ? recherche.resultat.trouves : []
  const options = ouverte?.genre === "bloc" ? choix.length : trouves.length
  const rang = Math.min(actif, Math.max(options - 1, 0))

  const prendre = (un: ChoixDeBarre) => {
    if (!ouverte) return
    if (un === "image" || un === "fichier" || un === "integration") {
      // Le Texte se vide de « /… », et le fichier ou le cadre se joint après lui (D116).
      const rang = editor.state.doc.resolve(ouverte.de).index(0)
      editor.view.dispatch(editor.state.tr.delete(ouverte.de, ouverte.a))
      if (un === "integration") fichiers.ouvrirLeCadre({ rang, remplacer: false })
      else fichiers.joindre(un, { rang, remplacer: false })
      return
    }
    editor.view.dispatch(choisir(editor.state, ouverte, un))
    editor.view.focus()
  }
  const citerLe = (trouve: SearchMatch) => {
    if (!ouverte) return
    editor.view.dispatch(citer(editor.state, ouverte, trouve))
    editor.view.focus()
  }

  // Le clavier de la liste ouverte, lu par la vue avant ses raccourcis ; le document désigne l'option active.
  useLayoutEffect(() => {
    clavierRef.current = (evenement) => {
      if (!ouverte) return false
      if (evenement.key === "Escape") {
        setFermee(cleDe(ouverte))
        return true
      }
      if (options === 0) return false
      if (evenement.key === "ArrowDown" || evenement.key === "ArrowUp") {
        setActif((un) => (un + (evenement.key === "ArrowDown" ? 1 : options - 1)) % options)
        return true
      }
      if (evenement.key !== "Enter" && evenement.key !== "Tab") return false
      if (ouverte.genre === "bloc") prendre(choix[rang])
      else citerLe(trouves[rang])
      return true
    }
    const racine = editor.view.dom
    if (ouverte && options > 0) {
      racine.setAttribute("aria-controls", id)
      racine.setAttribute("aria-activedescendant", idDOption(id, rang))
    } else {
      racine.removeAttribute("aria-controls")
      racine.removeAttribute("aria-activedescendant")
    }
  })
  useEffect(
    () => () => {
      clavierRef.current = null
    },
    [clavierRef],
  )

  if (!ouverte) return null
  const coin = editor.view.coordsAtPos(ouverte.de)
  return (
    <div className="oto-editeur-saisie" style={{ top: coin.bottom + 4, left: coin.left }}>
      {ouverte.genre === "bloc" ? (
        <ListeDesChoix id={id} retenus={choix} actif={rang} prendre={prendre} />
      ) : (
        <ListeACiter id={id} resultat={recherche.resultat} actif={rang} choisir={citerLe} />
      )}
    </div>
  )
}
