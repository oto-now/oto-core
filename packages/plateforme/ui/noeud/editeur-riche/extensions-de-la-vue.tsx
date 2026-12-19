"use client"

// Les extensions de la vue de l'éditeur riche (étape 3, `docs/conception/editeur-de-blocs.md § Éditeur riche`) : le schéma
// du document (`schema.ts`) tel quel, avec ce que la vue lui ajoute. Chaque bloc se rend avec les classes du lecteur
// (`content.css`), pour qu'une page s'écrive comme elle se lit ; un bloc sans contenu dans le document, et un diagramme,
// par leur vue de nœud (`vues-de-noeud.tsx`) ; une case par sa case à cocher ; une page citée par son titre.
//
// Le clavier : un seul historique pour le texte et la structure (⌘Z, ⇧⌘Z), les raccourcis de mise en forme (⌘B, ⌘I,
// ⇧⌘S, ⌘E, ⌘K), ⌘S qui enregistre, Entrée, Tab et ⇧Tab dans une liste, ⇧Entrée pour un saut de ligne. Les préfixes de
// markdown tapés au début d'un Texte changent sa forme comme dans l'éditeur actuel (`# `, `- `, `1. `, `[] `, `> `,
// trois accents graves, `---`), et les marques tapées se posent (`**gras**`, `*italique*`, `~~barré~~`, `` `code` ``,
// `[[chemin]]`), et une adresse tapée ou collée devient un lien (`liens.ts`). Un clic dans un lien y pose le curseur et ouvre sa
// bulle (`bulle-du-lien.tsx`), ⌘ ou Ctrl + clic l'ouvre ; au doigt, un appui long sélectionne sans ouvrir le clavier.
import { Extension, InputRule, markInputRule, type Editor, type MarkConfig, type NodeConfig } from "@tiptap/core"
import { history, redo, undo } from "@tiptap/pm/history"
import type { DOMOutputSpec, Mark, Node as Noeud, NodeType } from "@tiptap/pm/model"
import { Plugin, TextSelection, type EditorState } from "@tiptap/pm/state"
import type { ViewMutationRecord } from "@tiptap/pm/view"
import { ReactNodeViewRenderer } from "@tiptap/react"
import { LIST_DEPTH_MAX } from "../../../schemas/blocks"
import { LIEN } from "../../components/classes"
import { adresseSansIdentifiants, cibleDe, titreDuLien, type CiblesDesLiens } from "../en-ligne"
import { EDITEUR_RICHE } from "./libelles"
import { deplacerDUnRang } from "./gestes-des-blocs"
import { gestesAuDoigt, invites } from "./greffons-de-la-vue"
import { contenuDuTexte } from "./lecture"
import { autoliens, clicSurUnLien, liensCoupes } from "./liens"
import { descendreDUnNiveau } from "./listes"
import { plisDesTitres } from "./plis-des-titres"
import { adresseSure, BLOC_ATOME, CASE_A_COCHER, ELEMENT_DE_LISTE, extensionsDuDocument, type Surcharges } from "./schema"
import { gesteRefuse, selectionDeBlocs } from "./selection-de-blocs"
import { VueDUnAtome, VueDuDiagramme } from "./vues-de-noeud"

/** Ce que la vue confie à l'écran : ⌘S, le panneau du lien, le clavier d'une liste ouverte (« / », « @ »). */
export type GestesDeLaVue = {
  enregistrer: () => void
  /** Une phrase dans la ligne d'annonce de l'éditeur ; `annulable` : elle porte « Annuler » (⌘Z). */
  annoncer: (message: string, annulable?: boolean) => void
  ouvrirLeLien: () => void
  /** La liste ouverte prend la touche : `true` si elle la garde. */
  clavier: { current: ((evenement: KeyboardEvent) => boolean) | null }
  /** Un conflit est ouvert : un geste qui écrit des blocs entiers est refusé, et le dit (`gesteRefuse`). */
  conflitOuvert: () => boolean
}

export type OptionsDeLaVue = GestesDeLaVue & { prefixe: string; cibles?: CiblesDesLiens }

const avecClasse = (balise: string, classe: string): Partial<NodeConfig> => ({ renderHTML: (): DOMOutputSpec => [balise, { class: classe }, 0] })

