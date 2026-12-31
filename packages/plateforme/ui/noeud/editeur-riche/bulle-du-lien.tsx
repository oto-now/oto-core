"use client"

// Les liens d'un texte dans l'éditeur riche (décision de JB du 18/12/2026, qui remplace la bulle ouverte au clic) :
// - un clic sur un lien l'ouvre (`liens.ts`, `clicSurUnLien`) : une adresse web dans un nouvel onglet, une page d'oto
//   dans l'onglet, comme le lecteur ;
// - le survol d'un lien montre au-dessus de lui une barre, « Copier » (l'adresse, confirmée un instant) et « Modifier » ;
//   elle reste quand le pointeur passe du lien à la barre, et se ferme peu après qu'il en sort ; le curseur posé dans un
//   lien la montre aussi, pour le clavier ; au doigt, un toucher sur un lien la montre, avec « Ouvrir », au lieu de l'ouvrir ;
// - « Modifier », ⌘K ou Alt+Entrée le curseur dans un lien, ouvre la bulle d'édition (`edition-du-lien.tsx`) : le texte
//   et l'adresse (le texte et la page cherchée d'une page citée), « Retirer ». ⌘K sans sélection, hors d'un lien, l'ouvre
//   pour en insérer un.
// Une bulle se ferme sur un appui hors d'elle ; Échap la ferme sans rien enregistrer, le curseur rendu au lien.
import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react"
import { Copy } from "@phosphor-icons/react/dist/csr/Copy"
import { PencilSimple } from "@phosphor-icons/react/dist/csr/PencilSimple"
import { ArrowSquareOut } from "@phosphor-icons/react/dist/csr/ArrowSquareOut"
import type { Editor } from "@tiptap/core"
import { copierLeTexte } from "../../components/presse-papiers"
import { Icon, type Glyphe } from "../../ds/react/icon"
import { EditionDuLien, etendue, useAppuiDehors, type Cible } from "./edition-du-lien"
import { EDITEUR_RICHE } from "./libelles"
import { lienAuCurseur, lienAutour, type LienAuCurseur } from "./liens"

/** Le délai avant que la barre ne se ferme quand le pointeur la quitte : le temps d'aller du lien à la barre. */
const DELAI_DE_FERMETURE_MS = 300
/** Le temps de lire « Copié ». */
const DUREE_DE_COPIE_MS = 1_500

const auDoigt = () => typeof window !== "undefined" && window.matchMedia("(hover: none)").matches

/** L'adresse qu'ouvre ou copie un lien : l'adresse web, ou l'adresse entière de la page citée. */
function adresseDe(lien: LienAuCurseur, prefixe: string): string {
  return lien.genre === "web" ? lien.href : new URL(`${prefixe}${String(lien.noeud.attrs.chemin)}`, window.location.href).href
}

/** Le lien sous un élément `a` du document, relu dans l'état. */
function lienDeLElement(editor: Editor, ancre: HTMLAnchorElement): LienAuCurseur | null {
  const position = editor.view.posAtDOM(ancre, 0)
  const noeud = editor.state.doc.nodeAt(position)
  if (noeud?.type.name === "lienDePage") return { genre: "page", position, noeud }
  const lien = lienAutour(editor.state, position + 1)
  const href: unknown = lien?.marque.attrs.href
  return lien && typeof href === "string" ? { genre: "web", de: lien.de, a: lien.a, href, texte: lien.texte } : null
}

type BulleProps = {
  editor: Editor
  prefixe: string
  /** ⌘K sans sélection : la bulle d'édition s'ouvre, sur le lien du curseur ou pour en insérer un. */
  ecrireRef: MutableRefObject<(() => void) | null>
}

