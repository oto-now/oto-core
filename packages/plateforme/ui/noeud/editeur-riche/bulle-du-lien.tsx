"use client"

// Les liens d'un texte dans l'éditeur riche (décision de JB du 18/12/2026, qui remplace la bulle ouverte au clic) :
// - un clic sur un lien l'ouvre (`liens.ts`, `clicSurUnLien`) : une adresse web dans un nouvel onglet, une page d'oto
//   dans l'onglet, comme le lecteur ;
// - le survol d'un lien montre au-dessus de lui une barre, « Copier » (l'adresse, confirmée un instant) et « Modifier » ;
//   elle reste quand le pointeur passe du lien à la barre, et se ferme peu après qu'il en sort ; le curseur posé dans un
//   lien la montre aussi, pour le clavier ; au doigt, un toucher sur un lien la montre, avec « Ouvrir », au lieu de l'ouvrir ;
// - « Modifier », ou ⌘K le curseur dans un lien, ouvre la bulle d'édition : le texte et l'adresse (le titre et le chemin
//   d'une page citée), « Retirer ». ⌘K sans sélection, hors d'un lien, l'ouvre pour en insérer un.
// Une bulle se ferme sur un appui hors d'elle : la bulle d'édition y enregistre ce qui est valide, comme Entrée, et
// abandonne le reste ; Échap la ferme sans rien enregistrer, le curseur rendu au lien. Une adresse web n'est écrite que
// si `en-ligne.ts` la relit telle quelle (`adresseSure`, `security-patterns.md § XSS Prevention`).
import { useEffect, useId, useRef, useState, type FormEvent, type MutableRefObject, type ReactNode } from "react"
import { Copy } from "@phosphor-icons/react/dist/csr/Copy"
import { PencilSimple } from "@phosphor-icons/react/dist/csr/PencilSimple"
import { ArrowSquareOut } from "@phosphor-icons/react/dist/csr/ArrowSquareOut"
import { posToDOMRect, type Editor } from "@tiptap/core"
import { NodeSelection, TextSelection } from "@tiptap/pm/state"
import { copierLeTexte } from "../../components/presse-papiers"
import { Icon, type Glyphe } from "../../ds/react/icon"
import { titreDuLien } from "../en-ligne"
import { EDITEUR_RICHE } from "./libelles"
import { lienAuCurseur, lienAutour, remplacerLeLien, type LienAuCurseur } from "./liens"
import { adresseSure } from "./schema"

/** Le délai avant que la barre ne se ferme quand le pointeur la quitte : le temps d'aller du lien à la barre. */
const DELAI_DE_FERMETURE_MS = 300
/** Le temps de lire « Copié ». */
const DUREE_DE_COPIE_MS = 1_500

type Saisie = { texte: string; adresse: string; refus: string | null }

/** Le lien visé par une bulle : un lien du texte, ou `null` pour un lien à insérer à la sélection. */
type Cible = LienAuCurseur | null

const auDoigt = () => typeof window !== "undefined" && window.matchMedia("(hover: none)").matches

/** L'étendue d'un lien dans le document. */
const etendue = (lien: LienAuCurseur) => (lien.genre === "web" ? { from: lien.de, to: lien.a } : { from: lien.position, to: lien.position + lien.noeud.nodeSize })

/** L'adresse qu'ouvre ou copie un lien : l'adresse web, ou l'adresse entière de la page citée. */
function adresseDe(lien: LienAuCurseur, prefixe: string): string {
  return lien.genre === "web" ? lien.href : new URL(`${prefixe}${String(lien.noeud.attrs.chemin)}`, window.location.href).href
}

/** Le texte et l'adresse que le formulaire montre d'abord. */
function saisieDe(lien: Cible): Saisie {
  if (!lien) return { texte: "", adresse: "", refus: null }
  if (lien.genre === "web") return { texte: lien.texte, adresse: lien.href, refus: null }
  return { texte: titreDuLien({ chemin: String(lien.noeud.attrs.chemin), libelle: String(lien.noeud.attrs.libelle ?? "") }), adresse: String(lien.noeud.attrs.chemin), refus: null }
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

/** Ferme sur un appui hors de `zone`, pendant que `actif` ; `surAppui` reçoit la fermeture. */
function useAppuiDehors(zone: MutableRefObject<HTMLElement | null>, actif: boolean, surAppui: () => void) {
  const rappel = useRef(surAppui)
  useEffect(() => {
    rappel.current = surAppui
  })
  useEffect(() => {
    if (!actif) return
    const appui = (evenement: PointerEvent) => {
      if (zone.current && evenement.target instanceof Node && !zone.current.contains(evenement.target)) rappel.current()
    }
    document.addEventListener("pointerdown", appui, true)
    return () => document.removeEventListener("pointerdown", appui, true)
  }, [zone, actif])
}

type BulleProps = {
  editor: Editor
  prefixe: string
  /** ⌘K sans sélection : la bulle d'édition s'ouvre, sur le lien du curseur ou pour en insérer un. */
  ecrire: MutableRefObject<(() => void) | null>
}

export function BulleDuLien({ editor, prefixe, ecrire }: BulleProps) {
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
    ecrire.current = () => {
      setSurvole(null)
      setEdition({ cible: lienAuCurseur(editor.state) })
    }
    return () => {
      ecrire.current = null
    }
  }, [editor, ecrire])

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