/** Une case : sa case à cocher, hors du texte, puis sa ligne ; cocher change l'état du nœud, dans l'historique. */
function vueDeLaCase(): NodeConfig["addNodeView"] {
  return () =>
    ({ node, getPos, editor }) => {
      const element = document.createElement("li")
      element.className = "oto-editeur-case"
      const boite = document.createElement("input")
      boite.type = "checkbox"
      boite.contentEditable = "false"
      boite.setAttribute("aria-label", EDITEUR_RICHE.caseACocher)
      const ligne = document.createElement("div")
      element.append(boite, ligne)
      let courant = node
      const poser = (noeud: Noeud) => {
        boite.checked = noeud.attrs.coche === true
        element.dataset.coche = String(boite.checked)
      }
      poser(node)
      // L'appui ne déplace pas le curseur : seul l'état de la case change.
      boite.addEventListener("mousedown", (evenement) => evenement.preventDefault())
      boite.addEventListener("change", () => {
        const position = getPos()
        if (typeof position !== "number" || !editor.isEditable) return void poser(courant)
        editor.view.dispatch(editor.state.tr.setNodeAttribute(position, "coche", boite.checked))
      })
      return {
        dom: element,
        contentDOM: ligne,
        update: (suivant: Noeud) => {
          if (suivant.type !== courant.type) return false
          courant = suivant
          poser(suivant)
          return true
        },
        ignoreMutation: (mutation: ViewMutationRecord) => mutation.target === boite || mutation.target === element,
      }
    }
}

/** Une page citée : un lien par son titre (`titreDuLien`), vers son adresse ; d'un tenant, jamais modifiée lettre par lettre. */
function vueDuLienDePage(options: OptionsDeLaVue): NodeConfig["addNodeView"] {
  return () =>
    ({ node }) => {
      const lien = document.createElement("a")
      lien.className = LIEN
      lien.contentEditable = "false"
      const poser = (noeud: Noeud) => {
        const chemin = String(noeud.attrs.chemin)
        const cible = cibleDe(options.cibles, chemin)
        const reference = typeof noeud.attrs.reference === "string" ? `#${encodeURIComponent(noeud.attrs.reference)}` : ""
        lien.textContent = titreDuLien({ chemin, libelle: String(noeud.attrs.libelle ?? "") }, options.cibles)
        lien.href = `${options.prefixe}${cible?.chemin ?? chemin}${reference}`
        lien.dataset.lienDePage = chemin
      }
      poser(node)
      return {
        dom: lien,
        update: (suivant: Noeud) => {
          if (suivant.type !== node.type) return false
          poser(suivant)
          return true
        },
      }
    }
}

/**
 * Une marque tapée, au motif de TipTap : ouverte et fermée par le même bord, sans blanc collé à l'intérieur, après un blanc
 * ou en début de texte ; la marque garde le bord tapé, que l'écrivain réécrit.
 */
const tapee = (bord: string, caractere: string) => {
  const echappe = bord.replace(/[*]/g, "\\*")
  return { find: new RegExp(`(?:^|\\s)(${echappe}(?!\\s+${echappe})((?:[^${caractere === "*" ? "\\*" : caractere}]+))${echappe}(?!\\s+${echappe}))$`), attributs: { bord } }
}

const MARQUES_TAPEES: Readonly<Record<string, readonly ReturnType<typeof tapee>[]>> = {
  gras: [tapee("**", "*"), tapee("__", "_")],
  italique: [tapee("*", "*"), tapee("_", "_")],
  barre: [tapee("~~", "~")],
}

/** Les règles d'une marque tapée, sur son type. */
const reglesDeLaMarque = (nom: string): Partial<MarkConfig> => ({
  addInputRules() {
    return MARQUES_TAPEES[nom].map(({ find, attributs }) => markInputRule({ find, type: this.type, getAttributes: attributs }))
  },
})

