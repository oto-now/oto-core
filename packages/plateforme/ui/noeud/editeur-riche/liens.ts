// Les liens d'un texte dans l'éditeur riche, sans React : l'adresse qu'un mot tapé ou collé désigne (autolien), le lien qui
// tient le curseur (la bulle du lien, `bulle-du-lien.tsx`), et quatre greffons : l'autolien, l'adresse longue montrée
// coupée au milieu comme à la lecture (`libelleDUneAdresse`, le seul libellé d'une adresse nue), le correcteur coupé sur
// un bloc à lien, et le clic sur un lien, qui l'ouvre. Le texte du document ne change jamais pour l'affichage : le markdown
// stocké garde l'adresse entière.
import type { Mark, Node as Noeud } from "@tiptap/pm/model"
import { NodeSelection, Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { libelleDUneAdresse } from "../en-ligne"
import { META_EXTERNE } from "./fusion"
import { adresseSure, seLitEnLien } from "./schema"

/** Les domaines de premier niveau qu'un mot sans schéma doit porter pour devenir un lien : « rapport.pdf » reste du texte. */
const DOMAINES = new Set(["fr", "com", "org", "net", "io", "dev", "app", "eu", "be", "ch", "ca", "lu", "uk", "de", "es", "it", "nl", "info", "co", "ai", "tech", "gouv", "edu", "gov", "me", "tv", "cloud", "online", "site", "shop"])

/** Un nom de domaine, `www.` facultatif, puis un chemin, sans blanc. */
const DOMAINE = /^(?:www\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+([a-z]{2,})(?::\d{2,5})?(?:[/?#]\S*)?$/i

/** La ponctuation qui suit un mot sans en faire partie : « voir google.fr. » */
const PONCTUATION_FINALE = /[.,;:!?)\]»"']+$/u

/** Le lien qu'un mot désigne : une adresse web que la lecture relit telle quelle, ou un domaine, ouvert en `https://`. */
export function adresseDuMot(mot: string): { href: string; forme: "nu" | "markdown"; longueur: number } | null {
  const sans = mot.replace(PONCTUATION_FINALE, "")
  if (sans === "") return null
  if (/^https?:\/\//i.test(sans)) return seLitEnLien(sans, sans) ? { href: sans, forme: "nu", longueur: sans.length } : null
  const domaine = DOMAINE.exec(sans)
  if (!domaine || !DOMAINES.has(domaine[1].toLowerCase())) return null
  const href = adresseSure(`https://${sans}`)
  return href ? { href, forme: "markdown", longueur: sans.length } : null
}

/** Le lien d'une adresse web qui touche la position `position` du document (dedans ou à l'un de ses bords), ou `null`. */
export function lienAutour(etat: EditorState, position: number): { de: number; a: number; marque: Mark; texte: string } | null {
  const $position = etat.doc.resolve(position)
  if (!$position.parent.isTextblock) return null
  const type = etat.schema.marks.lien
  const debut = $position.start()
  const morceaux: { de: number; a: number; marque: Mark }[] = []
  $position.parent.forEach((enfant, decalage) => {
    const marque = enfant.marks.find((une) => une.type === type)
    const de = debut + decalage
    const dernier = morceaux.at(-1)
    if (!marque) return
    if (dernier && dernier.marque.eq(marque) && dernier.a === de) dernier.a = de + enfant.nodeSize
    else morceaux.push({ de, a: de + enfant.nodeSize, marque })
  })
  const lu = morceaux.find((un) => un.de <= position && position <= un.a)
  return lu ? { ...lu, texte: etat.doc.textBetween(lu.de, lu.a) } : null
}

/** Ce que la bulle du lien montre : une adresse web autour du curseur, ou une page citée sélectionnée. */
export type LienAuCurseur = { genre: "web"; de: number; a: number; href: string; texte: string } | { genre: "page"; position: number; noeud: Noeud }

export function lienAuCurseur(etat: EditorState): LienAuCurseur | null {
  const { selection } = etat
  if (selection instanceof NodeSelection && selection.node.type.name === "lienDePage") return { genre: "page", position: selection.from, noeud: selection.node }
  if (!selection.empty) return null
  const lien = lienAutour(etat, selection.from)
  const href: unknown = lien?.marque.attrs.href
  return lien && typeof href === "string" ? { genre: "web", de: lien.de, a: lien.a, href, texte: lien.texte } : null
}

/**
 * L'autolien : une adresse tapée devient un lien quand un blanc ou une fin de ligne la termine, une adresse collée tout
 * de suite. Hors d'un bloc de code, d'un code en ligne et d'un lien déjà posé ; jamais sur une écriture venue d'ailleurs.
 */
export function autoliens(): Plugin {
  return new Plugin({
    appendTransaction(transactions, avant, apres) {
      const changees = transactions.filter((tr) => tr.docChanged && tr.getMeta(META_EXTERNE) !== true)
      if (changees.length === 0) return null
      const colle = changees.some((tr) => tr.getMeta("uiEvent") === "paste" || tr.getMeta("paste") === true)
      const debut = avant.doc.content.findDiffStart(apres.doc.content)
      const fin = avant.doc.content.findDiffEnd(apres.doc.content)
      if (debut === null || !fin) return null
      const finChangee = Math.max(fin.b, debut)
      const tete = apres.selection.head
      const tr = apres.tr
      const { lien, codeEnLigne } = apres.schema.marks
      apres.doc.nodesBetween(Math.max(0, debut - 1), Math.min(apres.doc.content.size, finChangee + 1), (bloc, position) => {
        if (!bloc.isTextblock) return true
        if (bloc.type.spec.code) return false
        const depart = position + 1
        // Chaque atome en ligne compte pour un caractère : les places du texte sont celles du document.
        const texte = apres.doc.textBetween(depart, depart + bloc.content.size, undefined, "\ufffc")
        for (const lu of texte.matchAll(/\S+/gu)) {
          const de = depart + lu.index
          const a = de + lu[0].length
          // Tapé : le mot qu'un blanc ou une fin de ligne vient de terminer, hors du mot où le curseur écrit encore.
          const termine = a < tete || !(tete >= depart && tete <= depart + bloc.content.size)
          const touche = a >= debut - 1 && de <= finChangee
          // Collé : seul un mot tout entier dans le collage ; « fin » suivi d'un collage « site.fr » reste « finsite.fr ».
          if (!touche || (colle ? de < debut || a > finChangee : !termine || a < debut - 1)) continue
          const adresse = adresseDuMot(lu[0])
          if (!adresse || apres.doc.rangeHasMark(de, de + adresse.longueur, lien) || apres.doc.rangeHasMark(de, de + adresse.longueur, codeEnLigne)) continue
          tr.addMark(de, de + adresse.longueur, lien.create({ href: adresse.href, forme: adresse.forme }))
        }
        return false
      })
      return tr.docChanged ? tr : null
    },
  })
}

/** Ce que montre une adresse nue coupée : ses premiers caractères, puis, après « … », un morceau de sa fin. */
function partiesMontrees(texte: string, href: string): { tete: number; queue: [number, number] } | null {
  if (texte !== href) return null
  const libelle = libelleDUneAdresse(href)
  const coupure = libelle.indexOf("…")
  if (coupure < 0) return null
  const [tete, queue] = [libelle.slice(0, coupure), libelle.slice(coupure + 1)]
  if (!texte.startsWith(tete)) return null
  const debutDeLaQueue = queue === "" ? texte.length : texte.indexOf(queue, tete.length)
  return debutDeLaQueue < 0 ? null : { tete: tete.length, queue: [debutDeLaQueue, debutDeLaQueue + queue.length] }
}

/** Le « … » d'une adresse coupée : un élément de la vue, jamais du texte. */
const ellipse = () => {
  const element = document.createElement("span")
  element.className = "oto-editeur-ellipse"
  element.textContent = "…"
  element.setAttribute("aria-hidden", "true")
  return element
}

/**
 * Une adresse nue longue se montre coupée au milieu, comme à la lecture (E11-S15, AC-b10), et le reste pendant qu'on écrit
 * autour d'elle ou dedans (décision de JB du 18/12/2026) : la ligne ne s'allonge jamais sous la frappe. Son adresse se
 * change par la bulle du lien. Le texte du document, et donc le markdown stocké, garde l'adresse entière.
 */
export function liensCoupes(): Plugin {
  const decorer = (etat: EditorState) => {
    const decorations: Decoration[] = []
    const type = etat.schema.marks.lien
    etat.doc.descendants((noeud, position) => {
      if (!noeud.isText) return
      const marque = noeud.marks.find((une) => une.type === type)
      const href: unknown = marque?.attrs.href
      if (!marque || typeof href !== "string" || marque.attrs.forme === "markdown") return
      const parties = partiesMontrees(noeud.text ?? "", href)
      if (!parties) return
      const cache = (de: number, a: number) => a > de && decorations.push(Decoration.inline(position + de, position + a, { class: "oto-editeur-cache" }))
      decorations.push(Decoration.widget(position + parties.tete, ellipse, { side: -1, ignoreSelection: true }))
      cache(parties.tete, parties.queue[0])
      cache(parties.queue[1], noeud.nodeSize)
    })
    return DecorationSet.create(etat.doc, decorations)
  }
  return new Plugin({ props: { decorations: decorer } })
}

/**
 * Un bloc qui porte un lien (une adresse web ou une page citée) n'est pas relu par le correcteur du navigateur, comme le
 * champ d'un texte à lien dans l'éditeur actuel (E11-S15, AC-b7, `champ-de-bloc.tsx`) : tout le bloc, une liste entière.
 */
export function correcteurCoupeSurLesLiens(): Plugin<DecorationSet> {
  const decorer = (doc: Noeud) => {
    const { lien } = doc.type.schema.marks
    const decorations: Decoration[] = []
    doc.forEach((bloc, position) => {
      let aUnLien = false
      bloc.descendants((noeud) => {
        if (aUnLien) return false
        aUnLien = noeud.type.name === "lienDePage" || lien.isInSet(noeud.marks) !== undefined
        return !aUnLien
      })
      if (aUnLien) decorations.push(Decoration.node(position, position + bloc.nodeSize, { spellcheck: "false" }))
    })
    return DecorationSet.create(doc, decorations)
  }
  // Relu seulement quand le document change : la sélection seule ne touche pas aux liens.
  const cle = new PluginKey<DecorationSet>("correcteurCoupeSurLesLiens")
  return new Plugin<DecorationSet>({
    key: cle,
    state: { init: (_config, etat) => decorer(etat.doc), apply: (tr, avant) => (tr.docChanged ? decorer(tr.doc) : avant) },
    props: { decorations: (etat) => cle.getState(etat) },
  })
}

/**
 * Le clic sur un lien l'ouvre (décision de JB du 18/12/2026) : une adresse web dans un nouvel onglet, une page d'oto dans
 * l'onglet, comme le lecteur ; ⌘ ou Ctrl + clic l'ouvre dans un nouvel onglet. Au doigt, un toucher ne l'ouvre pas : il y
 * pose le curseur, et la barre du lien s'ouvre (`bulle-du-lien.tsx`). Le navigateur ne suit jamais lui-même un lien du document.
 */
export function clicSurUnLien(): Plugin {
  const lienSous = (cible: EventTarget | null, racine: HTMLElement) => {
    const lien = cible instanceof Element ? cible.closest("a[href]") : null
    return lien instanceof HTMLAnchorElement && racine.contains(lien) && !lien.closest(".oto-editeur-atome") ? lien : null
  }
  return new Plugin({
    props: {
      handleDOMEvents: {
        click(view, evenement) {
          const lien = lienSous(evenement.target, view.dom)
          if (!lien) return false
          evenement.preventDefault()
          if (window.matchMedia("(hover: none)").matches) return false
          const nouvelOnglet = evenement.metaKey || evenement.ctrlKey || lien.dataset.lienDePage === undefined
          if (nouvelOnglet) window.open(lien.href, "_blank", "noopener,noreferrer")
          else window.location.assign(lien.href)
          return true
        },
      },
    },
  })
}

/** Le texte et l'adresse d'un lien web remplacés : la forme nue tant que le texte est l'adresse, sinon `[texte](adresse)`. */
export function remplacerLeLien(etat: EditorState, { de, a, texte, href }: { de: number; a: number; texte: string; href: string }): Transaction {
  const marque = etat.schema.marks.lien.create({ href, forme: texte === href ? "nu" : "markdown" })
  const autres = etat.doc.resolve(de).marksAcross(etat.doc.resolve(a))?.filter((une) => une.type.name !== "lien") ?? []
  return etat.tr.replaceWith(de, a, etat.schema.text(texte, [...autres, marque]))
}
