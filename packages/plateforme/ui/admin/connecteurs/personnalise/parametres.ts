// Les paramètres d'une fonction, lus dans le schéma de ce qu'elle attend : leur nom, leur type en clair, s'ils sont
// obligatoires et leur description ; et ce qu'un nouveau document y change. Sans ce module, la personne cocherait une
// fonction sans voir ce que l'assistant y enverra, et sa carte lirait le schéma elle-même. Pur ; tout est du texte écrit par
// un tiers, jamais du balisage.

type Schema = Record<string, unknown>

export type Parametre = {
  /** Son chemin : `lines[].sku` pour un champ d'une liste d'objets. */
  chemin: string
  type: string
  obligatoire: boolean
  description: string
  /** Tout ce qui le décrit, à comparer d'une version à l'autre. */
  empreinte: string
}

export type Changement = "ajoute" | "retire" | "reecrit"
export type ParametreCompare = Parametre & { changement: Changement | null }

/** Jusqu'où descendre dans un objet, et combien de lignes lire au plus. */
const PROFONDEUR_MAX = 4
const LIGNES_MAX = 200
const VALEURS_MONTREES = 8

const TYPES: Readonly<Record<string, string>> = { string: "texte", integer: "nombre entier", number: "nombre", boolean: "oui ou non", array: "liste", object: "objet", null: "vide" }

const objet = (valeur: unknown): Schema => (typeof valeur === "object" && valeur !== null && !Array.isArray(valeur) ? { ...valeur } : {})
const liste = (valeur: unknown): unknown[] => (Array.isArray(valeur) ? valeur : [])

function typeDe(schema: Schema): string {
  const valeurs = liste(schema.enum)
  if (valeurs.length > 0) return `au choix : ${valeurs.slice(0, VALEURS_MONTREES).map(String).join(", ")}${valeurs.length > VALEURS_MONTREES ? "…" : ""}`
  const types = (Array.isArray(schema.type) ? schema.type : [schema.type]).filter((type) => typeof type === "string")
  if (types.length === 0) return ["oneOf", "anyOf"].some((mot) => liste(schema[mot]).length > 0) ? "plusieurs formes" : Object.hasOwn(schema, "properties") ? TYPES.object : "sans type précis"
  return types.map((type) => (type === "array" ? `liste (${typeDe(objet(schema.items))})` : (TYPES[type] ?? type))).join(" ou ")
}

/** Un schéma en texte, ses clés rangées : la base ne garde pas leur ordre. `sauf` : les parties lues ligne à ligne. */
function empreinteDe(valeur: unknown, sauf: readonly string[] = []): string {
  if (Array.isArray(valeur)) return `[${valeur.map((un) => empreinteDe(un)).join(",")}]`
  if (typeof valeur !== "object" || valeur === null) return JSON.stringify(valeur) ?? ""
  const parties = Object.entries(valeur).filter(([cle, un]) => un !== undefined && !sauf.includes(cle))
  return `{${parties.sort(([a], [b]) => (a < b ? -1 : 1)).map(([cle, un]) => `${JSON.stringify(cle)}:${empreinteDe(un)}`).join(",")}}`
}

/** Les paramètres d'une entrée, ceux d'un objet après lui. */
export function parametresDe(entree: unknown): Parametre[] {
  const lignes: Parametre[] = []
  const lire = (schema: Schema, prefixe: string, profondeur: number) => {
    const obligatoires = liste(schema.required)
    for (const [nom, valeur] of Object.entries(objet(schema.properties))) {
      if (lignes.length >= LIGNES_MAX) return
      const sien = objet(valeur)
      const element = objet(sien.items)
      const enListe = Object.hasOwn(element, "properties")
      const dedans = profondeur < PROFONDEUR_MAX && (enListe || Object.hasOwn(sien, "properties"))
      const obligatoire = obligatoires.includes(nom)
      const empreinte = `${obligatoire} ${empreinteDe(sien, dedans ? ["items", "properties", "required"] : [])}`
      lignes.push({ chemin: `${prefixe}${nom}`, type: typeDe(sien), obligatoire, description: typeof sien.description === "string" ? sien.description : "", empreinte })
      if (dedans) lire(enListe ? element : sien, `${prefixe}${nom}${enListe ? "[]" : ""}.`, profondeur + 1)
    }
  }
  lire(objet(entree), "", 1)
  return lignes
}

/** Combien une entrée a de paramètres, sans compter les champs d'un objet. */
export const nombreDeParametres = (entree: unknown): number => Object.keys(objet(objet(entree).properties)).length

/** Ceux d'une nouvelle entrée, chacun avec ce qui change depuis l'ancienne ; les changés et les retirés d'abord. */
export function parametresCompares(avant: unknown, apres: unknown): ParametreCompare[] {
  const anciens = new Map(parametresDe(avant).map((un) => [un.chemin, un]))
  const nouveaux = parametresDe(apres).map((un): ParametreCompare => {
    const ancien = anciens.get(un.chemin)
    anciens.delete(un.chemin)
    return { ...un, changement: !ancien ? "ajoute" : ancien.empreinte === un.empreinte ? null : "reecrit" }
  })
  const retires = [...anciens.values()].map((un): ParametreCompare => ({ ...un, changement: "retire" }))
  return [...nouveaux.filter(({ changement }) => changement), ...retires, ...nouveaux.filter(({ changement }) => !changement)]
}
