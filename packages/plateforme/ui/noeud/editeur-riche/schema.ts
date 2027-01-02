// Le schéma du document d'une page dans l'éditeur riche (étape 1, `docs/conception/editeur-de-blocs.md`, ADR-021
// variante F) : un seul document ProseMirror par page, chaque bloc d'oto un nœud de premier niveau qui garde son `id`,
// sa référence, sa révision, sa clé et ses données. Les blocs de texte (Texte, titre, citation, code, diagramme) ont
// leur contenu dans le document, et depuis l'étape 3 les listes et les listes à cocher, élément par élément ; les
// autres sont des atomes qui portent leur bloc tel qu'il a été servi. Les marques
// sont celles que lit `ui/noeud/en-ligne.ts`, avec ce qui les écrit (bord, forme d'un lien, échappement), pour que
// l'écrivain (`ecriture.ts`) rende le texte à l'octet. Sans vue : ni React ni DOM monté ici.
//
// Les règles de lecture du HTML (`parseHTML`) sont celles du collage (décision du 17/12/2026) : seules les marques et
// les blocs de texte, les listes et les tableaux de données passent, un lien n'est gardé que vers une adresse web que
// relit `en-ligne.ts`, et aucun attribut de bloc (identité, données) ne se lit du HTML collé : un tableau simple est
// refait du seul texte de ses cellules (`html-colle.ts`).
import { getSchema, Mark, Node, type Attribute, type MarkConfig, type NodeConfig } from "@tiptap/core"
import type { Schema } from "@tiptap/pm/model"
import { fenceLanguage } from "../../../schemas/blocks-words"
import { segmentsEnLigne, titreDuLien } from "../en-ligne"
import { celluleSeule, tableauDuHtml } from "./html-colle"

/** Le groupe des nœuds de premier niveau : un par bloc d'oto. Distinct de tout nom de nœud, qu'une expression de contenu lirait d'abord. */
const GROUPE_DES_BLOCS = "blocs"

/** Le nœud d'un bloc qui n'est pas un bloc de texte : un atome qui porte le bloc servi. */
export const BLOC_ATOME = "blocAtome"

/** Les types de blocs dont le texte est dans le document ; tout autre type est un atome (`bloc`). */
export const BLOCS_DE_TEXTE: ReadonlySet<string> = new Set(["paragraph", "heading", "callout", "code", "mermaid"])

/** Les blocs de texte dont le contenu est du code : leur texte est leur source, sans marque. */
export const BLOCS_DE_CODE: ReadonlySet<string> = new Set(["code", "mermaid"])

/** Les blocs faits d'éléments (étape 3) : chaque élément, et chaque sous-liste d'une liste, est dans le document. */
export const BLOCS_DE_LISTE: ReadonlySet<string> = new Set(["list", "checklist"])

/** L'élément d'une liste, et la case d'une liste à cocher : une ligne de texte, puis, pour un élément, sa sous-liste. */
export const ELEMENT_DE_LISTE = "elementDeListe"
export const CASE_A_COCHER = "caseACocher"

/** Un attribut gardé dans le document, jamais rendu dans le DOM ni lu du HTML collé. */
const garde = (defaut: unknown, suitLaScission = true): Attribute => ({ default: defaut, rendered: false, parseHTML: () => null, keepOnSplit: suitLaScission })

/**
 * L'identité d'un bloc servi (`id`, `ref`, `revision`, `cle`) ne suit pas une scission : le morceau neuf est un bloc neuf.
 * `donnees` est le `data` du bloc, clés inconnues comprises, gardé tel quel.
 */
const attributsDuBloc = (): Record<string, Attribute> => ({
  id: garde(null, false),
  ref: garde(null, false),
  revision: garde(null, false),
  cle: garde(null, false),
  donnees: garde({}),
})

/** `ecrit` se relit en un seul lien vers l'adresse web `adresse`, par la lecture de `en-ligne.ts`. */
export function seLitEnLien(ecrit: string, adresse: string): boolean {
  const lus = segmentsEnLigne(ecrit)
  return lus.length === 1 && lus[0].genre === "web" && lus[0].adresse === adresse
}

