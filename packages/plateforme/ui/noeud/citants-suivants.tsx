"use client"

// « Cité comme source par » au pied d'un contenu, quand le service n'a pas servi toutes les pages : les lignes servies comme
// dans les colonnes voisines (`voir-la-suite.tsx`), puis la suite lue tranche par tranche (`GET nodes/cited-by`), chaque
// tranche aussi longue que la première. Le bouton reste monté pendant la lecture et dit « Réessayer » après un échec ; le focus
// va à la première ligne ajoutée. Sans lui, les pages au-delà de la première tranche ne se lisent pas à l'écran.
import { useRef, useState } from "react"
import { flushSync } from "react-dom"
import type { NodeCitedByView } from "../../schemas/node-gestures"
import { appelerPlateforme } from "../api/client"
import { messageDErreur } from "../api/messages"
import { natureDuGenre } from "../arbre/depuis-l-arbre"
import { Button } from "../ds/react/primitives"
import { useHote } from "../hote/navigation"
import { ENCARTS, PIED } from "./libelles"
import { Ligne, type LigneLiee } from "./ligne-liee"
import type { NomsDesContextes } from "./sous-pages"

/** De quoi lire la suite : le chemin du contenu cité, et de quoi nommer et ouvrir chaque page lue. */
export type LectureDeLaSuite = { chemin: string; contextes: NomsDesContextes; prefixeDesPages: string }

/** `lignes` : celles déjà servies ; leur nombre est celui d'une tranche. */
type CitantsSuivantsProps = LectureDeLaSuite & { nom: string; lignes: readonly LigneLiee[]; total: number }

export function CitantsSuivants({ nom, lignes, total, chemin, contextes, prefixeDesPages }: CitantsSuivantsProps) {
  const { Lien } = useHote()
  const tranche = lignes.length
  const [ouverte, setOuverte] = useState(tranche <= PIED.montres)
  const [lu, setLu] = useState({ lignes, total, suivant: tranche })
  const [enCours, setEnCours] = useState(false)
  const [echec, setEchec] = useState("")
  const liste = useRef<HTMLUListElement>(null)
  const bouton = useRef<HTMLButtonElement>(null)

  const nonLues = lu.total - lu.suivant
  // Ce que le prochain clic montre : les lignes déjà servies, puis une tranche.
  const prochaines = ouverte ? Math.min(tranche, nonLues) : tranche - PIED.montres
  const ensuite = ouverte ? nonLues - prochaines : nonLues

  /** Ajoute des lignes ; le focus passe du bouton, resté ou parti, à la première, jamais s'il est allé ailleurs entre-temps. */
  function ajouter(changer: () => void) {
    const rang = liste.current?.querySelectorAll("a").length ?? 0
    const suivre = document.activeElement === document.body || document.activeElement === bouton.current
    flushSync(changer)
    const liens = liste.current?.querySelectorAll("a") ?? []
    if (suivre) liens[Math.min(rang, liens.length - 1)]?.focus()
  }

  async function lire() {
    if (enCours) return
    setEnCours(true)
    setEchec("")
    const parametres = new URLSearchParams({ path: chemin, continue_from: String(lu.suivant) })
    const reponse = await appelerPlateforme<NodeCitedByView>({ methode: "GET", ressource: `nodes/cited-by?${parametres}` })
    setEnCours(false)
    if (reponse.erreur) {
      setEchec(messageDErreur(reponse.erreur))
      return
    }
    const { pages, total: compte, continue_from: suivant = compte } = reponse.data
    // Une page ajoutée entre deux lectures décale les rangs : une ligne déjà montrée ne revient pas.
    const montres = new Set(lu.lignes.map((ligne) => ligne.chemin))
    const neuves = pages
      .filter((page) => !montres.has(page.path))
      .map((page): LigneLiee => ({ chemin: page.path, nom: contextes.get(page.path) ?? page.title, nature: natureDuGenre(page.kind), href: `${prefixeDesPages}${page.path}` }))
    ajouter(() => setLu({ lignes: [...lu.lignes, ...neuves], total: compte, suivant }))
  }

  return (
    <>
      <ul ref={liste} className="oto-node-foot-list" aria-label={nom}>
        {(ouverte ? lu.lignes : lu.lignes.slice(0, PIED.montres)).map((ligne) => (
          <Ligne key={ligne.chemin} ligne={ligne} Lien={Lien} />
        ))}
      </ul>
      {prochaines > 0 && (
        // Jamais `disabled` pendant la lecture : un bouton désactivé perd le focus ; un second clic se tait dans `lire`.
        <Button ref={bouton} variant="link" size="sm" aria-busy={enCours} onClick={() => (ouverte ? void lire() : ajouter(() => setOuverte(true)))}>
          {echec ? PIED.reessayer : PIED.voirLesAutres(prochaines)}
        </Button>
      )}
      {ensuite > 0 && <p className="oto-caption">{ENCARTS.autres(ensuite)}</p>}
      {/* Montées vides, remplies ensuite : une région n'annonce que ce qui change après son montage. */}
      <div>
        <p role="status" className="oto-caption">
          {enCours ? ENCARTS.chargement : ""}
        </p>
        <p role="alert" className="oto-caption">
          {echec}
        </p>
      </div>
    </>
  )
}
