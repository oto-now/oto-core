import { DOMParser, DOMSerializer, Fragment, type Node as Noeud } from "@tiptap/pm/model"
import { EditorState } from "@tiptap/pm/state"
import { describe, expect, it } from "vitest"
import type { BlocEdite } from "../../packages/plateforme/ui/noeud/editeur/modele"
import { blocDuNoeud, documentDesBlocs, noeudDuBloc, operationsDuDocument } from "../../packages/plateforme/ui/noeud/editeur-riche/document"
import { BLOC_ATOME, schemaDuDocument } from "../../packages/plateforme/ui/noeud/editeur-riche/schema"
import { DOCUMENT_CASES } from "../helpers/block-cases"

// Le document d'une page dans l'éditeur riche (étape 1) : un nœud par bloc, qui garde son identité et ses données ; le
// document en opérations par bloc de la file actuelle, avec les révisions lues ; un bloc non touché n'est jamais
// réécrit. Le HTML collé se lit par le schéma : seules les marques et les blocs de texte d'oto passent, jamais une
// identité de bloc ni un lien qui n'est pas une adresse web.

const schema = schemaDuDocument()
const idDe = (rang: number) => `00000000-0000-4000-8000-${String(rang).padStart(12, "0")}`

/** Des blocs servis : chacun son `id`, sa référence et sa révision. */
const servis = (blocs: Omit<BlocEdite, "id" | "ref" | "revision">[]): BlocEdite[] =>
  blocs.map((bloc, rang) => ({ ...bloc, id: idDe(rang), ref: idDe(rang).slice(-8), revision: rang + 2 }))

const texte = (text: string, key: string | null = null): Omit<BlocEdite, "id" | "ref" | "revision"> => ({ type: "paragraph", text, data: {}, key })

/** Le document après une transaction sur son état. */
function apres(doc: Noeud, changer: (etat: EditorState) => EditorState["tr"]): Noeud {
  const etat = EditorState.create({ doc })
  return etat.apply(changer(etat)).doc
}

/** La position du début du contenu du bloc de rang `rang`. */
const dans = (doc: Noeud, rang: number) => {
  let position = 0
  for (let un = 0; un < rang; un++) position += doc.child(un).nodeSize
  return position + 1
}

