// Les fils relus pendant que la page est ouverte (`useTourDeVeille`), fondus dans ceux que la personne a sous les yeux :
// un assistant ou un collègue qui commente, répond ou résout se voit sans recharger. Deux choses ne se perdent pas : la
// marque « non lu » (la visite en cours est déjà comptée : le service rendrait lu ce qui ne l'était pas à l'arrivée) et
// un texte en cours d'écriture dans la carte d'un fil. Sans ce module, une relecture de fond effacerait les deux.
import type { CommentThreadView, NodeCommentsView } from "../../../schemas/comments"

/** Les fils dont la carte (`data-fil`) a un champ ouvert : une réponse, ou un commentaire en cours de modification. */
export function filsEnSaisie(): Set<string> {
  const champs = document.querySelectorAll("[data-fil] textarea")
  return new Set([...champs].flatMap((champ) => champ.closest<HTMLElement>("[data-fil]")?.dataset.fil ?? []))
}

/** Le fil relu, à la place de celui qui était affiché. */
function fondreUnFil(avant: CommentThreadView | undefined, relu: CommentThreadView, enSaisie: boolean): CommentThreadView {
  if (!avant) return relu
  // Résolu ou rouvert ailleurs, il changerait d'onglet et fermerait le champ : il attend la fin de la saisie.
  const status = enSaisie ? avant.status : relu.status
  // Un commentaire supprimé ailleurs reste aussi, son champ de modification est peut-être celui qui est ouvert.
  const gardes = enSaisie ? avant.comments.filter((un) => !relu.comments.some((autre) => autre.id === un.id)) : []
  const comments = gardes.length === 0 ? relu.comments : [...relu.comments, ...gardes].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  return { ...relu, status, comments, unread: relu.unread || (relu.status === "open" && avant.unread) }
}

/** La vue relue, fondue dans celle affichée ; la même référence quand rien n'a changé, pour ne rien rendre de nouveau. */
export function fondreLesFils(avant: NodeCommentsView, relue: NodeCommentsView, enSaisie: ReadonlySet<string>): NodeCommentsView {
  const affiches = new Map(avant.threads.map((fil) => [fil.id, fil]))
  const relus = new Set(relue.threads.map((fil) => fil.id))
  // Un fil supprimé ailleurs part, sauf si la personne y écrit : le service dira pourquoi l'envoi est refusé.
  const gardes = avant.threads.filter((fil) => enSaisie.has(fil.id) && !relus.has(fil.id))
  const vue = { ...relue, threads: [...relue.threads.map((fil) => fondreUnFil(affiches.get(fil.id), fil, enSaisie.has(fil.id))), ...gardes] }
  return JSON.stringify(vue) === JSON.stringify(avant) ? avant : vue
}
