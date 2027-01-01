// Les réglages de la grille dans l'adresse de l'hôte (E07-S03, AC4 à AC7 ; H95, H96, HN-E07S03-4) :
// fonctions pures. `reglagesDepuisLAdresse` lit `q`, `sort`, `f`, `set_aside` et `n` contre l'en-tête du tableau
// (un réglage illisible est écarté, et l'écran le dit), traduit les clauses dans la grammaire de H95,
// et reconnaît les champs d'un formulaire « Filtrer », que la page réécrit en `f` ; `adresseDesReglages`
// écrit des réglages dans l'adresse. Sans lui, la page et la grille liraient chacune l'adresse, et un
// nom de colonne venu de l'URL irait brut au service (`api-patterns.md § Search & Filter`).
//
// Porté d'oto-frontend (`src/schemas/table.ts` : `columnFilter`, `setColumnFilter`) : le filtre d'une
// colonne tenu dans l'URL, ceux des autres gardés. Retiré : le seul « contient » (ici par type, H95),
// le tri libre et la clé méta `_updated_at` (ici une colonne déclarée, H96).
import { GRID_PAGE_ROWS, GRID_ROWS_MAX, GRID_SEARCH_MAX, MAX_FILTER_CLAUSES, tableScreenParamsSchema, type TableColumn, type TableHeader } from "../../schemas"
import { isDateType, readDate, spanOf, zoneOf } from "../../schemas/table-dates"

/** Les opérations d'une clause de l'adresse, les opérateurs de H95 (HN-E07S03-4 ; noms anglais, E11-S07). */
export type Operation = "contains" | "eq" | "gte" | "lte" | "empty" | "not_empty"

/** Une opération à valeur saisie : toutes sauf la présence (`empty`, `not_empty`). */
export type OperationSaisie = Exclude<Operation, "empty" | "not_empty">

/** Une clause de filtre telle que l'adresse la porte : `f=<colonne>:<opération>:<valeur>`. */
export type Clause = { colonne: string; operation: Operation; valeur: string }

export type Tri = { colonne: string; sens: "asc" | "desc" }

/** Une borne saisie à une heure que le changement d'heure rend double ou absente, et les heures de l'horloge entre lesquelles elle l'est. */
export type HeureRefusee = { clause: Clause; double: boolean; heure: string; jour: string; debut: string; fin: string }

/** Les réglages d'une grille, lus contre l'en-tête : ce que l'adresse porte, et ce qu'elle réécrit. */
export type Reglages = {
  q: string | null
  tri: Tri | null
  clauses: Clause[]
  n: number
  /** Les seules lignes mises de côté par la file (`set_aside=1`) ; absent ou faux, toutes. */
  misesDeCote?: boolean
  /** Les heures doubles ou absentes d'un formulaire « Filtrer » : sans effet, mais réécrites dans l'adresse, dont la lecture les écarte et le dit. */
  heuresRefusees?: HeureRefusee[]
}

/** Un filtre dans la grammaire de H95 (E07-S01) : `{ colonne: { opérateur: valeur } }`. */
export type FiltreDeLaGrille = Record<string, Record<string, string | number | boolean>>

export type ReglagesLus = Reglages & {
  /** Les clauses dans la grammaire de H95 ; `undefined` sans clause. */
  filtre: FiltreDeLaGrille | undefined
  /** Un réglage illisible a été écarté (AC4, AC6) : l'écran le dit. */
  ignores: boolean
  /** Les champs d'un formulaire « Filtrer » sont à réécrire en `f` : la page redirige vers l'adresse des réglages. */
  aReecrire: boolean
}

/** Les paramètres de l'adresse, comme la page de l'hôte les reçoit. */
export type Parametres = Readonly<Record<string, string | readonly string[] | undefined>>

const TEXTE: readonly Operation[] = ["contains", "empty", "not_empty"]
const CHOIX: readonly Operation[] = ["eq", "empty", "not_empty"]
const BORNES: readonly Operation[] = ["gte", "lte", "empty", "not_empty"]

/** Les opérations de chaque type (AC6). */
const PAR_TYPE: Record<TableColumn["type"], readonly Operation[]> = {
  text: TEXTE,
  email: TEXTE,
  url: TEXTE,
  enum: CHOIX,
  bool: CHOIX,
  number: BORNES,
  date: BORNES,
  datetime: BORNES,
}