export function BulleDuLien({ editor, prefixe, ecrireRef }: BulleProps) {
  const [survole, setSurvole] = useState<LienAuCurseur | null>(null)
  const [auCurseur, setAuCurseur] = useState<LienAuCurseur | null>(null)
  const [edition, setEdition] = useState<{ cible: Cible } | null>(null)
  const fermeture = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [, rafraichir] = useState(0)

  // Le lien du curseur, quand le document a le focus : la barre, pour le clavier et pour le doigt.
  useEffect(() => {
    const suivre = () => {
      setAuCurseur(editor.view.hasFocus() ? lienAuCurseur(editor.state) : null)
      rafraichir((un) => un + 1)
    }
    suivre()
    const evenements = ["selectionUpdate", "transaction", "focus", "blur"] as const
    for (const evenement of evenements) editor.on(evenement, suivre)
    window.addEventListener("scroll", suivre, true)
    return () => {
      for (const evenement of evenements) editor.off(evenement, suivre)
      window.removeEventListener("scroll", suivre, true)
    }
  }, [editor])

  // Le survol d'un lien du texte (pas d'un lien dans un bloc composé) ; la sortie ferme après un court délai.
  useEffect(() => {
    const racine = editor.view.dom
    const ancreSous = (cible: EventTarget | null) => {
      const ancre = cible instanceof Element ? cible.closest("a[href]") : null
      return ancre instanceof HTMLAnchorElement && racine.contains(ancre) && !ancre.closest(".oto-editeur-atome") ? ancre : null
    }
    const entree = (evenement: MouseEvent) => {
      const ancre = ancreSous(evenement.target)
      if (!ancre || auDoigt()) return
      clearTimeout(fermeture.current)
      setSurvole(lienDeLElement(editor, ancre))
    }
    const sortie = (evenement: MouseEvent) => {
      if (!ancreSous(evenement.target)) return
      clearTimeout(fermeture.current)
      fermeture.current = setTimeout(() => setSurvole(null), DELAI_DE_FERMETURE_MS)
    }
    racine.addEventListener("mouseover", entree)
    racine.addEventListener("mouseout", sortie)
    return () => {
      racine.removeEventListener("mouseover", entree)
      racine.removeEventListener("mouseout", sortie)
      clearTimeout(fermeture.current)
    }
  }, [editor])

  useEffect(() => {
    ecrireRef.current = () => {
      setSurvole(null)
      setEdition({ cible: lienAuCurseur(editor.state) })
    }
    return () => {
      ecrireRef.current = null
    }
  }, [editor, ecrireRef])

  if (edition) return <EditionDuLien editor={editor} cible={edition.cible} fermer={() => setEdition(null)} />
  const lien = survole ?? auCurseur
  if (!lien) return null
  return (
    <BarreDuLien
      editor={editor}
      lien={lien}
      ouvrirParLeDoigt={auDoigt()}
      prefixe={prefixe}
      garder={() => clearTimeout(fermeture.current)}
      lacher={() => {
        clearTimeout(fermeture.current)
        fermeture.current = setTimeout(() => setSurvole(null), DELAI_DE_FERMETURE_MS)
      }}
      fermer={() => setSurvole(null)}
      modifier={() => {
        setSurvole(null)
        setEdition({ cible: lien })
      }}
    />
  )
}

type BarreProps = { editor: Editor; lien: LienAuCurseur; ouvrirParLeDoigt: boolean; prefixe: string; garder: () => void; lacher: () => void; fermer: () => void; modifier: () => void }

function BoutonDeLaBarre({ glyphe, libelle, onClick }: { glyphe: Glyphe; libelle: ReactNode; onClick: () => void }) {
  return (
    <button type="button" className="oto-editeur-menu-bouton" onClick={onClick}>
      <Icon as={glyphe} size="xs" />
      <span>{libelle}</span>
    </button>
  )
}

/** La barre d'un lien, au-dessus de lui : « Copier », « Modifier », et « Ouvrir » au doigt. */
function BarreDuLien({ editor, lien, ouvrirParLeDoigt, prefixe, garder, lacher, fermer, modifier }: BarreProps) {
  const barre = useRef<HTMLDivElement>(null)
  const [copie, setCopie] = useState(false)
  useAppuiDehors(barre, true, fermer)
  useEffect(() => {
    if (!copie) return
    const minuteur = setTimeout(() => setCopie(false), DUREE_DE_COPIE_MS)
    return () => clearTimeout(minuteur)
  }, [copie])
  // Au-dessus du début du lien : un lien coupé sur deux lignes a un cadre de la largeur de la colonne.
  const debut = editor.view.coordsAtPos(etendue(lien).from, 1)
  const adresse = adresseDe(lien, prefixe)
  return (
    <div
      ref={barre}
      role="toolbar"
      aria-label={EDITEUR_RICHE.bulleDuLien}
      className="oto-pop oto-editeur-barre-du-lien"
      style={{ top: debut.top - 6, left: Math.min(Math.max(debut.left, 8), window.innerWidth - 260) }}
      title={adresse}
      onMouseEnter={garder}
      onMouseLeave={lacher}
      onMouseDown={(evenement) => evenement.preventDefault()}
      onKeyDown={(evenement) => {
        if (evenement.key !== "Escape") return
        fermer()
        editor.view.focus()
      }}
    >
      {ouvrirParLeDoigt && (
        <BoutonDeLaBarre
          glyphe={ArrowSquareOut}
          libelle={EDITEUR_RICHE.ouvrir}
          onClick={() => (lien.genre === "web" ? window.open(adresse, "_blank", "noopener,noreferrer") : window.location.assign(adresse))}
        />
      )}
      <BoutonDeLaBarre glyphe={Copy} libelle={copie ? EDITEUR_RICHE.copie : EDITEUR_RICHE.copier} onClick={() => void copierLeTexte(adresse).then(setCopie)} />
      <BoutonDeLaBarre glyphe={PencilSimple} libelle={EDITEUR_RICHE.modifier} onClick={modifier} />
    </div>
  )
}