/** Ce que la vue ajoute à chaque extension du document : le rendu du lecteur, les vues de nœud, les marques tapées. */
function surchargesDeLaVue(options: OptionsDeLaVue): Surcharges {
  return {
      paragraph: avecClasse("p", "oto-reader-para"),
      heading: { renderHTML: ({ node }: { node: Noeud }): DOMOutputSpec => [`h${Math.min(Number(node.attrs.donnees?.level ?? 1) + 1, 6)}`, { class: "oto-reader-heading" }, 0] },
      callout: { renderHTML: (): DOMOutputSpec => ["div", { class: "oto-editeur-citation", role: "note" }, 0] },
      code: { renderHTML: (): DOMOutputSpec => ["pre", { class: "oto-editeur-code" }, ["code", 0]] },
      // « Voir le code » se déplie sous le dessin sans que l'éditeur prenne le clic : le dessin reste, la source ne s'ouvre pas.
      mermaid: { addNodeView: () => ReactNodeViewRenderer(VueDuDiagramme, { stopEvent: ({ event }) => event.target instanceof Element && event.target.closest(".oto-editeur-diagramme-lu details") !== null }) },
      list: {
        renderHTML: ({ node }: { node: Noeud }): DOMOutputSpec => {
          const donnees = (node.attrs.donnees ?? {}) as Record<string, unknown>
          if (donnees.ordered !== true) return ["ul", { class: "oto-reader-list" }, 0]
          // Le compteur des marques écrites d'une sous-liste numérotée part de son `start` (`editeur-riche.css`).
          return ["ol", { class: "oto-reader-list", ...(typeof donnees.start === "number" ? { start: String(donnees.start), style: `counter-reset: oto-sous-element ${donnees.start - 1}` } : {}) }, 0]
        },
      },
      checklist: avecClasse("ul", "oto-editeur-cases"),
      [CASE_A_COCHER]: { addNodeView: vueDeLaCase() },
      [BLOC_ATOME]: { addNodeView: () => ReactNodeViewRenderer(VueDUnAtome) },
      lienDePage: { addNodeView: vueDuLienDePage(options) },
      // Un lien du texte : le style des liens du lecteur, l'adresse entière au survol, sans identifiants (H-b8).
      lien: {
        renderHTML: ({ mark }: { mark: Mark }): DOMOutputSpec => {
          const href = adresseSure(mark.attrs.href)
          return ["a", href ? { href, class: LIEN, title: adresseSansIdentifiants(href), target: "_blank", rel: "noopener noreferrer nofollow" } : {}, 0]
        },
      },
      gras: reglesDeLaMarque("gras"),
      italique: reglesDeLaMarque("italique"),
      barre: reglesDeLaMarque("barre"),
  }
}

/** L'élément de liste ou la case qui tient le curseur : son type, ses niveaux de liste, sa ligne vide ou le curseur à son début. */
function elementAuCurseur(etat: EditorState): { type: NodeType; niveaux: number; ligneVide: boolean; auDebut: boolean } | null {
  const { $from, empty } = etat.selection
  if ($from.depth < 2) return null
  const element = $from.node(-1)
  if (element.type.name !== ELEMENT_DE_LISTE && element.type.name !== CASE_A_COCHER) return null
  let niveaux = 0
  for (let profondeur = $from.depth; profondeur > 0; profondeur--) if ($from.node(profondeur).type.name === "list") niveaux++
  const premiereLigne = $from.index(-1) === 0
  return { type: element.type, niveaux, ligneVide: $from.parent.content.size === 0, auDebut: empty && premiereLigne && $from.parentOffset === 0 }
}