describe("documentDesBlocs and operationsDuDocument", () => {
  // Les seize types, valides, avec des textes qui ne se réécriraient pas à l'octet (deux gras accolés fusionnent).
  const TOUS = servis([
    // Un cas valide a un `data` objet, que `BlockCase` type en `unknown` : `blockInputSchema` l'a lu.
    ...DOCUMENT_CASES.filter((cas) => cas.valid).map(({ block }) => ({ type: String(block.type), text: typeof block.text === "string" ? block.text : null, data: (block.data ?? {}) as Record<string, unknown>, key: typeof block.key === "string" ? block.key : null })),
    texte("**a****b** et [a](https://x.fr)[b](https://x.fr)"),
    { type: "row", text: null, data: { montant: 12 }, key: "P-9" },
    { type: "inconnu", text: "texte", data: { a: 1 }, key: null },
  ])

  it("should build a valid document, one node per block, and send nothing for a page nobody touched", () => {
    const doc = documentDesBlocs(TOUS, schema)
    doc.check()
    expect({ noeuds: doc.childCount, types: new Set(TOUS.map((bloc) => bloc.type)).size, envoi: operationsDuDocument(doc, TOUS) }).toEqual({ noeuds: TOUS.length, types: 17, envoi: { operations: [], retenus: [] } })
  })

  it("should give every block back from its node, identity, text and data included", () => {
    // Le Texte aux gras accolés se réécrirait en un seul gras : il est retiré ici, et ne part jamais tant qu'on n'y touche pas.
    const fideles = TOUS.filter((bloc) => !bloc.text?.startsWith("**a****b**"))
    expect(fideles.map((bloc) => blocDuNoeud(noeudDuBloc(bloc, schema)))).toEqual(fideles.map((bloc) => ({ ...bloc, text: bloc.text ?? (["paragraph", "heading", "callout", "code", "mermaid"].includes(bloc.type) ? "" : null) })))
  })

  it("should build an empty page as one new empty Texte, which sends nothing", () => {
    const doc = documentDesBlocs([], schema)
    expect({ json: doc.toJSON(), envoi: operationsDuDocument(doc, []) }).toEqual({ json: { type: "doc", content: [{ type: "paragraph", attrs: { id: null, ref: null, revision: null, cle: null, donnees: {} } }] }, envoi: { operations: [], retenus: [] } })
  })

  const PAGE = servis([texte("Un"), texte("Deux **gras**", "deux"), { type: "heading", text: "Titre", data: { level: 1 }, key: null }, texte("Quatre")])
  const doc = documentDesBlocs(PAGE, schema)
  const nouveau = (text: string) => noeudDuBloc({ type: "paragraph", text, data: {}, key: null }, schema)
  const avecLesNoeuds = (noeuds: Noeud[]) => schema.nodes.doc.create(null, noeuds)
  const enfants = (de: Noeud) => Array.from({ length: de.childCount }, (_, rang) => de.child(rang))

  it("should send what each gesture changed, in the order the service applies it", () => {
    const [un, deux, titre, quatre] = enfants(doc)
    const CAS: [string, Noeud][] = [
      ["typed", apres(doc, (etat) => etat.tr.insertText(" et trois", dans(doc, 1) + "Deux".length))],
      ["marked", apres(doc, (etat) => etat.tr.addMark(dans(doc, 0), dans(doc, 0) + 2, schema.marks.italique.create()))],
      ["restyled", apres(doc, (etat) => etat.tr.setNodeMarkup(dans(doc, 0) - 1, schema.nodes.heading, { ...un.attrs, donnees: { level: 2 } }))],
      ["removed", avecLesNoeuds([un, titre, quatre])],
      ["moved", avecLesNoeuds([deux, titre, quatre, un])],
      ["inserted", avecLesNoeuds([nouveau("Zéro"), un, nouveau("A"), nouveau("B"), deux, titre, quatre])],
      ["copied", avecLesNoeuds([un, deux, titre, quatre, deux])],
      ["split", apres(doc, (etat) => etat.tr.split(dans(doc, 3) + 2))],
      ["empty new block", avecLesNoeuds([un, deux, nouveau(""), titre, quatre])],
      ["typed then erased", apres(apres(doc, (etat) => etat.tr.insertText("x", dans(doc, 0))), (etat) => etat.tr.delete(dans(doc, 0), dans(doc, 0) + 1))],
    ]
    const revision = (rang: number) => rang + 2
    expect(Object.fromEntries(CAS.map(([nom, change]) => [nom, operationsDuDocument(change, PAGE).operations]))).toEqual({
      typed: [{ op: "replace_block", block: idDe(1), revision: revision(1), input: { type: "paragraph", text: "Deux et trois **gras**", data: {}, key: "deux" } }],
      marked: [{ op: "replace_block", block: idDe(0), revision: revision(0), input: { type: "paragraph", text: "*Un*", data: {} } }],
      restyled: [{ op: "replace_block", block: idDe(0), revision: revision(0), input: { type: "heading", text: "Un", data: { level: 2 } } }],
      removed: [{ op: "delete_block", block: idDe(1), revision: revision(1) }],
      moved: [{ op: "move_block", block: idDe(0), after_block: idDe(3) }],
      // Une suite de blocs neufs part de la fin vers le début, chacun juste après son ancre : elle garde son ordre.
      inserted: [
        { op: "insert_after", block: idDe(0), input: { type: "paragraph", text: "B", data: {} } },
        { op: "insert_after", block: idDe(0), input: { type: "paragraph", text: "A", data: {} } },
        { op: "insert_after", input: { type: "paragraph", text: "Zéro", data: {} } },
      ],
      // La copie d'un bloc est un bloc neuf, sans sa clé.
      copied: [{ op: "insert_after", block: idDe(3), input: { type: "paragraph", text: "Deux **gras**", data: {} } }],
      // Un bloc scindé garde son `id` dans sa première moitié ; la seconde est un bloc neuf.
      split: [
        { op: "replace_block", block: idDe(3), revision: revision(3), input: { type: "paragraph", text: "Qu", data: {} } },
        { op: "insert_after", block: idDe(3), input: { type: "paragraph", text: "atre", data: {} } },
      ],
      "empty new block": [],
      "typed then erased": [],
    })
  })

  it("should send a new reference posed by a gesture, but never a new empty table", () => {
    const [un, deux, titre, quatre] = enfants(doc)
    const reference = noeudDuBloc({ type: "reference", text: null, data: { path: "rh/accueil/equipe" }, key: null }, schema)
    const tableauVide = noeudDuBloc({ type: "simple_table", text: null, data: { columns: ["", ""], rows: [["", ""]] }, key: null }, schema)
    expect(operationsDuDocument(avecLesNoeuds([un, reference, tableauVide, deux, titre, quatre]), PAGE).operations).toEqual([
      { op: "insert_after", block: idDe(0), input: { type: "reference", data: { path: "rh/accueil/equipe" } } },
    ])
  })

  it("should hold back a block the editor would refuse, with its message, and send the others", () => {
    const vide = apres(doc, (etat) => etat.tr.delete(dans(doc, 2), dans(doc, 2) + "Titre".length).insertText("!", dans(doc, 0)))
    expect(operationsDuDocument(vide, PAGE)).toEqual({
      operations: [{ op: "replace_block", block: idDe(0), revision: 2, input: { type: "paragraph", text: "!Un", data: {} } }],
      retenus: [{ rang: 2, message: "Un titre ne peut pas être vide." }],
    })
  })
})