/**
 * Le champ du formulaire « Filtrer » de chaque opération saisie (E11-S07) : les bornes gardent `min` et `max`,
 * les autres le nom de l'opération. Sans lui, le formulaire et sa lecture écriraient chacun ce nom.
 */
export const CHAMP_DE_L_OPERATION: Record<OperationSaisie, string> = { contains: "contains", eq: "eq", gte: "min", lte: "max" }

/** Les opérations qui prennent une valeur saisie, dans l'ordre des champs du formulaire. */
const SAISIES: readonly OperationSaisie[] = ["contains", "eq", "gte", "lte"]

/** Les opérations d'une colonne (AC6) : celles que l'adresse accepte, et les champs de son repli « Filtrer ». */
export function operationsDe(colonne: TableColumn): readonly Operation[] {
  return PAR_TYPE[colonne.type]
}

const premier = (valeur: string | readonly string[] | undefined): string | undefined => (typeof valeur === "string" ? valeur : valeur?.[0])

const tous = (valeur: string | readonly string[] | undefined): readonly string[] => (valeur === undefined ? [] : typeof valeur === "string" ? [valeur] : valeur)

/** La forme d'un champ `datetime-local` : toute autre, un fuseau compris, est une clause illisible. */
const HEURE_LOCALE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/

/**
 * L'instant (UTC) d'une heure de Paris saisie (HN-E05S03-5 : fuseau fixe en V1), lue comme à l'import, ou le changement
 * d'heure qui la rend double ou absente ; ni l'un ni l'autre pour un texte illisible. Le fuseau se construit à chaque
 * lecture : gardé par le module, il retiendrait chaque jour lu de toutes les adresses servies.
 */
function instantDeParis(valeur: string): { instant?: string; change?: Omit<HeureRefusee, "clause"> } {
  const zone = HEURE_LOCALE.test(valeur) ? zoneOf("Europe/Paris") : null
  if (!zone) return {}
  const lue = readDate("datetime", valeur, { zone })
  if ("value" in lue) return { instant: lue.value }
  if (!lue.clock) return {}
  const { day, time, kind } = lue.clock
  const { before, after, at } = zone.dayOffsets(Date.parse(day))
  const horloge = (decalage: number) => new Date(at + decalage).toISOString().slice(11, 16)
  return { change: { double: kind === "twice", heure: time, jour: day, debut: horloge(Math.min(before, after)), fin: horloge(Math.max(before, after)) } }
}

/** Une borne lue de l'adresse que le champ de sa colonne ne sait pas montrer : un mois, une année, un jour dans une colonne de date et heure. */
export function borneHorsDuChamp(colonne: TableColumn, valeur: string): boolean {
  const lu = isDateType(colonne.type) ? spanOf(colonne.type, valeur) : null
  return lu !== null && lu.precision !== (colonne.type === "date" ? "day" : "instant")
}

/** Une borne d'une colonne nombre, date ou date et heure, telle que le service l'accepte ; `null` sinon. */
function borne(colonne: TableColumn, valeur: string): number | string | null {
  if (colonne.type === "number") {
    const nombre = valeur.trim() === "" ? Number.NaN : Number(valeur.trim().replace(",", "."))
    return Number.isFinite(nombre) ? nombre : null
  }
  if (colonne.type === "date") return spanOf("date", valeur) ? valeur : null
  return borneHorsDuChamp(colonne, valeur) ? valeur : (instantDeParis(valeur).instant ?? null)
}

/** La valeur de H95 d'une clause, contrôlée contre le type de la colonne (AC6) ; `null` : clause illisible. */
function valeurDeH95(colonne: TableColumn, clause: Clause): string | number | boolean | null {
  switch (clause.operation) {
    case "empty":
    case "not_empty":
      return true
    case "contains":
      return clause.valeur.trim() === "" ? null : clause.valeur.trim()
    case "eq":
      if (colonne.type === "bool") return clause.valeur === "true" ? true : clause.valeur === "false" ? false : null
      return (colonne.options ?? []).includes(clause.valeur) ? clause.valeur : null
    default:
      return borne(colonne, clause.valeur)
  }
}

