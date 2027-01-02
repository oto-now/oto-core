// Ce qu'un document Word contient et que le lecteur ne rend pas (`lecture-des-fichiers.md` § Le lecteur Word) : les
// commentaires, les en-têtes, les pieds de page, les documents insérés, les suppressions suivies, les graphiques, les SmartArt
// et les macros, comptés par les relations du corps et au fil de son texte, sans ouvrir aucune de leurs parties. Que des nombres et nos mots, jamais un texte du fichier. Sans
// lui, l'assistant tiendrait pour complet un texte dont une partie n'est pas lue.
import type { ZipArchive } from "../archive"
import { countedAll } from "../counted"
import { countOf, type Relationships } from "../opc"

/** Ce que le corps et les notes comptent au fil de leur lecture. */
type Counts = { comments: number; deletions: number }

/** « 2 comments, 1 header, 1 footer, 1 embedded document » ; vide quand tout est lu. */
export function unreadText(zip: ZipArchive, related: Relationships, { comments, deletions }: Counts): string {
  return countedAll([
    [countOf(zip, related, ["comments"]) > 0 ? comments : 0, "comment"],
    [countOf(zip, related, ["header"]), "header"],
    [countOf(zip, related, ["footer"]), "footer"],
    [countOf(zip, related, ["aFChunk", "package", "oleObject"]), "embedded document"],
    [deletions, "tracked deletion"],
    [countOf(zip, related, ["chart", "chartEx"]), "chart"],
    [countOf(zip, related, ["diagramData"]), "SmartArt diagram"],
    [countOf(zip, related, ["vbaProject"]), "macro project"],
  ]).join(", ")
}
