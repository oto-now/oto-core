// Les blocs d'un collage de l'éditeur riche. Des blocs copiés dans cette vue de la page reviennent tels quels, un appel
// d'outil compris. Venus d'ailleurs, chacun est refait des seules clés que son type porte ; un appel d'outil, une ligne
// de tableau, un type inconnu ou une image sans fichier joint ni adresse `https` admise est écarté, et le collage le dit.
import { blockTypeSchema, embedUrlSchema, type BlockType } from "../../../schemas/blocks"
import { calloutTone, fenceLanguage } from "../../../schemas/blocks-words"
import type { BlocEdite } from "../editeur/modele"
import { sansInvisiblesPartout } from "./invisibles"

type Donnees = Record<string, unknown>

/**
 * Les blocs retenus d'un collage, ceux qui attendent une confirmation (une image ou un cadre d'un autre site), combien
 * sont écartés, et si l'affichage choisi d'un contenu cité n'est pas repris.
 */
export type BlocsColles = { blocs: BlocEdite[]; exterieurs: BlocEdite[]; ecartes: number; vueRetiree: boolean }

/** Un cadre, ou une image sans fichier joint : la lire appelle un autre site, à chaque lecteur de la page. */
const estExterieur = (bloc: BlocEdite): boolean => bloc.type === "embed" || (bloc.type === "image" && !bloc.data.file_id && typeof bloc.data.src === "string" && bloc.data.src !== "")

const estObjet = (valeur: unknown): valeur is Donnees => typeof valeur === "object" && valeur !== null && !Array.isArray(valeur)

/** Les clés de `data` reprises d'un bloc collé, par type ; un type absent est écarté. */
const CLES_REPRISES: Partial<Record<BlockType, readonly string[]>> = {
  heading: ["level"],
  paragraph: [],
  list: ["items", "ordered", "start"],
  checklist: ["items"],
  code: ["language"],
  mermaid: [],
  image: ["src", "file_id", "alt", "width"],
  callout: ["tone"],
  reference: ["path"],
  simple_table: ["columns", "rows", "align"],
  divider: [],
  toggle: ["summary"],
  file: ["file_id", "name", "size", "mime"],
  embed: ["url", "height"],
}

/** Un mot gardé sous `cle`, ou rien quand il est vide. */
const mot = (cle: string, valeur: string): Donnees => (valeur === "" ? {} : { [cle]: valeur })

/**
 * Une image collée : un fichier joint (`file_id`, sans `src`), ou une adresse `https` comme celle d'un cadre
 * (`embedUrlSchema`), sans parenthèse non plus. Le collage seul le demande : un bloc déjà écrit n'est pas concerné.
 */
function imageAdmise({ src, file_id }: Donnees): boolean {
  if (src === undefined) return typeof file_id === "string" && file_id !== ""
  return typeof src === "string" && embedUrlSchema.safeParse(src).success && !/[()]/.test(src)
}

function donneesReprises(type: BlockType, cles: readonly string[], data: Donnees): Donnees {
  if (type === "code") return mot("language", fenceLanguage(data.language))
  if (type === "callout") return mot("tone", calloutTone(data.tone))
  const reprises = Object.fromEntries(cles.filter((cle) => Object.hasOwn(data, cle)).map((cle) => [cle, data[cle]]))
  if (type !== "checklist" || !Array.isArray(reprises.items)) return reprises
  return { items: reprises.items.map((item: unknown) => (estObjet(item) ? { text: item.text, checked: item.checked } : item)) }
}

/** Le bloc refait d'un bloc collé, sans identité ; `null` s'il est écarté. */
function blocRepris(lu: unknown): BlocEdite | null {
  if (!estObjet(lu)) return null
  const type = blockTypeSchema.safeParse(lu.type)
  const cles = type.success ? CLES_REPRISES[type.data] : undefined
  if (!type.success || !cles) return null
  const data = donneesReprises(type.data, cles, estObjet(lu.data) ? lu.data : {})
  if (type.data === "image" && !imageAdmise(data)) return null
  return { type: type.data, text: typeof lu.text === "string" ? lu.text : null, data, key: null }
}

/**
 * Les blocs lus d'un presse-papiers d'oto ; `null` si ce n'en est pas un. `copie` : ce que cette vue a copié en dernier ;
 * les mêmes données, à l'octet, reviennent telles quelles.
 */
export function blocsColles(donnees: string, copie: string | undefined): BlocsColles | null {
  if (donnees === "") return null
  let lus: unknown
  try {
    lus = JSON.parse(donnees)
  } catch {
    return null
  }
  if (!Array.isArray(lus)) return null
  if (donnees === copie) return { blocs: lus as BlocEdite[], exterieurs: [], ecartes: 0, vueRetiree: false }
  const blocs = lus.map((lu) => blocRepris(sansInvisiblesPartout(lu))).filter((bloc) => bloc !== null)
  const vueRetiree = lus.some((lu) => estObjet(lu) && lu.type === "reference" && estObjet(lu.data) && lu.data.view !== undefined)
  return { blocs: blocs.filter((bloc) => !estExterieur(bloc)), exterieurs: blocs.filter(estExterieur), ecartes: lus.length - blocs.length, vueRetiree }
}

/**
 * Un HTML collé se lit par ses seules balises (`parseHTML` du schéma) : l'attribut où ProseMirror range le contexte de
 * sa copie n'est plus reconnu, le même mot écrit dans un texte reste tel quel (`&#115;` est un « s »). Une copie d'oto
 * passe par ses blocs.
 */
export const htmlSansContexte = (html: string): string => html.replace(/(data-pm-)s(lice)/gi, "$1&#115;$2")