/** Une entrée `f` lue : `<colonne>:<opération>:<valeur>`, la valeur pouvant porter `:` ; `null` si illisible. */
function clauseLue(entree: string, entete: TableHeader): Clause | null {
  const premiere = entree.indexOf(":")
  const seconde = premiere === -1 ? -1 : entree.indexOf(":", premiere + 1)
  const colonne = premiere === -1 ? entree : entree.slice(0, premiere)
  const operation = premiere === -1 ? "" : entree.slice(premiere + 1, seconde === -1 ? undefined : seconde)
  const valeur = seconde === -1 ? "" : entree.slice(seconde + 1)
  const declaree = entete.columns.find((candidate) => candidate.name === colonne)
  const permise = declaree ? operationsDe(declaree).find((candidate) => candidate === operation) : undefined
  if (!declaree || !permise) return null
  const clause = { colonne, operation: permise, valeur: permise === "empty" || permise === "not_empty" ? "" : valeur }
  return valeurDeH95(declaree, clause) === null ? null : clause
}

/** Les clauses de `f` : 30 au plus (H95), une seule par colonne et opération ; le reste est écarté. */
function clausesLues(entrees: readonly string[], entete: TableHeader): { clauses: Clause[]; ignores: boolean } {
  const format = tableScreenParamsSchema.shape.f
  let ignores = entrees.length > MAX_FILTER_CLAUSES
  const clauses: Clause[] = []
  for (const entree of entrees.slice(0, MAX_FILTER_CLAUSES)) {
    const clause = format.safeParse([entree]).success ? clauseLue(entree, entete) : null
    const double = clause !== null && clauses.some((une) => une.colonne === clause.colonne && une.operation === clause.operation)
    if (clause === null || double) ignores = true
    else clauses.push(clause)
  }
  return { clauses, ignores }
}

function triLu(valeur: string | undefined, entete: TableHeader): { tri: Tri | null; ignores: boolean } {
  if (valeur === undefined || valeur === "") return { tri: null, ignores: false }
  const format = tableScreenParamsSchema.shape.sort.safeParse(valeur)
  const colonne = valeur.startsWith("-") ? valeur.slice(1) : valeur
  if (!format.success || !entete.columns.some((une) => une.name === colonne)) return { tri: null, ignores: true }
  return { tri: { colonne, sens: valeur.startsWith("-") ? "desc" : "asc" }, ignores: false }
}

/** `set_aside=1`, sur un tableau à file seulement : ailleurs, aucune ligne n'est mise de côté et le réglage s'écarte. */
function misesDeCoteLues(valeur: string | undefined, entete: TableHeader): { misesDeCote: boolean; ignores: boolean } {
  if (valeur === undefined || valeur === "") return { misesDeCote: false, ignores: false }
  const misesDeCote = entete.lifecycle !== undefined && tableScreenParamsSchema.shape.set_aside.safeParse(valeur).success
  return { misesDeCote, ignores: !misesDeCote }
}

/**
 * Les champs d'un formulaire « Filtrer » (`column`, puis `contains`, `eq`, `min`, `max` et `presence`
 * : `empty` ou `not_empty`) en clauses de cette colonne ; un champ vide ne pose rien, ou garde la borne qu'il ne sait pas
 * montrer (`borneHorsDuChamp`), que le formulaire répète sous le même nom ; une heure double ou absente aussi.
 */
function clausesDuFormulaire(parametres: Parametres, colonne: TableColumn): { clauses: Clause[]; ignores: boolean; heuresRefusees: HeureRefusee[] } {
  const presence = premier(parametres.presence) ?? ""
  const heuresRefusees: HeureRefusee[] = []
  const saisies: Clause[] = SAISIES.flatMap((operation) => {
    const [saisie, gardee] = tous(parametres[CHAMP_DE_L_OPERATION[operation]])
      .filter((une) => une.trim() !== "")
      .map((une): Clause => ({ colonne: colonne.name, operation, valeur: une.trim() }))
    const change = saisie && colonne.type === "datetime" ? instantDeParis(saisie.valeur).change : undefined
    if (change) heuresRefusees.push({ clause: saisie, ...change })
    return (change ? gardee : saisie) ?? []
  })
  const presences: Clause[] = presence === "empty" || presence === "not_empty" ? [{ colonne: colonne.name, operation: presence, valeur: "" }] : []
  const permises = operationsDe(colonne)
  const clauses = [...saisies, ...presences].filter((clause) => permises.includes(clause.operation) && valeurDeH95(colonne, clause) !== null)
  return { clauses, ignores: heuresRefusees.length > 0 || clauses.length < saisies.length + presences.length || (presence !== "" && presences.length === 0), heuresRefusees }
}