describe("an image whose address the service would refuse", () => {
  const image = (src: string): Omit<BlocEdite, "id" | "ref" | "revision"> => ({ type: "image", text: null, data: { src, alt: "" }, key: null })

  it("should hold back one the page no longer carries, and send one it still carries", () => {
    const blocs = servis([texte("Avant"), image("http://exemple.test/a.png")])
    const doc = documentDesBlocs(blocs, schema)
    const restauree = operationsDuDocument(doc, blocs.slice(0, 1))
    const recollee = apres(doc, (etat) => etat.tr.insert(etat.doc.content.size, etat.doc.child(1)))
    expect({ restauree: [restauree.operations, restauree.retenus.map((retenu) => retenu.rang)], recollee: operationsDuDocument(recollee, blocs).retenus }).toEqual({ restauree: [[], [1]], recollee: [] })
  })
})

describe("the document schema", () => {
  /** Le document que donne un collage de ce HTML, en blocs. */
  function colle(html: string): BlocEdite[] {
    const conteneur = document.createElement("div")
    conteneur.innerHTML = html
    const doc = DOMParser.fromSchema(schema).parse(conteneur)
    return enfants(doc).map((noeud) => blocDuNoeud(noeud))
  }
  const enfants = (de: Noeud) => Array.from({ length: de.childCount }, (_, rang) => de.child(rang))

  it("should keep only oto's marks and text blocks from pasted HTML, never a block identity nor a link to a non-web address", () => {
    const html = [
      '<h1 id="x">Grand</h1><h3>Petit</h3>',
      '<p id="00000000-0000-4000-8000-000000000001" data-revision="9" donnees="{}">Un <b style="font-weight: normal">pas gras</b> <strong>gras</strong> <em>penché</em> <s>barré</s> <code>x</code></p>',
      '<p><a href="javascript:alert(1)">piège</a> <a href="https://exemple.test/a" onclick="alert(1)">lien</a> <img src="x" onerror="alert(1)"><script>alert(1)</script><u>souligné</u></p>',
      '<blockquote>Citée</blockquote><pre><code class="language-python">x = 1\n  y</code></pre><div data-bloc="list">liste</div>',
    ].join("")
    expect(colle(html)).toEqual([
      { key: null, type: "heading", text: "Grand", data: { level: 1 } },
      { key: null, type: "heading", text: "Petit", data: { level: 2 } },
      { key: null, type: "paragraph", text: "Un pas gras **gras** *penché* ~~barré~~ `x`", data: {} },
      { key: null, type: "paragraph", text: "piège [lien](https://exemple.test/a) souligné", data: {} },
      { key: null, type: "callout", text: "Citée", data: {} },
      { key: null, type: "code", text: "x = 1\n  y", data: { language: "python" } },
      { key: null, type: "paragraph", text: "liste", data: {} },
    ])
  })

  it("should render a link only to a web address, and never a block's data", () => {
    const piege = schema.text("piège", [schema.marks.lien.create({ href: "javascript:alert(1)" })])
    const sur = schema.text("site", [schema.marks.lien.create({ href: "https://exemple.test" })])
    const bloc = noeudDuBloc({ id: idDe(1), ref: "x", revision: 3, type: "row", text: null, data: { secret: "x" }, key: "cle" }, schema)
    const rendu = document.createElement("div")
    rendu.appendChild(DOMSerializer.fromSchema(schema).serializeFragment(Fragment.from([schema.nodes.paragraph.create(null, [piege, sur]), bloc])))
    expect({ html: rendu.innerHTML, atome: bloc.type.name }).toEqual({ html: '<p><a>piège</a><a href="https://exemple.test" rel="noopener noreferrer nofollow" target="_blank">site</a></p><div data-bloc="row"></div>', atome: BLOC_ATOME })
  })

  it("should read pasted lists as lists, numbering included, and never a checklist", () => {
    expect(colle('<ol start="3"><li>Un <b>gras</b><ul><li>Sous</li></ul></li><li>Deux</li></ol><ul><li><input type="checkbox" checked>Case</li></ul>')).toEqual([
      { key: null, type: "list", text: null, data: { ordered: true, start: 3, items: [{ text: "Un **gras**", children: { items: ["Sous"] } }, "Deux"] } },
      { key: null, type: "list", text: null, data: { items: ["Case"] } },
    ])
  })
})