/**
 * L'adresse d'un lien, si `en-ligne.ts` la relit telle quelle en adresse web, nue ou entre chevrons (`http://` ou
 * `https://`, sans blanc) ; `null` sinon : `javascript:`, `data:` et toute autre adresse ne deviennent jamais un lien
 * (`security-patterns.md § XSS Prevention`).
 */
export function adresseSure(adresse: unknown): string | null {
  if (typeof adresse !== "string" || adresse === "") return null
  return seLitEnLien(adresse, adresse) || seLitEnLien(`<${adresse}>`, adresse) ? adresse : null
}

/** Le niveau d'un titre collé : `h1` et `h2` un grand titre (niveau 1), puis un niveau par balise, 5 au plus. */
const niveauDeLaBalise = (element: HTMLElement) => Math.min(Math.max(Number(element.tagName.slice(1)) - 1, 1), 5)

const Document = Node.create({ name: "doc", topNode: true, content: `${GROUPE_DES_BLOCS}+` })

const Texte = Node.create({ name: "text", group: "inline" })

const Paragraphe = Node.create({
  name: "paragraph",
  group: GROUPE_DES_BLOCS,
  content: "inline*",
  addAttributes: attributsDuBloc,
  // Les cellules d'un tableau qui ne fait pas un tableau simple : chacune son Texte.
  parseHTML: () => [{ tag: "p" }, ...["td", "th"].map((tag) => ({ tag, getAttrs: (element: HTMLElement) => celluleSeule(element) && null }))],
  renderHTML: () => ["p", 0],
})

const Titre = Node.create({
  name: "heading",
  group: GROUPE_DES_BLOCS,
  content: "inline*",
  defining: true,
  addAttributes: () => ({ ...attributsDuBloc(), donnees: { ...garde({ level: 1 }), parseHTML: (element) => ({ level: niveauDeLaBalise(element) }) } }),
  parseHTML: () => ["h1", "h2", "h3", "h4", "h5", "h6"].map((tag) => ({ tag })),
  renderHTML: ({ node }) => [`h${Math.min(Number(node.attrs.donnees?.level ?? 1) + 1, 6)}`, 0],
})

const Citation = Node.create({
  name: "callout",
  group: GROUPE_DES_BLOCS,
  content: "inline*",
  defining: true,
  addAttributes: attributsDuBloc,
  parseHTML: () => [{ tag: "blockquote" }],
  renderHTML: () => ["blockquote", 0],
})

/** Le langage d'un bloc de code collé, lu de la classe `language-…` de son `<code>`, comme l'écrivent les sites. */
function langageDuCode(element: HTMLElement): Record<string, unknown> {
  const classe = [...(element.querySelector("code")?.classList ?? [])].find((nom) => nom.startsWith("language-"))
  const langage = fenceLanguage(classe?.slice("language-".length))
  return langage ? { language: langage } : {}
}

const Code = Node.create({
  name: "code",
  group: GROUPE_DES_BLOCS,
  content: "text*",
  marks: "",
  code: true,
  defining: true,
  addAttributes: () => ({ ...attributsDuBloc(), donnees: { ...garde({}), parseHTML: langageDuCode } }),
  parseHTML: () => [{ tag: "pre", preserveWhitespace: "full" }],
  renderHTML: () => ["pre", ["code", 0]],
})

const Diagramme = Node.create({
  name: "mermaid",
  group: GROUPE_DES_BLOCS,
  content: "text*",
  marks: "",
  code: true,
  defining: true,
  addAttributes: attributsDuBloc,
  renderHTML: () => ["pre", { "data-diagramme": "" }, ["code", 0]],
})

/** Le premier numéro d'une liste numérotée collée, lu de son attribut `start` quand il dépasse 1. */
function numerotationCollee(element: HTMLElement): Record<string, unknown> {
  if (element.tagName !== "OL") return {}
  const debut = Number(element.getAttribute("start"))
  return Number.isInteger(debut) && debut > 1 ? { ordered: true, start: debut } : { ordered: true }
}

/**
 * Une liste, à puces ou numérotée, et chacune de ses sous-listes : un bloc `list` au premier niveau, une sous-liste
 * dans un élément. `donnees` : le `data` du bloc sans ses `items` (`ordered`, `start`, clés inconnues) ; d'une
 * sous-liste, sa numérotation (`ordered`, `start`). Un `<ul>` ou un `<ol>` collé devient une liste.
 */
