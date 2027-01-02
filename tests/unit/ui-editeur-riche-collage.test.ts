// @vitest-environment jsdom
// Le collage et la coupe de blocs de l'éditeur riche (`blocs-colles.ts`, `presse-papiers.ts`) : ce qu'un bloc venu
// d'ailleurs garde, ce qu'une copie de la même vue rend entier, ce que l'annonce dit, et la lecture d'un HTML.
import { Editor, Extension } from "@tiptap/core"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { BlocEdite } from "../../packages/plateforme/ui/noeud/editeur/modele"
import { blocsDuTexteColle } from "../../packages/plateforme/ui/noeud/editeur-riche/collage"
import { blocDuNoeud, documentDesBlocs } from "../../packages/plateforme/ui/noeud/editeur-riche/document"
import { EDITEUR_RICHE } from "../../packages/plateforme/ui/noeud/editeur-riche/libelles"
import { coller, copierLeMorceau, MIME_DES_BLOCS, pressePapiers } from "../../packages/plateforme/ui/noeud/editeur-riche/presse-papiers"
import { extensionsDuDocument, schemaDuDocument } from "../../packages/plateforme/ui/noeud/editeur-riche/schema"

const APPEL: BlocEdite = { id: "c", ref: "c", revision: 1, type: "call", text: null, data: { function: "crm.lire", args: { x: 1 } }, key: "etape" }
const texte = (id: string, text: string): BlocEdite => ({ id, ref: id, revision: 1, type: "paragraph", text, data: {}, key: null })

// jsdom n'a pas de `ClipboardEvent`, que `pasteHTML` construit.
beforeAll(() => void vi.stubGlobal("ClipboardEvent", class extends Event {}))
afterAll(() => void vi.unstubAllGlobals())

const ouverts: Editor[] = []
afterEach(() => ouverts.splice(0).forEach((editeur) => editeur.destroy()))

/** Un éditeur monté sur ces blocs, avec le vrai greffon du presse-papiers. */
function monter(blocs: BlocEdite[]) {
  const annoncer = vi.fn()
  const proposer = vi.fn<(message: string, libelle: string, faire: () => void) => void>()
  const gestes = { joindre: vi.fn(), annoncer, proposer }
  const greffon = Extension.create({ name: "pressePapiers", addProseMirrorPlugins: () => [pressePapiers({ current: gestes })] })
  const editeur = new Editor({ element: document.createElement("div"), content: documentDesBlocs(blocs, schemaDuDocument()).toJSON(), extensions: [...extensionsDuDocument(), greffon] })
  ouverts.push(editeur)
  const lire = () => {
    const lus: BlocEdite[] = []
    editeur.state.doc.forEach((noeud) => lus.push(blocDuNoeud(noeud)))
    return lus
  }
  return { editeur, gestes, annoncer, proposer, lire }
}

/** Un presse-papiers en mémoire : jsdom n'a pas de `DataTransfer`. */
function presse(depart: Record<string, string> = {}) {
  const contenu = new Map(Object.entries(depart))
  const donnees = { files: [], getData: (type: string) => contenu.get(type) ?? "", setData: (type: string, valeur: string) => void contenu.set(type, valeur), clearData: () => contenu.clear() }
  return { clipboardData: donnees, preventDefault: () => {} } as unknown as ClipboardEvent
}

const collerDesBlocs = (vers: ReturnType<typeof monter>, blocs: unknown[]) => coller(vers.editeur.view, presse({ [MIME_DES_BLOCS]: JSON.stringify(blocs) }), false, vers.gestes)

