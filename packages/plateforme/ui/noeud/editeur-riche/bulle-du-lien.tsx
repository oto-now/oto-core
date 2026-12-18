"use client"

// La bulle d'un lien dans l'éditeur riche : le curseur posé dans un lien (un clic le pose, D151 révisé pour l'éditeur
// riche), ou une page citée sélectionnée, ouvre sous lui son adresse et trois gestes : « Ouvrir », « Modifier » (texte
// et adresse) et « Retirer ». ⌘K sans sélection l'ouvre en écriture : sur un lien, pour le modifier ; ailleurs, pour en
// insérer un. Une adresse web n'est écrite que si `en-ligne.ts` la relit telle quelle (`adresseSure`,
// `security-patterns.md § XSS Prevention`) ; l'adresse longue se montre coupée (`libelleDUneAdresse`).
import { useEffect, useId, useRef, useState, type FormEvent, type MutableRefObject } from "react"
import { posToDOMRect, type Editor } from "@tiptap/core"
import { NodeSelection, TextSelection } from "@tiptap/pm/state"
import { adresseSansIdentifiants, libelleDUneAdresse, titreDuLien } from "../en-ligne"
import { EDITEUR_RICHE } from "./libelles"
import { lienAuCurseur, remplacerLeLien, type LienAuCurseur } from "./liens"
import { adresseSure } from "./schema"

type Saisie = { texte: string; adresse: string; refus: string | null }

type BulleProps = {
  editor: Editor
  prefixe: string
  /** ⌘K sans sélection : la bulle s'ouvre en écriture. */
  ecrire: MutableRefObject<(() => void) | null>
}

/** Le texte et l'adresse que le formulaire montre d'abord. */
function saisieDe(lien: LienAuCurseur | null): Saisie {
  if (!lien) return { texte: "", adresse: "", refus: null }
  if (lien.genre === "web") return { texte: lien.texte, adresse: lien.href, refus: null }
  return { texte: titreDuLien({ chemin: String(lien.noeud.attrs.chemin), libelle: String(lien.noeud.attrs.libelle ?? "") }), adresse: String(lien.noeud.attrs.chemin), refus: null }
}

