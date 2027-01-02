// Un tableau d'un document Word, lu rangée par rangée (`lecture-des-fichiers.md` § Le lecteur Word) : markdown, la première
// rangée non vide en en-tête, une cellule fusionnée lue à son coin, les lignes d'une cellule jointes par une espace (un nom
// coupé par un saut de ligne reste un nom pour la pseudonymisation). Un tableau dans une cellule y tient en ligne. Sans
// lui, un tableau se lirait en suite de mots sans rangées.

/** Colonnes d'un tableau Word, au plus : au-delà, ni fusion ni complément n'ajoutent de cellule vide. */
const COLUMNS_MAX = 63

/** Le tableau en cours de lecture : sa rangée et sa cellule. */
export class Table {
  private row: string[] = []
  private cell: string[] = []
  private span = 1
  private continued = false
  private columns = 0
  /** Le texte des cellules est-il masqué par le style du tableau ? */
  hidden = false
  /** La rangée en cours est-elle masquée ? Supprimée par une révision ? */
  rowHidden = false
  rowDeleted = false
  /** La cellule en cours est-elle supprimée par une révision ? */
  cellDeleted = false

  startRow(): void {
    this.row = []
    this.rowHidden = false
    this.rowDeleted = false
  }

  startCell(): void {
    this.cell = []
    this.span = 1
    this.continued = false
    this.cellDeleted = false
  }

  /** La cellule couvre `columns` colonnes. */
  spans(columns: number): void {
    this.span = columns
  }

  /** La cellule prolonge celle du dessus. */
  continues(): void {
    this.continued = true
  }

  /** Un paragraphe de la cellule. */
  add(text: string): void {
    this.cell.push(text)
  }

  /** Termine la cellule ; `false` quand son texte ne se voit pas dans Word (la cellule du dessus la couvre). */
  endCell(): boolean {
    if (this.cellDeleted) return true
    const text = this.cell.join(" ").replaceAll("\n", " ")
    this.row.push(this.continued ? "" : text)
    for (let extra = 1; extra < this.span && this.row.length < COLUMNS_MAX; extra++) this.row.push("")
    return !this.continued || text === ""
  }

  /** Les cellules de la rangée lue, `null` quand toutes sont vides. */
  endRow(): string[] | null {
    return this.row.some((cell) => cell !== "") ? this.row : null
  }

  /** Les lignes markdown d'une rangée : la première porte l'en-tête et son filet. */
  markdown(cells: readonly string[]): string {
    const first = this.columns === 0
    if (first) this.columns = cells.length
    const full = [...cells]
    while (full.length < Math.min(this.columns, COLUMNS_MAX)) full.push("")
    const line = `| ${full.map((cell) => cell.replaceAll("|", "\\|")).join(" | ")} |`
    return first ? `${line}\n|${" --- |".repeat(cells.length)}` : line
  }
}