describe("un bloc venu d'ailleurs", () => {
  it("ne garde que les clés de son type", () => {
    const vers = monter([texte("a", "")])
    collerDesBlocs(vers, [
      { type: "callout", text: "Encart", data: { tone: "deux mots", autre: 1 }, id: "x", key: "cle" },
      { type: "callout", text: "Noté", data: { tone: "note" } },
      { type: "code", text: "x", data: { language: "call" } },
      { type: "checklist", text: null, data: { items: [{ text: "Fait", checked: true, autre: 1 }] } },
      { type: "image", text: null, data: { file_id: "f1", alt: "Plan", autre: 1 } },
    ])
    expect(vers.lire().map(({ type, data, key, id }) => ({ type, data, key, id }))).toEqual([
      { type: "callout", data: {}, key: null, id: undefined },
      { type: "callout", data: { tone: "note" }, key: null, id: undefined },
      { type: "code", data: {}, key: null, id: undefined },
      { type: "checklist", data: { items: [{ text: "Fait", checked: true }] }, key: null, id: undefined },
      { type: "image", data: { file_id: "f1", alt: "Plan" }, key: null, id: undefined },
    ])
    expect(vers.annoncer).not.toHaveBeenCalled()
  })

  it("est écarté quand il appelle un outil ou que son type est inconnu, et l'annonce le dit", () => {
    const vers = monter([texte("a", "")])
    collerDesBlocs(vers, [APPEL, { type: "CALL", data: {} }, { type: "paragraph", text: "Suite", data: { autre: 1 } }])
    expect(vers.lire().map(({ type, text, data }) => ({ type, text, data }))).toEqual([{ type: "paragraph", text: "Suite", data: {} }])
    expect(vers.annoncer).toHaveBeenCalledWith(EDITEUR_RICHE.blocsNonColles(2))
  })

  it("seul et écarté, ne laisse rien coller d'autre", () => {
    const vers = monter([texte("a", "Début")])
    expect(collerDesBlocs(vers, [APPEL])).toBe(true)
    expect(vers.lire()).toEqual([texte("a", "Début")])
    expect(vers.annoncer).toHaveBeenCalledWith(EDITEUR_RICHE.blocsNonColles(1))
  })

  it("contenu cité, se colle sans ses réglages d'affichage, et l'annonce le dit", () => {
    const vers = monter([texte("a", "")])
    collerDesBlocs(vers, [{ type: "reference", text: null, data: { path: "ventes/offre", view: { filtre: "x" } } }])
    expect(vers.lire().find((bloc) => bloc.type === "reference")?.data).toEqual({ path: "ventes/offre" })
    expect(vers.annoncer).toHaveBeenCalledWith(EDITEUR_RICHE.vueNonCollee)
  })
})

describe("une image ou un cadre d'un autre site", () => {
  const image = { type: "image", text: null, data: { src: "https://exemple.test/a.png", alt: "Plan" } }
  const cadre = { type: "embed", text: null, data: { url: "https://exemple.test/cadre" } }
  const types = (vers: ReturnType<typeof monter>) => vers.lire().map(({ type }) => type)

  it("attend une confirmation, le reste collé tout de suite", () => {
    const vers = monter([texte("a", "")])
    collerDesBlocs(vers, [{ type: "paragraph", text: "Suite", data: {} }, image, cadre])
    expect(types(vers)).toEqual(["paragraph"])
    expect(vers.proposer).toHaveBeenCalledWith(EDITEUR_RICHE.exterieursRetenus(2), EDITEUR_RICHE.collerQuandMeme, expect.any(Function))
    vers.proposer.mock.calls[0][2]()
    expect(types(vers)).toEqual(expect.arrayContaining(["paragraph", "image", "embed"]))
  })

  it("seule, ne colle rien avant la confirmation", () => {
    const vers = monter([texte("a", "Début")])
    expect(collerDesBlocs(vers, [image])).toBe(true)
    expect(vers.lire()).toEqual([texte("a", "Début")])
    expect(vers.proposer).toHaveBeenCalledWith(EDITEUR_RICHE.exterieursRetenus(1), EDITEUR_RICHE.collerQuandMeme, expect.any(Function))
  })
})