/** Un préfixe de markdown tapé au début d'un Texte de premier niveau : le bloc change de forme et garde son identité. */
function reglesDesPrefixes(editor: Editor): InputRule[] {
  const { schema } = editor
  /** Le Texte de premier niveau où la règle s'applique, si le préfixe en ouvre le texte. */
  const texteAuDebut = (etat: EditorState, de: number) => {
    const $de = etat.doc.resolve(de)
    return $de.depth === 1 && $de.parent.type.name === "paragraph" && de === $de.start() ? { position: $de.before(1) } : null
  }
  const identite = (noeud: Noeud) => ({ id: noeud.attrs.id, ref: noeud.attrs.ref, revision: noeud.attrs.revision, cle: noeud.attrs.cle })
  const regle = (find: RegExp, changer: (etat: EditorState, position: number, noeud: Noeud, prefixe: string) => boolean) =>
    new InputRule({
      find,
      handler: ({ state, range, match }) => {
        const ici = texteAuDebut(state, range.from)
        if (!ici) return null
        state.tr.delete(range.from, range.to)
        const noeud = state.tr.doc.nodeAt(ici.position)
        if (!noeud || !changer(state, ici.position, noeud, match[1] ?? "")) return null
      },
    })
  /** Le Texte en liste (à puces, numérotée) ou en liste à cocher, d'un seul élément qui garde son contenu. */
  const enListe = (type: "list" | "checklist", donnees: Record<string, unknown>) => (etat: EditorState, position: number, noeud: Noeud) => {
    const ligne = schema.nodes.paragraph.create(null, noeud.content)
    const element = schema.nodes[type === "list" ? ELEMENT_DE_LISTE : CASE_A_COCHER].create(null, ligne)
    const tr = etat.tr.replaceWith(position, position + noeud.nodeSize, schema.nodes[type].create({ ...identite(noeud), donnees }, element))
    tr.setSelection(TextSelection.create(tr.doc, position + 3))
    return true
  }
  return [
    regle(/^(#{1,6})\s$/, (etat, position, noeud, prefixe) => {
      etat.tr.setNodeMarkup(position, schema.nodes.heading, { ...noeud.attrs, donnees: { level: Math.min(prefixe.length, 3) } })
      return true
    }),
    regle(/^([-*+])\s$/, enListe("list", {})),
    regle(/^(1[.)])\s$/, enListe("list", { ordered: true })),
    regle(/^(\[ ?\])\s$/, enListe("checklist", {})),
    regle(/^(>)\s$/, (etat, position, noeud) => {
      etat.tr.setNodeMarkup(position, schema.nodes.callout, { ...noeud.attrs, donnees: {} })
      return true
    }),
    regle(/^```([\w-]*)\s$/, (etat, position, noeud, langage) => {
      const texte = noeud.textContent
      const code = schema.nodes.code.create({ ...identite(noeud), donnees: langage ? { language: langage } : {} }, texte ? schema.text(texte) : null)
      const tr = etat.tr.replaceWith(position, position + noeud.nodeSize, code)
      tr.setSelection(TextSelection.create(tr.doc, position + 1))
      return true
    }),
    // `---`, `***` ou `___` dans un Texte vide : un séparateur, puis un Texte vide où va le curseur (HN-E10S06-20).
    regle(/^(---|\*\*\*|___)$/, (etat, position, noeud) => {
      if (noeud.content.size > 0) return false
      const separateur = schema.nodes[BLOC_ATOME].create({ ...identite(noeud), type: "divider", texte: null, donnees: {} })
      const tr = etat.tr.replaceWith(position, position + noeud.nodeSize, [separateur, schema.nodes.paragraph.create()])
      tr.setSelection(TextSelection.create(tr.doc, position + separateur.nodeSize + 1))
      return true
    }),
  ]
}

/** `[[chemin]]` ou `[[chemin|titre]]` tapé : le lien de page que la lecture y lit (`lecture.ts`), d'un tenant. */
function regleDuLienTape(editor: Editor): InputRule {
  return new InputRule({
    find: /\[\[[^[\]\n]+\]\]$/,
    handler: ({ state, range, match }) => {
      const lus = contenuDuTexte(match[0], editor.schema)
      if (lus.length !== 1 || lus[0].type.name !== "lienDePage") return null
      state.tr.replaceWith(range.from, range.to, lus[0])
    },
  })
}

/** Les blocs dont Entrée, à la fin, ouvre un Texte vide après eux, sans rien leur prendre. */
const FINIS_PAR_UN_TEXTE: ReadonlySet<string> = new Set(["heading", "callout"])

/** Le clavier, les règles de saisie et les greffons de la vue ; avant les autres extensions, pour qu'une liste ouverte prenne ses touches. */
function clavierDeLaVue(options: OptionsDeLaVue) {
  return Extension.create({
    name: "clavierDeLaVue",
    priority: 1000,
    addKeyboardShortcuts() {
      const { editor } = this
      const annuler = () => undo(editor.state, editor.view.dispatch)
      const refaire = () => redo(editor.state, editor.view.dispatch)
      return {
        "Mod-z": annuler,
        "Shift-Mod-z": refaire,
        "Mod-y": refaire,
        "Mod-b": () => editor.commands.toggleMark("gras"),
        "Mod-i": () => editor.commands.toggleMark("italique"),
        "Shift-Mod-s": () => editor.commands.toggleMark("barre"),
        "Shift-Mod-x": () => editor.commands.toggleMark("barre"),
        "Mod-e": () => editor.commands.toggleMark("codeEnLigne"),
        "Mod-k": () => {
          options.ouvrirLeLien()
          return true
        },
        // Échap sur une sélection de texte la replie au curseur : le menu de mise en forme se ferme.
        Escape: () => {
          const { selection } = editor.state
          if (selection.empty || !(selection instanceof TextSelection)) return false
          editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, selection.head)))
          return true
        },
        "Mod-s": () => {
          options.enregistrer()
          return true
        },
        "Mod-Enter": () => editor.commands.exitCode(),
        // Le bloc du curseur d'un rang, un titre avec sa section, comme dans l'éditeur actuel (⌥↑, ⌥↓).
        "Alt-ArrowUp": () => deplacerLeBloc(editor, -1, options),
        "Alt-ArrowDown": () => deplacerLeBloc(editor, 1, options),
        "Shift-Enter": () => (editor.state.selection.$from.parent.type.spec.code ? false : editor.commands.insertContent({ type: "saut" })),
        Enter: () => {
          // À la fin d'un titre ou d'une citation, un Texte vide suit : la scission n'y emporte ni niveau ni ton.
          const { $from, empty } = editor.state.selection
          if (empty && $from.depth === 1 && FINIS_PAR_UN_TEXTE.has($from.parent.type.name) && $from.pos === $from.end()) {
            const apres = $from.after(1)
            return editor.chain().insertContentAt(apres, { type: "paragraph" }).setTextSelection(apres + 1).scrollIntoView().run()
          }
          const element = elementAuCurseur(editor.state)
          if (!element) return false
          return element.ligneVide ? editor.commands.liftListItem(element.type) : editor.commands.splitListItem(element.type)
        },
        Tab: () => {
          const element = elementAuCurseur(editor.state)
          // Trois niveaux au plus (E10-S04, AC-b1) ; une liste à cocher n'a pas de sous-liste. Hors d'une liste, Tab passe.
          // La sous-liste ouverte dans une liste numérotée est numérotée, comme dans l'éditeur actuel (`descendreDUnNiveau`).
          if (element?.type.name === ELEMENT_DE_LISTE && element.niveaux < LIST_DEPTH_MAX) descendreDUnNiveau(editor.state, editor.view.dispatch, element.type)
          return element !== null
        },
        "Shift-Tab": () => {
          const element = elementAuCurseur(editor.state)
          if (!element) return false
          editor.commands.liftListItem(element.type)
          return true
        },
        Backspace: () => {
          const element = elementAuCurseur(editor.state)
          return element?.auDebut === true && editor.commands.liftListItem(element.type)
        },
      }
    },
    addInputRules() {
      return [...reglesDesPrefixes(this.editor), regleDuLienTape(this.editor), markInputRule({ find: /(?:^|\s)(`(?!\s+`)([^`]+)`(?!\s+`))$/, type: this.editor.schema.marks.codeEnLigne, getAttributes: { delimiteur: "`" } })]
    },
    addProseMirrorPlugins() {
      return [
        history({ newGroupDelay: 500 }),
        clicSurUnLien(),
        autoliens(),
        liensCoupes(),
        plisDesTitres(),
        invites(),
        gestesAuDoigt(),
      ]
    },
  })
}