const Liste = Node.create({
  name: "list",
  group: GROUPE_DES_BLOCS,
  content: `${ELEMENT_DE_LISTE}+`,
  addAttributes: () => ({ ...attributsDuBloc(), donnees: { ...garde({}), parseHTML: numerotationCollee } }),
  parseHTML: () => [{ tag: "ul" }, { tag: "ol" }],
  renderHTML: ({ node }) => {
    const donnees = (node.attrs.donnees ?? {}) as Record<string, unknown>
    if (donnees.ordered !== true) return ["ul", 0]
    return ["ol", typeof donnees.start === "number" ? { start: String(donnees.start) } : {}, 0]
  },
})

/** Un élément de liste : sa ligne, un Texte sans identité, puis sa sous-liste s'il en a une. */
const ElementDeListe = Node.create({
  name: ELEMENT_DE_LISTE,
  content: "paragraph list?",
  defining: true,
  parseHTML: () => [{ tag: "li" }],
  renderHTML: () => ["li", 0],
})

/** Une liste à cocher : ses cases, jamais lue du HTML collé. `donnees` : son `data` sans ses `items`. */
const ListeACocher = Node.create({
  name: "checklist",
  group: GROUPE_DES_BLOCS,
  content: `${CASE_A_COCHER}+`,
  addAttributes: attributsDuBloc,
  renderHTML: () => ["ul", { "data-cases": "" }, 0],
})

/** Une case : sa ligne, son état, et les autres clés de son élément, gardées ; une case scindée naît décochée. */
const CaseACocher = Node.create({
  name: CASE_A_COCHER,
  content: "paragraph",
  defining: true,
  addAttributes: () => ({ coche: garde(false, false), reste: garde({}, false) }),
  renderHTML: ({ node }) => ["li", { "data-coche": String(node.attrs.coche === true) }, 0],
})

/** Tout autre bloc (tableau, repli, image, fichier, cadre, référence, appel, séparateur, inconnu) : un atome qui le porte tel quel. */
const BlocAtome = Node.create({
  name: BLOC_ATOME,
  group: GROUPE_DES_BLOCS,
  atom: true,
  selectable: true,
  addAttributes: () => ({ ...attributsDuBloc(), type: garde("paragraph"), texte: garde(null) }),
  parseHTML: () => [
    {
      tag: "table",
      getAttrs: (element) => {
        const tableau = tableauDuHtml(element as HTMLTableElement)
        return tableau ? { type: "simple_table", donnees: tableau } : false
      },
    },
  ],
  renderHTML: ({ node }) => ["div", { "data-bloc": String(node.attrs.type) }],
})

/** Un saut de ligne, et ce qui l'écrit : `\n`, `<br>`, `<br/>`… ; `null` pour un saut tapé, écrit selon son bloc. */
const Saut = Node.create({
  name: "saut",
  group: "inline",
  inline: true,
  selectable: false,
  addAttributes: () => ({ ecrit: garde(null) }),
  parseHTML: () => [{ tag: "br" }],
  renderHTML: () => ["br"],
})

/** Une page citée (`[[chemin#clé|libellé]]`), d'un tenant ; `ecrit` : le lien tel qu'il est écrit, `null` pour un lien posé. */
const LienDePage = Node.create({
  name: "lienDePage",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({ chemin: garde(""), reference: garde(null), libelle: garde(""), ecrit: garde(null) }),
  renderHTML: ({ node }) => ["span", { "data-lien-de-page": String(node.attrs.chemin) }, titreDuLien({ chemin: String(node.attrs.chemin), libelle: String(node.attrs.libelle) })],
})

/** Les marques de forme : leur bord écrit (`**`, `*`, `_`, `~~`) et leur rang d'imbrication (0 dehors, 1 dedans). */
const attributsDeForme = (bord: string | null): Record<string, Attribute> => ({ bord: garde(bord), rang: garde(0) })