describe("la confirmation d'un collage", () => {
  const exterieure = { type: "image", text: null, data: { src: "https://exemple.test/a.png" } }
  const confirmer = (vers: ReturnType<typeof monter>) => vers.proposer.mock.calls[0][2]()
  const types = (vers: ReturnType<typeof monter>) => vers.lire().map(({ type }) => type)
  const derniers = [
    { type: "image", text: null, data: { file_id: "f1" } },
    { type: "divider", text: null, data: {} },
    { type: "simple_table", text: null, data: { columns: ["a"], rows: [["b"]] } },
    { type: "checklist", text: null, data: { items: [{ text: "Fait", checked: true }] } },
    { type: "code", text: "x", data: {} },
    { type: "paragraph", text: "Suite", data: {} },
  ]

  it.each(derniers)("garde le bloc $type que le même collage vient de poser", (dernier) => {
    const vers = monter([texte("a", "")])
    collerDesBlocs(vers, [dernier, exterieure])
    confirmer(vers)
    expect(types(vers).filter((type) => type !== "paragraph" || dernier.type === "paragraph")).toEqual([dernier.type, "image"])
  })

  it("ne remplace pas ce qui a été sélectionné entre-temps", () => {
    const vers = monter([texte("a", "Début")])
    collerDesBlocs(vers, [exterieure])
    vers.editeur.commands.selectAll()
    confirmer(vers)
    expect(vers.lire().map(({ type, text }) => [type, text])).toEqual([["paragraph", "Début"], ["image", null]])
  })

  it("dit aussi les blocs non collés", () => {
    const vers = monter([texte("a", "")])
    collerDesBlocs(vers, [exterieure, { type: "image", text: null, data: { src: "http://exemple.test/a.png" } }])
    expect(vers.proposer).toHaveBeenCalledWith(`${EDITEUR_RICHE.exterieursRetenus(1)} ${EDITEUR_RICHE.blocsNonColles(1)}`, EDITEUR_RICHE.collerQuandMeme, expect.any(Function))
    expect(vers.annoncer).not.toHaveBeenCalled()
  })
})

describe("l'adresse d'une image collée", () => {
  const image = (data: Record<string, unknown>) => ({ type: "image", text: null, data })
  const refusees = ["http://exemple.test/a.png", "data:image/png;base64,AAAA", "/images/a.png", "", "https://exemple.test/a b.png", 'https://exemple.test/a".png', "https://exemple.test/a'.png", "https://exemple.test/<a>.png", "https://exemple.test/a(1).png", "https://exemple.test/a).png"]

  it.each(refusees)("%s est écartée, comptée dans les blocs non collés", (src) => {
    const vers = monter([texte("a", "Début")])
    expect(collerDesBlocs(vers, [image({ src })])).toBe(true)
    expect(vers.lire()).toEqual([texte("a", "Début")])
    expect(vers.proposer).not.toHaveBeenCalled()
    expect(vers.annoncer).toHaveBeenCalledWith(EDITEUR_RICHE.blocsNonColles(1))
  })

  it("sans adresse ni fichier, est écartée", () => {
    const vers = monter([texte("a", "")])
    collerDesBlocs(vers, [image({ alt: "Plan" }), image({ src: 12 })])
    expect(vers.annoncer).toHaveBeenCalledWith(EDITEUR_RICHE.blocsNonColles(2))
  })

  it("d'un fichier joint, ou en https avec des paramètres, est gardée", () => {
    const vers = monter([texte("a", "")])
    collerDesBlocs(vers, [image({ file_id: "f1" }), image({ src: "https://exemple.test/a%28.png?l=2&h=3#b" })])
    expect(vers.lire().map(({ type }) => type)).toEqual(["image"])
    expect(vers.proposer).toHaveBeenCalledWith(EDITEUR_RICHE.exterieursRetenus(1), EDITEUR_RICHE.collerQuandMeme, expect.any(Function))
    expect(vers.annoncer).not.toHaveBeenCalled()
  })

  it("déjà dans la page, revient telle quelle quand on la recopie dans la même vue", () => {
    const ancienne: BlocEdite = { id: "i", ref: "i", revision: 1, type: "image", text: null, data: { src: "https://exemple.test/a(1).png" }, key: null }
    const vue = monter([texte("a", "Un"), ancienne, texte("b", "Deux")])
    const evenement = presse()
    vue.editeur.commands.setTextSelection({ from: 1, to: vue.editeur.state.doc.content.size - 1 })
    copierLeMorceau(vue.editeur.view, evenement, true, vue.annoncer)
    coller(vue.editeur.view, evenement, false, vue.gestes)
    expect(vue.lire().find((bloc) => bloc.type === "image")?.data).toEqual(ancienne.data)
    expect(vue.annoncer).not.toHaveBeenCalled()
  })
})