/** La bulle d'édition d'un lien : texte et adresse (titre et chemin d'une page citée), « Appliquer », « Retirer ». */
function EditionDuLien({ editor, cible, fermer }: { editor: Editor; cible: Cible; fermer: () => void }) {
  const id = useId()
  const bulle = useRef<HTMLDivElement>(null)
  const champ = useRef<HTMLInputElement>(null)
  const [saisie, setSaisie] = useState<Saisie>(() => saisieDe(cible))
  useEffect(() => champ.current?.focus(), [])

  /** Ce que la saisie écrit, si elle est valide : la transaction, sinon le refus à dire. */
  const ecriture = (): { appliquer: () => void } | { refus: string } => {
    const texte = saisie.texte.trim()
    const etat = editor.state
    if (cible?.genre === "page") {
      const chemin = saisie.adresse.trim()
      if (chemin === "") return { refus: EDITEUR_RICHE.cheminRefuse }
      return {
        appliquer: () => {
          const tr = etat.tr.setNodeMarkup(cible.position, undefined, { ...cible.noeud.attrs, chemin, libelle: texte, ecrit: null })
          editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, cible.position)))
        },
      }
    }
    const href = adresseSure(saisie.adresse.trim()) ?? adresseSure(`https://${saisie.adresse.trim()}`)
    if (!href) return { refus: EDITEUR_RICHE.adresseRefusee }
    const ecrit = texte === "" ? href : texte
    const [de, a] = cible?.genre === "web" ? [cible.de, cible.a] : [etat.selection.from, etat.selection.to]
    return {
      appliquer: () => {
        const tr = remplacerLeLien(etat, { de, a, texte: ecrit, href })
        editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, de + ecrit.length)))
      },
    }
  }

  /** Échap, « Annuler » : rien ne s'écrit, et le curseur revient dans le lien. */
  const abandonner = () => {
    fermer()
    if (cible?.genre === "page") editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, cible.position)))
    else if (cible) editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, cible.a)))
    editor.view.focus()
  }
  const appliquer = (evenement: FormEvent) => {
    evenement.preventDefault()
    const lue = ecriture()
    if ("refus" in lue) return setSaisie({ ...saisie, refus: lue.refus })
    lue.appliquer()
    fermer()
    editor.view.focus()
  }
  // Un appui hors de la bulle : ce qui est valide s'enregistre, comme Entrée ; le reste est abandonné sans rien changer.
  useAppuiDehors(bulle, true, () => {
    const lue = ecriture()
    if ("appliquer" in lue && (saisie.adresse.trim() !== "" || cible?.genre === "page")) lue.appliquer()
    fermer()
  })
  const retirer = () => {
    if (!cible) return abandonner()
    const etat = editor.state
    if (cible.genre === "web") editor.view.dispatch(etat.tr.removeMark(cible.de, cible.a, etat.schema.marks.lien))
    else editor.view.dispatch(etat.tr.replaceWith(cible.position, cible.position + cible.noeud.nodeSize, etat.schema.text(saisieDe(cible).texte)))
    fermer()
    editor.view.focus()
  }

  const { from, to } = cible ? etendue(cible) : editor.state.selection
  const cadre = posToDOMRect(editor.view, from, to)
  const debut = editor.view.coordsAtPos(from, 1)
  return (
    <div
      ref={bulle}
      role="dialog"
      aria-label={EDITEUR_RICHE.bulleDuLien}
      className="oto-pop oto-editeur-bulle"
      style={{ top: cadre.bottom + 6, left: Math.min(Math.max(debut.left, 8), window.innerWidth - 340) }}
      onKeyDown={(evenement) => {
        if (evenement.key !== "Escape") return
        evenement.preventDefault()
        abandonner()
      }}
    >
      <form className="oto-editeur-bulle-saisie" onSubmit={appliquer}>
        <p className="oto-caption">{cible ? EDITEUR_RICHE.modifier : EDITEUR_RICHE.nouveauLien}</p>
        <label htmlFor={`${id}-texte`} className="oto-field-label">
          {EDITEUR_RICHE.texteDuLien}
        </label>
        <input ref={champ} id={`${id}-texte`} className="oto-input" value={saisie.texte} onChange={(evenement) => setSaisie({ ...saisie, texte: evenement.target.value, refus: null })} />
        <label htmlFor={`${id}-adresse`} className="oto-field-label">
          {cible?.genre === "page" ? EDITEUR_RICHE.cheminDeLaPage : EDITEUR_RICHE.adresse}
        </label>
        <input
          id={`${id}-adresse`}
          className="oto-input"
          inputMode={cible?.genre === "page" ? "text" : "url"}
          placeholder={cible?.genre === "page" ? "" : "https://"}
          value={saisie.adresse}
          aria-invalid={saisie.refus ? true : undefined}
          aria-describedby={saisie.refus ? `${id}-refus` : undefined}
          onChange={(evenement) => setSaisie({ ...saisie, adresse: evenement.target.value, refus: null })}
        />
        {saisie.refus && (
          <p id={`${id}-refus`} role="alert" className="oto-field-error">
            {saisie.refus}
          </p>
        )}
        <div className="oto-editeur-bulle-gestes">
          <button type="submit" className="oto-editeur-menu-bouton" data-principal="">
            {EDITEUR_RICHE.appliquer}
          </button>
          {cible && (
            <button type="button" className="oto-editeur-menu-bouton" onClick={retirer}>
              {EDITEUR_RICHE.retirer}
            </button>
          )}
          <button type="button" className="oto-editeur-menu-bouton" onClick={abandonner}>
            Annuler
          </button>
        </div>
      </form>
    </div>
  )
}