/** Les clauses dans la grammaire de H95 : plusieurs opérations d'une colonne se cumulent (ET). */
function filtreDesClauses(clauses: readonly Clause[], entete: TableHeader): FiltreDeLaGrille | undefined {
  if (clauses.length === 0) return undefined
  const filtre: FiltreDeLaGrille = {}
  for (const clause of clauses) {
    const colonne = entete.columns.find((une) => une.name === clause.colonne)
    const valeur = colonne ? valeurDeH95(colonne, clause) : null
    if (colonne && valeur !== null) filtre[clause.colonne] = { ...filtre[clause.colonne], [clause.operation]: valeur }
  }
  return filtre
}

/**
 * Les réglages de la grille lus dans l'adresse (AC4 à AC7) : `q` (100 caractères), `sort`, les clauses
 * de `f`, `set_aside` et `n` (20 à 200) ; une colonne inconnue, une opération qu'un type ne prend pas, une valeur
 * mal typée ou une trente et unième clause sont écartées, et `ignores` le dit. Les champs d'un
 * formulaire « Filtrer » remplacent les clauses de leur colonne ; `aReecrire` demande la redirection.
 */
export function reglagesDepuisLAdresse(parametres: Parametres, entete: TableHeader): ReglagesLus {
  const brut = premier(parametres.q)
  const q = brut === undefined ? { success: true as const, data: undefined } : tableScreenParamsSchema.shape.q.safeParse(brut)
  const tri = triLu(premier(parametres.sort), entete)
  const lues = clausesLues(tous(parametres.f), entete)
  const aside = misesDeCoteLues(premier(parametres.set_aside), entete)
  const n = tableScreenParamsSchema.shape.n.parse(premier(parametres.n))
  let clauses = lues.clauses
  let ignores = !q.success || tri.ignores || lues.ignores || aside.ignores
  let heuresRefusees: HeureRefusee[] = []
  const nomDuFormulaire = premier(parametres.column)
  if (nomDuFormulaire !== undefined) {
    const colonne = entete.columns.find((une) => une.name === nomDuFormulaire)
    const formulaire = colonne ? clausesDuFormulaire(parametres, colonne) : { clauses: [], ignores: true, heuresRefusees: [] }
    const reunies = [...clauses.filter((clause) => clause.colonne !== nomDuFormulaire), ...formulaire.clauses]
    clauses = reunies.slice(0, MAX_FILTER_CLAUSES)
    ignores ||= formulaire.ignores || reunies.length > MAX_FILTER_CLAUSES
    heuresRefusees = formulaire.heuresRefusees
  }
  const texte = q.success && q.data ? q.data : ""
  return { q: texte === "" ? null : texte, tri: tri.tri, clauses, misesDeCote: aside.misesDeCote, heuresRefusees, n, filtre: filtreDesClauses(clauses, entete), ignores, aReecrire: nomDuFormulaire !== undefined }
}

/** Les réglages écrits dans l'adresse, sans `?` : `q`, `sort`, `f` répété, `set_aside`, `n` hors défaut ; `""` sans réglage. */
export function adresseDesReglages(reglages: Reglages): string {
  const recherche = new URLSearchParams()
  if (reglages.q) recherche.set("q", reglages.q)
  if (reglages.tri) recherche.set("sort", `${reglages.tri.sens === "desc" ? "-" : ""}${reglages.tri.colonne}`)
  // Les heures refusées en dernier : au-delà de 30 clauses, c'est elles que la lecture coupe.
  for (const clause of [...reglages.clauses, ...(reglages.heuresRefusees ?? []).map((refusee) => refusee.clause)]) recherche.append("f", `${clause.colonne}:${clause.operation}:${clause.valeur}`)
  if (reglages.misesDeCote) recherche.set("set_aside", "1")
  if (reglages.n !== GRID_PAGE_ROWS) recherche.set("n", String(reglages.n))
  return recherche.toString()
}