describe("les caractères invisibles d'un collage", () => {
  const cache = "a\u200Bb\u202Ec\u{E0041}d"

  it("sont retirés des blocs, du HTML et du texte brut, les emojis liés et les drapeaux gardés", () => {
    const emojis = "\u{1F468}\u200D\u{1F469} \u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}"
    const vers = monter([texte("a", "")])
    collerDesBlocs(vers, [{ type: "paragraph", text: `${cache} ${emojis}`, data: {} }])
    expect(vers.lire()[0].text).toBe(`abcd ${emojis}`)

    const enHtml = monter([texte("a", "")])
    enHtml.editeur.view.pasteHTML(`<p>${cache}</p>`)
    expect(enHtml.lire()[0].text).toBe("abcd")

    const enTexte = monter([texte("a", "")])
    coller(enTexte.editeur.view, presse({ "text/plain": cache }), true, enTexte.gestes)
    expect(enTexte.lire()[0].text).toBe("abcd")
  })
})

describe("après un drapeau noir", () => {
  it("une suite d'étiquettes qui n'est pas un drapeau de région est retirée, comme les sélecteurs en série", () => {
    const vers = monter([texte("a", "")])
    collerDesBlocs(vers, [{ type: "paragraph", text: "\u{1F3F4}\u{E0069}\u{E0067}\u{E006E}\u{E007F} x\uFE0F\uFE01\uFE02\u{E0100}", data: {} }])
    expect(vers.lire()[0].text).toBe("\u{1F3F4} x\uFE0F")
  })
})

describe("un appel coupé", () => {
  const couper = (depuis: ReturnType<typeof monter>) => {
    const evenement = presse()
    depuis.editeur.commands.setTextSelection({ from: 1, to: depuis.editeur.state.doc.content.size - 1 })
    copierLeMorceau(depuis.editeur.view, evenement, true, depuis.annoncer)
    return evenement
  }

  it("se dit, et revient entier dans la même vue", () => {
    const vue = monter([texte("a", "Un"), APPEL, texte("b", "Deux")])
    const evenement = couper(vue)
    expect(vue.lire().some((bloc) => bloc.type === "call")).toBe(false)
    expect(vue.annoncer).toHaveBeenCalledWith(EDITEUR_RICHE.appelCoupe, true)
    coller(vue.editeur.view, evenement, false, vue.gestes)
    expect(vue.lire().map(({ type, text }) => [type, text])).toEqual([["paragraph", "Un"], ["call", null], ["paragraph", "Deux"]])
    expect(vue.lire()[1].data).toEqual(APPEL.data)
  })

  it("est écarté dans une autre vue, qui le dit", () => {
    const autre = monter([texte("z", "")])
    coller(autre.editeur.view, couper(monter([texte("a", "Un"), APPEL, texte("b", "Deux")])), false, autre.gestes)
    expect(autre.lire().map(({ type }) => type)).toEqual(["paragraph", "paragraph"])
    expect(autre.annoncer).toHaveBeenCalledWith(EDITEUR_RICHE.blocsNonColles(1))
  })
})