describe("lists and checklists in the document", () => {
  // Une liste à trois niveaux, numérotée au deuxième, une clé inconnue ; une liste à cocher dont un élément porte une clé inconnue.
  const LISTES = servis([
    { type: "list", text: null, data: { items: ["Un", { text: "Deux", children: { ordered: true, start: 4, items: [{ text: "Quatre", children: { items: ["Bas"] } }] } }], style: "x" }, key: "l" },
    { type: "checklist", text: null, data: { items: [{ text: "Fait **vite**", checked: true, par: "moi" }, { text: "À faire", checked: false }] }, key: null },
    // Un `data` qui ne se lit pas en éléments reste un atome, qui le garde tel quel.
    { type: "list", text: null, data: { items: [] }, key: null },
  ])
  const doc = documentDesBlocs(LISTES, schema)
  /** La position du début du texte de la ligne `ligne` (0 la première) d'une liste, sous-listes comprises. */
  const ligneDe = (de: Noeud, rang: number, ligne: number) => {
    const positions: number[] = []
    de.child(rang).descendants((noeud, position) => {
      if (noeud.type.name === "paragraph") positions.push(position)
    })
    return dans(de, rang) + positions[ligne] + 1
  }

  it("should give every list back from its elements, and keep an unreadable one as an atom", () => {
    doc.check()
    expect({ types: [doc.child(0).type.name, doc.child(1).type.name, doc.child(2).type.name], blocs: LISTES.map((bloc) => blocDuNoeud(noeudDuBloc(bloc, schema))), envoi: operationsDuDocument(doc, LISTES) }).toEqual({
      types: ["list", "checklist", BLOC_ATOME],
      blocs: LISTES,
      envoi: { operations: [], retenus: [] },
    })
  })

  it("should send an element typed, split, checked or nested as the whole list block", () => {
    const cases = doc.child(1)
    const positionDeLaCase = dans(doc, 1)
    const CAS: [string, Noeud][] = [
      ["typed", apres(doc, (etat) => etat.tr.insertText(" bis", ligneDe(doc, 0, 2) + "Quatre".length))],
      ["split", apres(doc, (etat) => etat.tr.split(ligneDe(doc, 0, 0) + 1, 2))],
      ["checked", apres(doc, (etat) => etat.tr.setNodeAttribute(positionDeLaCase + cases.child(0).nodeSize, "coche", true))],
    ]
    expect(Object.fromEntries(CAS.map(([nom, change]) => [nom, operationsDuDocument(change, LISTES).operations.map((operation) => operation.input?.data)]))).toEqual({
      typed: [{ style: "x", items: ["Un", { text: "Deux", children: { ordered: true, start: 4, items: [{ text: "Quatre bis", children: { items: ["Bas"] } }] } }] }],
      split: [{ style: "x", items: ["U", "n", { text: "Deux", children: { ordered: true, start: 4, items: [{ text: "Quatre", children: { items: ["Bas"] } }] } }] }],
      checked: [{ items: [{ text: "Fait **vite**", checked: true, par: "moi" }, { text: "À faire", checked: true }] }],
    })
  })
})