/**
 * Les réglages qu'un formulaire GET garde en champs cachés (AC5, AC6) : la recherche (sauf dans le
 * formulaire de recherche), le tri, les clauses des autres colonnes, les mises de côté ; jamais `n`, qui repart à 20.
 */
export function champsGardes(reglages: Reglages, sauf: { recherche?: boolean; colonne?: string } = {}): [string, string][] {
  const clauses = reglages.clauses.filter((clause) => clause.colonne !== sauf.colonne)
  return [...new URLSearchParams(adresseDesReglages({ ...reglages, q: sauf.recherche ? null : reglages.q, clauses, n: GRID_PAGE_ROWS })).entries()]
}

/** Le tri suivant d'un en-tête (AC4) : croissant, puis décroissant sur la colonne déjà triée croissante. */
export function avecTri(reglages: Reglages, colonne: string): Reglages {
  const sens = reglages.tri?.colonne === colonne && reglages.tri.sens === "asc" ? "desc" : "asc"
  return { ...reglages, tri: { colonne, sens } }
}

/** « Charger plus » (AC7) : 20 lignes de plus, 200 au plus. */
export function avecPlus(reglages: Reglages): Reglages {
  return { ...reglages, n: Math.min(reglages.n + GRID_PAGE_ROWS, GRID_ROWS_MAX) }
}

/** Un filtre est posé : une clause de colonne, ou les seules lignes mises de côté. */
export const estFiltre = (reglages: Reglages) => reglages.clauses.length > 0 || reglages.misesDeCote === true

/** « Mises de côté » : ne montre que ces lignes, ou les montre toutes de nouveau ; `n` repart à 20. */
export function basculerMisesDeCote(reglages: Reglages): Reglages {
  return { ...reglages, misesDeCote: !reglages.misesDeCote, n: GRID_PAGE_ROWS }
}

/** « Retirer les filtres » (AC6) : `q` et le tri gardés, `f` et `set_aside` retirés ; une colonne seule pour « Retirer » de son filtre. */
export function sansFiltres(reglages: Reglages, colonne?: string): Reglages {
  if (colonne === undefined) return { ...reglages, clauses: [], misesDeCote: false, n: GRID_PAGE_ROWS }
  return { ...reglages, clauses: reglages.clauses.filter((clause) => clause.colonne !== colonne), n: GRID_PAGE_ROWS }
}

/** « Effacer la recherche » : `q` retiré, filtres et tri gardés. */
export function sansRecherche(reglages: Reglages): Reglages {
  return { ...reglages, q: null, n: GRID_PAGE_ROWS }
}

/** À 200 lignes, « Charger plus » laisse la place à « Affinez… » (AC7). */
export const auMaximum = (reglages: Reglages) => reglages.n >= GRID_ROWS_MAX

/** Une recherche soumise (AC5) : `q` remplacé, coupé à la borne du service, les filtres et le tri gardés ; `n` repart à 20. */
export function avecRecherche(reglages: Reglages, texte: string): Reglages {
  const q = texte.trim().slice(0, GRID_SEARCH_MAX)
  return { ...reglages, q: q === "" ? null : q, n: GRID_PAGE_ROWS }
}

/**
 * L'adresse du tableau pour des réglages, telle qu'un formulaire GET vers `adresse` la construit : les
 * îlots de la grille (E05-S09 partie c2) naviguent par l'hôte vers elle, sans recharger le document.
 */
export function adresseDuTableau(adresse: string, reglages: Reglages): string {
  const recherche = adresseDesReglages(reglages)
  return recherche ? `${adresse}?${recherche}` : adresse
}

/** Les champs d'un formulaire GET en paramètres, comme le navigateur les enverrait : un nom répété devient une liste. */
export function parametresDuFormulaire(donnees: FormData): Parametres {
  const parametres: Record<string, string | string[]> = {}
  for (const [nom, valeur] of donnees.entries()) {
    if (typeof valeur !== "string") continue
    const avant = parametres[nom]
    parametres[nom] = avant === undefined ? valeur : [...(typeof avant === "string" ? [avant] : avant), valeur]
  }
  return parametres
}