describe("un HTML ou un texte collé", () => {
  it("se lit par ses balises, sans contexte de copie, le même mot gardé dans un texte", () => {
    for (const nom of ["data-pm-slice", "DATA-PM-SLICE"]) {
      const { editeur, lire } = monter([texte("a", ""), texte("b", "Autre")])
      const contexte = JSON.stringify(["callout", { id: "b", donnees: { tone: "note" } }]).replace(/"/g, "&quot;")
      editeur.commands.setTextSelection(1)
      editeur.view.pasteHTML(`<span ${nom}="0 0 ${contexte}">Lire data-pm-slice</span>`)
      expect(lire()).toEqual([texte("a", "Lire data-pm-slice"), texte("b", "Autre")])
    }
  })

  it("garde le langage d'un code, jamais un mot réservé", () => {
    const langage = (classe: string) => {
      const { editeur, lire } = monter([texte("a", "")])
      editeur.commands.setTextSelection(1)
      editeur.view.pasteHTML(`<pre><code class="language-${classe}">x</code></pre>`)
      return lire().find((bloc) => bloc.type === "code")?.data
    }
    expect([langage("sql"), langage("call"), langage("Embed")]).toEqual([{ language: "sql" }, {}, {}])
    expect(blocsDuTexteColle("```sql\nx\n```\n\n```reference\nx\n```").map((bloc) => bloc.data)).toEqual([{ language: "sql" }, {}])
  })
})

describe("le markdown et les liens d'un collage sans blocs d'oto", () => {
  it("relit le ton d'un encart, comme l'écrit la copie", () => {
    expect(blocsDuTexteColle("> [!INFO]\n> Attention").map(({ type, text, data }) => ({ type, text, data }))).toEqual([{ type: "callout", text: "Attention", data: { tone: "info" } }])
  })

  it("retire les caractères invisibles de l'adresse d'un lien", () => {
    const vers = monter([texte("a", "")])
    vers.editeur.view.pasteHTML('<p><a href="https://exemple.org/a&#8203;b&#917569;">lien</a></p>')
    expect(vers.lire()[0].text).toBe("[lien](https://exemple.org/ab)")
  })
})

// Des HTML fabriqués à la forme de ceux que posent un site, Word et Google Docs.
const DU_SITE = '<table style="color:red"><caption>Tarifs</caption><thead><tr><th onclick="x()">Offre</th><th>Prix</th></tr></thead><tbody><tr><td><a href="javascript:alert(1)">Base</a><script>alert(2)</script></td><td><style>td{}</style>10&nbsp;€ |&#8203; mois</td></tr><tr><td colspan="2">Sur&#8238; devis <img src="https://exemple.org/i.png"></td></tr></tbody></table>'
const DE_WORD = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p.MsoNormal{margin:0}</style></head><body><!--StartFragment--><p class=MsoNormal>Avant<o:p></o:p></p>
<table class=MsoTableGrid border=1>
 <tr><td width=200><p class=MsoNormal><b>Nom</b><o:p></o:p></p></td><td><p class=MsoNormal><b>Rôle</b><o:p></o:p></p></td></tr>
 <tr><td><p class=MsoNormal>Ana<o:p></o:p></p></td><td><p class=MsoNormal>Suivi<o:p></o:p></p><p class=MsoNormal>Paie<o:p></o:p></p></td></tr>
</table><p class=MsoNormal><!--[if gte vml 1]><v:imagedata src="file:///C:/a.png"/><![endif]--><![if !vml]><img width=20 height=20 src="file:///C:/a.png"><![endif]><o:p></o:p></p><!--EndFragment--></body></html>`
const DE_DOCS = '<meta charset="utf-8"><b style="font-weight:normal" id="docs-internal-guid-1"><p dir="ltr"><span>Avant</span></p><div dir="ltr" align="left"><table><colgroup><col><col></colgroup><tbody><tr><td><p dir="ltr"><span>Nom</span></p></td><td><p dir="ltr"><span>Rôle</span></p></td></tr><tr><td><p dir="ltr"><span>Ana</span></p></td><td><p dir="ltr"><span>Suivi</span></p></td></tr></tbody></table></div><p dir="ltr"><span><img src="https://exemple.org/g.png" width="40" height="40"></span></p></b>'

describe("un tableau et des images d'un HTML extérieur", () => {
  const colle = (html: string) => {
    const vers = monter([texte("a", "")])
    vers.editeur.view.pasteHTML(html)
    return vers.lire()
  }
  const tableaux = (blocs: BlocEdite[]) => blocs.filter((bloc) => bloc.type === "simple_table").map((bloc) => bloc.data)

  it("fait d'un tableau de site un tableau simple, en texte seul et sans invisibles", () => {
    const blocs = colle(DU_SITE)
    expect(tableaux(blocs)).toEqual([{ columns: ["Offre", "Prix"], rows: [["Base", "10 € \\| mois"], ["Sur devis", ""]] }])
    expect(blocs.map((bloc) => bloc.text ?? "").join("")).toBe("Tarifs")
  })

  it.each([
    ["Word", DE_WORD, "Suivi Paie"],
    ["Google Docs", DE_DOCS, "Suivi"],
  ])("lit un tableau de %s, sans importer d'image", (_source, html, role) => {
    const blocs = colle(html)
    expect(blocs.map((bloc) => bloc.type).filter((type) => type !== "paragraph")).toEqual(["simple_table"])
    expect(tableaux(blocs)[0]).toEqual({ columns: ["Nom", "Rôle"], rows: [["Ana", role]] })
    expect(blocs[0].text).toBe("Avant")
  })

  it.each([
    ["une seule colonne", "<table><tr><td>Un</td></tr><tr><td>Deux</td></tr></table>", ["Un", "Deux"]],
    ["une mise en page", '<table role="presentation"><tr><td>Un</td><td></td><td><p>Deux</p></td></tr></table>', ["Un", "Deux"]],
    ["vingt et une colonnes", `<table><tr>${"<td>c</td>".repeat(21)}</tr></table>`, Array<string>(21).fill("c")],
  ])("garde les cellules séparées d'un tableau écarté : %s", (_cas, html, attendu) => {
    const blocs = colle(html)
    expect(tableaux(blocs)).toEqual([])
    expect(blocs.map((bloc) => bloc.text).filter(Boolean)).toEqual(attendu)
  })

  it("annonce les images écartées, un pixel de suivi non compris, sans en joindre", () => {
    const vers = monter([texte("a", "")])
    const html = '<p>Vu</p><img src="https://exemple.org/a.png"><img src="https://exemple.org/p.gif" width="1" height="1">'
    expect(coller(vers.editeur.view, presse({ "text/html": html, "text/plain": "Vu" }), false, vers.gestes)).toBe(false)
    expect(vers.annoncer).toHaveBeenCalledWith(EDITEUR_RICHE.imagesNonCollees(1))
    expect(vers.gestes.joindre).not.toHaveBeenCalled()
  })

  it.each([
    ["un texte et son rendu en image (Word) se colle en texte", "<p>Bonjour</p>", "Bonjour", 0],
    ["une image copiée seule se joint", '<img src="https://exemple.org/a.png">', "", 1],
  ])("%s", (_cas, html, brut, jointes) => {
    const vers = monter([texte("a", "")])
    const colle = presse({ "text/html": html, "text/plain": brut })
    Object.assign(colle.clipboardData as object, { files: [new File(["x"], "image.png", { type: "image/png" })] })
    coller(vers.editeur.view, colle, false, vers.gestes)
    expect(vers.gestes.joindre).toHaveBeenCalledTimes(jointes)
  })
})