export function BulleDuLien({ editor, prefixe, ecrire }: BulleProps) {
  const id = useId()
  const bulle = useRef<HTMLDivElement>(null)
  const champ = useRef<HTMLInputElement>(null)
  const [lien, setLien] = useState<LienAuCurseur | null>(null)
  const [saisie, setSaisie] = useState<Saisie | null>(null)
  const [place, setPlace] = useState<{ haut: number; gauche: number } | null>(null)
  const enSaisie = saisie !== null

  useEffect(() => {
    const suivre = () => {
      const dedans = editor.view.hasFocus() || bulle.current?.contains(document.activeElement) === true
      const lu = dedans || enSaisie ? lienAuCurseur(editor.state) : null
      setLien(lu)
      if (!lu && !enSaisie) return setPlace(null)
      const { from, to } = lu ? (lu.genre === "web" ? { from: lu.de, to: lu.a } : { from: lu.position, to: lu.position + lu.noeud.nodeSize }) : editor.state.selection
      const cadre = posToDOMRect(editor.view, from, to)
      setPlace({ haut: cadre.bottom + 6, gauche: Math.min(Math.max(cadre.left, 8), window.innerWidth - 320) })
    }
    suivre()
    const evenements = ["selectionUpdate", "transaction", "focus", "blur"] as const
    for (const evenement of evenements) editor.on(evenement, suivre)
    window.addEventListener("scroll", suivre, true)
    return () => {
      for (const evenement of evenements) editor.off(evenement, suivre)
      window.removeEventListener("scroll", suivre, true)
    }
  }, [editor, enSaisie])

  useEffect(() => {
    ecrire.current = () => setSaisie(saisieDe(lienAuCurseur(editor.state)))
    return () => {
      ecrire.current = null
    }
  }, [editor, ecrire])

  useEffect(() => {
    if (enSaisie) champ.current?.focus()
  }, [enSaisie])

  const fermer = () => {
    setSaisie(null)
    editor.commands.focus()
  }

  const appliquer = (evenement: FormEvent) => {
    evenement.preventDefault()
    if (!saisie) return
    const texte = saisie.texte.trim()
    const etat = editor.state
    if (lien?.genre === "page") {
      const chemin = saisie.adresse.trim()
      if (chemin === "") return setSaisie({ ...saisie, refus: EDITEUR_RICHE.cheminRefuse })
      const tr = etat.tr.setNodeMarkup(lien.position, undefined, { ...lien.noeud.attrs, chemin, libelle: texte, ecrit: null })
      editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, lien.position)))
      return fermer()
    }
    const href = adresseSure(saisie.adresse.trim()) ?? adresseSure(`https://${saisie.adresse.trim()}`)
    if (!href) return setSaisie({ ...saisie, refus: EDITEUR_RICHE.adresseRefusee })
    const ecrit = texte === "" ? href : texte
    const [de, a] = lien?.genre === "web" ? [lien.de, lien.a] : [etat.selection.from, etat.selection.to]
    const tr = remplacerLeLien(etat, { de, a, texte: ecrit, href })
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, de + ecrit.length)))
    fermer()
  }

  const retirer = () => {
    if (!lien) return
    const etat = editor.state
    if (lien.genre === "web") editor.view.dispatch(etat.tr.removeMark(lien.de, lien.a, etat.schema.marks.lien))
    else editor.view.dispatch(etat.tr.replaceWith(lien.position, lien.position + lien.noeud.nodeSize, etat.schema.text(saisieDe(lien).texte)))
    editor.commands.focus()
  }

  const ouvrir = () => {
    if (!lien) return
    if (lien.genre === "web") window.open(lien.href, "_blank", "noopener,noreferrer")
    else window.location.assign(new URL(`${prefixe}${String(lien.noeud.attrs.chemin)}`, window.location.href).href)
  }

  if (!place || (!lien && !saisie)) return null
  const adresse = lien?.genre === "web" ? lien.href : lien ? `${prefixe}${String(lien.noeud.attrs.chemin)}` : ""
  return (
    <div
      ref={bulle}
      role="dialog"
      aria-label={EDITEUR_RICHE.bulleDuLien}
      className="oto-pop oto-editeur-bulle"
      style={{ top: place.haut, left: place.gauche }}
      // L'appui sur un bouton ne prend pas le focus au document : la bulle reste ouverte.
      onMouseDown={(evenement) => {
        if (!(evenement.target instanceof HTMLInputElement)) evenement.preventDefault()
      }}
      onKeyDown={(evenement) => evenement.key === "Escape" && fermer()}
    >
      {saisie ? (
        <form className="oto-editeur-bulle-saisie" onSubmit={appliquer}>
          <p className="oto-caption">{lien ? EDITEUR_RICHE.modifier : EDITEUR_RICHE.nouveauLien}</p>
          <label htmlFor={`${id}-texte`} className="oto-field-label">
            {EDITEUR_RICHE.texteDuLien}
          </label>
          <input ref={champ} id={`${id}-texte`} className="oto-input" value={saisie.texte} onChange={(evenement) => setSaisie({ ...saisie, texte: evenement.target.value, refus: null })} />
          <label htmlFor={`${id}-adresse`} className="oto-field-label">
            {lien?.genre === "page" ? EDITEUR_RICHE.cheminDeLaPage : EDITEUR_RICHE.adresse}
          </label>
          <input
            id={`${id}-adresse`}
            className="oto-input"
            inputMode={lien?.genre === "page" ? "text" : "url"}
            placeholder={lien?.genre === "page" ? "" : "https://"}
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
            <button type="button" className="oto-editeur-menu-bouton" onClick={fermer}>
              Annuler
            </button>
          </div>
        </form>
      ) : (
        <div className="oto-editeur-bulle-gestes">
          <a className="oto-link oto-editeur-bulle-adresse" href={adresse} title={lien?.genre === "web" ? adresseSansIdentifiants(adresse) : adresse} onClick={(evenement) => (evenement.preventDefault(), ouvrir())}>
            {lien?.genre === "web" ? libelleDUneAdresse(adresse) : String(lien?.noeud.attrs.chemin ?? "")}
          </a>
          <button type="button" className="oto-editeur-menu-bouton" onClick={ouvrir}>
            {EDITEUR_RICHE.ouvrir}
          </button>
          <button type="button" className="oto-editeur-menu-bouton" onClick={() => setSaisie(saisieDe(lien))}>
            {EDITEUR_RICHE.modifier}
          </button>
          <button type="button" className="oto-editeur-menu-bouton" onClick={retirer}>
            {EDITEUR_RICHE.retirer}
          </button>
        </div>
      )}
    </div>
  )
}