/** Les extensions de la vue : celles du document, avec leur rendu et leurs règles, puis le clavier de la vue. */
/** Le bloc du curseur d'un rang : la transaction de `deplacerDUnRang`, s'il bouge ; refusé pendant un conflit. */
function deplacerLeBloc(editor: Editor, pas: -1 | 1, options: OptionsDeLaVue): boolean {
  const { $from } = editor.state.selection
  const tr = gesteRefuse([$from.index(0)], options.conflitOuvert(), options.annoncer) ? null : deplacerDUnRang(editor.state, $from.index(0), pas)
  if (tr) editor.view.dispatch(tr)
  return true
}

/**
 * L'ordre des touches : une liste ouverte (« / », « @ ») d'abord, puis la sélection de blocs, puis le clavier de la vue.
 * Une extension par rang, chacune avant la suivante (`priority`).
 */
function ordreDesTouches(options: OptionsDeLaVue) {
  return [
    Extension.create({ name: "listesDeLaVue", priority: 1200, addProseMirrorPlugins: () => [new Plugin({ props: { handleKeyDown: (_vue, evenement) => options.clavier.current?.(evenement) ?? false } })] }),
    Extension.create({ name: "selectionDesBlocs", priority: 1100, addProseMirrorPlugins: () => [selectionDeBlocs(options)] }),
  ]
}

export function extensionsDeLaVue(options: OptionsDeLaVue) {
  return [...extensionsDuDocument(surchargesDeLaVue(options)), ...ordreDesTouches(options), clavierDeLaVue(options)]
}