const Gras = Mark.create({
  name: "gras",
  addAttributes: () => attributsDeForme("**"),
  parseHTML: () => [
    { tag: "strong" },
    // Google Docs enveloppe tout le texte collé dans un `<b style="font-weight: normal">`.
    { tag: "b", getAttrs: (element) => element.style.fontWeight !== "normal" && null },
    { style: "font-weight", getAttrs: (valeur) => /^(bold(er)?|[6-9]\d{2})$/.test(valeur) && null },
  ],
  renderHTML: () => ["strong", 0],
})

const Italique = Mark.create({
  name: "italique",
  addAttributes: () => attributsDeForme(null),
  parseHTML: () => [{ tag: "em" }, { tag: "i" }, { style: "font-style=italic" }],
  renderHTML: () => ["em", 0],
})

const Barre = Mark.create({
  name: "barre",
  addAttributes: () => attributsDeForme("~~"),
  parseHTML: () => [{ tag: "s" }, { tag: "del" }, { tag: "strike" }, { style: "text-decoration", getAttrs: (valeur) => valeur.includes("line-through") && null }],
  renderHTML: () => ["s", 0],
})

/** Le code en ligne et les accents graves qui le bordent (`` ` ``, ` `` `…) ; `null` pour un code posé. */
const CodeEnLigne = Mark.create({
  name: "codeEnLigne",
  code: true,
  excludes: "lien echappement",
  addAttributes: () => ({ delimiteur: garde(null) }),
  parseHTML: () => [{ tag: "code" }],
  renderHTML: () => ["code", 0],
})

/** Un lien vers une adresse web, et sa forme écrite : `markdown` (`[texte](https://…)`), `chevrons` (`<https://…>`) ou `nu`. */
const Lien = Mark.create({
  name: "lien",
  inclusive: false,
  excludes: "codeEnLigne echappement",
  addAttributes: () => ({
    href: { default: null, rendered: false, parseHTML: (element) => adresseSure(element.getAttribute("href")) },
    forme: garde("markdown"),
  }),
  parseHTML: () => [{ tag: "a[href]", getAttrs: (element) => adresseSure(element.getAttribute("href")) !== null && null }],
  renderHTML: ({ mark }) => {
    const href = adresseSure(mark.attrs.href)
    return ["a", href ? { href, rel: "noopener noreferrer nofollow", target: "_blank" } : {}, 0]
  },
})

/** Un caractère écrit échappé (`\*`, `\_`, `\\`…) : il se lit seul, et se réécrit échappé. Jamais lu du HTML. */
const Echappement = Mark.create({
  name: "echappement",
  inclusive: false,
  excludes: "lien codeEnLigne",
  renderHTML: () => ["span", 0],
})

/** Les extensions du schéma, dans l'ordre où les marques s'imbriquent par défaut. */
const EXTENSIONS_DU_DOCUMENT = [
  Document,
  Texte,
  Paragraphe,
  Titre,
  Citation,
  Code,
  Diagramme,
  Liste,
  ElementDeListe,
  ListeACocher,
  CaseACocher,
  BlocAtome,
  Saut,
  LienDePage,
  Gras,
  Italique,
  Barre,
  Lien,
  CodeEnLigne,
  Echappement,
]

/**
 * Ce que la vue (étape 3, `extensions-de-la-vue.tsx`) ajoute à une extension, par son nom : son rendu dans l'éditeur, sa
 * vue de nœud, son clavier, ses règles de saisie. Jamais son contenu ni ses attributs : la vue et ce module lisent le
 * même document.
 */
export type Surcharges = Readonly<Record<string, Partial<NodeConfig> | Partial<MarkConfig>>>

/** Les extensions du document, chacune avec ce que la vue lui ajoute, dans l'ordre du schéma. */
export function extensionsDuDocument(surcharges: Surcharges = {}): (Node | Mark)[] {
  return EXTENSIONS_DU_DOCUMENT.map((extension) => {
    const surcharge = surcharges[extension.name]
    if (!surcharge) return extension
    return extension instanceof Node ? extension.extend(surcharge as Partial<NodeConfig>) : extension.extend(surcharge as Partial<MarkConfig>)
  })
}

let schema: Schema | null = null

/** Le schéma du document d'une page, construit une fois. */
export function schemaDuDocument(): Schema {
  schema ??= getSchema(EXTENSIONS_DU_DOCUMENT)
  return schema
}
