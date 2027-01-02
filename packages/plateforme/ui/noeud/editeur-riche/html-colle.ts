// Ce qu'un HTML venu d'ailleurs donne au collage de l'éditeur riche, au-delà des balises de texte : un tableau de
// données devient un tableau simple aux cellules en texte (aucun lien, style ni script n'en est repris), et les images,
// jamais importées par ce chemin, se comptent pour être annoncées. Les invisibles sont retirés ici avant la coupe des
// blancs : retirés après, ils laisseraient une cellule bordée d'un blanc, que l'écriture refuse.
import { SIMPLE_TABLE_COLUMNS_MAX, SIMPLE_TABLE_ROWS_MAX } from "../../../schemas/blocks"
import { celluleEnvoyee } from "../editeur/blocs-de-page"
import { sansInvisibles } from "./invisibles"

/** Ce qui n'est pas du texte à lire. */
const SANS_TEXTE = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "TITLE"])

/** Les balises dont le texte ne se colle pas à celui qui les entoure. */
const SEPAREES = new Set(["ADDRESS", "ARTICLE", "BR", "CAPTION", "DD", "DIV", "DL", "DT", "FIGURE", "LI", "P", "SECTION", "TD", "TH", "TR"])

/** Ce qu'une cellule de tableau simple ne tient pas : un tableau qui en contient met en page, ou dit plus qu'un texte. */
const HORS_CELLULE = "table, h1, h2, h3, h4, h5, h6, ul, ol, pre, blockquote, hr"

function texteLu(noeud: Node): string {
  if (noeud.nodeType === 3) return noeud.nodeValue ?? ""
  if (noeud.nodeType !== 1 || SANS_TEXTE.has((noeud as Element).tagName.toUpperCase())) return ""
  const texte = Array.from(noeud.childNodes, texteLu).join("")
  return SEPAREES.has((noeud as Element).tagName.toUpperCase()) ? ` ${texte} ` : texte
}

const texteDeLaCellule = (cellule: Element): string => celluleEnvoyee(sansInvisibles(texteLu(cellule)).replace(/\s+/g, " "))

/**
 * Les données du tableau simple d'un `<table>` collé ; `null` s'il n'en fait pas un : mise en page (`role`, une seule
 * colonne, blocs dans une cellule), vide, ou au-delà des bornes. Une cellule fusionnée garde son texte en tête, les
 * places qu'elle couvre restent vides.
 */
export function tableauDuHtml(table: HTMLTableElement): { columns: string[]; rows: string[][] } | null {
  if (/^(presentation|none)$/.test(table.getAttribute("role") ?? "") || table.querySelector(HORS_CELLULE)) return null
  const lignes = Array.from(table.rows)
  if (lignes.length === 0 || lignes.length - 1 > SIMPLE_TABLE_ROWS_MAX) return null
  const grille: (string | undefined)[][] = lignes.map(() => [])
  for (const [rang, ligne] of lignes.entries()) {
    let colonne = 0
    for (const cellule of Array.from(ligne.cells)) {
      while (grille[rang][colonne] !== undefined) colonne += 1
      const largeur = Math.max(cellule.colSpan, 1)
      if (colonne + largeur > SIMPLE_TABLE_COLUMNS_MAX) return null
      const hauteur = Math.min(Math.max(cellule.rowSpan, 1), lignes.length - rang)
      for (const couverte of grille.slice(rang, rang + hauteur)) Object.assign(couverte, Array<string>(colonne + largeur).fill("", colonne))
      grille[rang][colonne] = texteDeLaCellule(cellule)
      colonne += largeur
    }
  }
  const largeur = Math.max(...grille.map((ligne) => ligne.length))
  const [columns, ...rows] = grille.map((ligne) => Array.from({ length: largeur }, (_, colonne) => ligne[colonne] ?? ""))
  if (largeur < 2 || [columns, ...rows].every((ligne) => ligne.every((cellule) => cellule === ""))) return null
  return { columns, rows }
}

/** Une cellule d'un tableau écarté, faite de texte seul : un Texte à elle, pour que les cellules restent séparées. */
export const celluleSeule = (cellule: Element): boolean => !cellule.querySelector(`${HORS_CELLULE}, p, div`) && texteDeLaCellule(cellule) !== ""

const lire = (html: string) => new DOMParser().parseFromString(html, "text/html")

/** La légende d'un tableau, sortie devant lui : le tableau simple n'en a pas. Sans légende, le HTML est rendu tel quel. */
export function legendesSorties(html: string): string {
  if (!/<caption/i.test(html)) return html
  const lu = lire(html)
  for (const legende of Array.from(lu.querySelectorAll("table > caption"))) {
    const texte = lu.createElement("p")
    texte.append(...Array.from(legende.childNodes))
    legende.parentElement?.before(texte)
    legende.remove()
  }
  return lu.body.innerHTML
}

/** Ce qu'un HTML collé porte : s'il a du texte à lire, et combien d'images (un pixel de suivi n'en est pas une). */
export function contenuDuHtml(html: string): { texte: boolean; images: number } {
  if (html === "") return { texte: false, images: 0 }
  const lu = lire(html)
  const pixel = (image: Element) => ["width", "height"].some((cote) => /^[01](px)?$/.test(image.getAttribute(cote) ?? ""))
  return { texte: sansInvisibles(texteLu(lu.body)).trim() !== "", images: Array.from(lu.querySelectorAll("img")).filter((image) => !pixel(image)).length }
}
