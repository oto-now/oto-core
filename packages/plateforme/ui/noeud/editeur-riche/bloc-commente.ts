// Le bloc commenté dans l'éditeur riche, comme dans l'éditeur actuel (`blocks.css`, `.oto-block-row:has([data-actif])`) :
// tant que l'encart des commentaires vise un bloc (un nouveau fil sur lui, ou son fil ouvert), ce bloc porte la teinte du
// thème et un filet à gauche (`oto-editeur-bloc-commente`). Une décoration, posée par la vue quand le bloc visé change ;
// rien n'est écrit.
import { useEffect } from "react"
import type { Editor } from "@tiptap/core"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { useCommentaires } from "../commentaires/contexte"

const CLE_DU_BLOC_COMMENTE = new PluginKey<string | null>("blocCommente")

/** Le greffon : l'`id` du bloc visé, et sa décoration. */
export function blocCommente(): Plugin<string | null> {
  return new Plugin<string | null>({
    key: CLE_DU_BLOC_COMMENTE,
    state: {
      init: () => null,
      apply: (tr, avant) => {
        const vise = tr.getMeta(CLE_DU_BLOC_COMMENTE) as string | null | undefined
        return vise === undefined ? avant : vise
      },
    },
    props: {
      decorations(etat) {
        const vise = CLE_DU_BLOC_COMMENTE.getState(etat)
        if (!vise) return null
        let trouve: Decoration | null = null
        etat.doc.forEach((noeud, position) => {
          if (!trouve && noeud.attrs.id === vise) trouve = Decoration.node(position, position + noeud.nodeSize, { class: "oto-editeur-bloc-commente" })
        })
        return trouve ? DecorationSet.create(etat.doc, [trouve]) : null
      },
    },
  })
}

/** Le bloc que vise l'encart des commentaires, passé au greffon à chaque changement. */
export function useBlocCommente(editor: Editor | null): void {
  const vise = useCommentaires()?.blocActif ?? null
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.view.dispatch(editor.state.tr.setMeta(CLE_DU_BLOC_COMMENTE, vise).setMeta("addToHistory", false))
  }, [editor, vise])
}
