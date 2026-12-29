// L'analyse d'un corps HTML par parse5, bornée pendant la lecture : la taille, l'imbrication et le nombre d'éléments, cumulés
// sur toutes les pages d'une même demande d'accord (`HtmlBudget`). Une page au-delà est refusée, jamais coupée. Sans ces
// bornes, un seul message occuperait le serveur, que tous les autres appels attendent.
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from "parse5"
import { Unreadable } from "./confirm-lines"

/** Caractères d'HTML lus pour une demande d'accord, commentaires relus compris. */
export const HTML_CHARS_MAX = 800_000
/** Éléments, attributs et commentaires créés pour une demande d'accord. */
export const HTML_NODES_MAX = 75_000
/** Éléments ouverts à la fois, comme les navigateurs les bornent. */
export const HTML_DEPTH_MAX = 512

const WHAT_TO_DO = "simplify it, or do this in the service itself"

/** Ce qu'il reste à lire d'HTML pour une demande d'accord : un par demande, partagé par ses lectures et leurs champs. */
export class HtmlBudget {
  private chars = 0
  private nodes = 0

  read(html: string): void {
    this.chars += html.length
    if (this.chars > HTML_CHARS_MAX) throw new Unreadable(`its HTML text is too large; ${WHAT_TO_DO}`)
  }

  create(count: number): void {
    this.nodes += count
    if (this.nodes > HTML_NODES_MAX) throw new Unreadable(`its HTML text has too many elements; ${WHAT_TO_DO}`)
  }
}

/** L'arbre par défaut de parse5, qui compte ce qu'il crée et ce qui est ouvert, et arrête l'analyse. */
function boundedAdapter(budget: HtmlBudget): typeof defaultTreeAdapter {
  let depth = 0
  return {
    ...defaultTreeAdapter,
    createElement(tagName, namespace, attrs) {
      budget.create(1 + attrs.length)
      return defaultTreeAdapter.createElement(tagName, namespace, attrs)
    },
    createCommentNode(data) {
      budget.create(1)
      return defaultTreeAdapter.createCommentNode(data)
    },
    onItemPush() {
      depth += 1
      if (depth > HTML_DEPTH_MAX) throw new Unreadable(`its HTML text is nested too deeply; ${WHAT_TO_DO}`)
    },
    onItemPop() {
      depth -= 1
    },
  }
}

/** La page analysée ; ce que l'analyseur ne lit pas, ou pas dans ces bornes, ne peut pas être montré, donc pas approuvé. */
export function parsedPage(html: string, budget: HtmlBudget): DefaultTreeAdapterTypes.Document {
  budget.read(html)
  // Un demi-caractère Unicode ne s'affiche pas : il serait remplacé sans le dire.
  if (!html.isWellFormed()) throw new Unreadable("its HTML text has broken characters")
  try {
    return parse(html, { scriptingEnabled: false, sourceCodeLocationInfo: true, treeAdapter: boundedAdapter(budget) })
  } catch (error) {
    if (error instanceof Unreadable) throw error
    console.error("[platform] confirm: an HTML text could not be parsed", error instanceof Error ? error.name : "unknown")
    throw new Unreadable("its HTML text cannot be read")
  }
}
