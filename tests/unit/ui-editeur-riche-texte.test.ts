import { readdirSync, readFileSync, statSync } from "fs"
import path from "path"
import { Fragment, type Mark, type Node as Noeud } from "@tiptap/pm/model"
import { describe, expect, it } from "vitest"
import { listItemTexts, tableCells } from "../../packages/plateforme/schemas/blocks"
import { parseMarkdown } from "../../packages/plateforme/server/nodes/markdown-parse"
import { texteDuContenu, vuDuContenu } from "../../packages/plateforme/ui/noeud/editeur-riche/ecriture"
import { contenuDuTexte } from "../../packages/plateforme/ui/noeud/editeur-riche/lecture"
import { adresseSure, schemaDuDocument } from "../../packages/plateforme/ui/noeud/editeur-riche/schema"
import { readingRatio } from "../helpers/temps-lineaire"

// Le texte en ligne d'un bloc dans l'éditeur riche (étape 1) : lu en contenu du document par la lecture de
// `ui/noeud/en-ligne.ts`, réécrit par l'écrivain inverse. Un texte lu puis écrit revient à l'octet, sur un corpus de
// syntaxes et sur tous les textes des documents du dépôt ; un texte quelconque garde ce qu'il montre et ne bouge plus
// après une écriture ; lecture et écriture sont linéaires. Un contenu changé dans l'éditeur s'écrit pour se relire tel
// qu'il se montre, et un lien ne s'écrit que vers une adresse web.

const schema = schemaDuDocument()
const lu = (texte: string) => Fragment.from(contenuDuTexte(texte, schema))
const relu = (texte: string) => texteDuContenu(lu(texte))

describe("texteDuContenu", () => {
  const CORPUS = [
    "**gras** et *italique*",
    "_souligné_ puis `code **brut**`",
    "**Voir [[ventes/grille]]**",
    "Bonjour {{first_name}}, 2 * 3 * 4",
    "[[ventes/grille#tarifs|les tarifs]] et [[ventes/grille#tarifs]] et [[ ventes/grille | la grille ]]",
    "[[Ventes/Grille]] et [le site](https://exemple.test) <b>gras</b>",
    "[ libellé large ](https://exemple.test/a?b=1#c) puis [x](http://y.test)",
    "`[a](https://a.fr)` puis https://www.b.fr/c, et https://x.fr/a_b_c.",
    "``a`[[ventes/grille]]`",
    "```code avec `un` accent```",
    "~~barré~~ et ~~ pas~~",
    "\\*pas italique\\* \\_ \\| \\` \\[ \\~ \\< \\\\*a*",
    "`\\*` reste \\*",
    "un<br>deux<br/>trois<br />quatre<BR>",
    "ligne\nautre ligne\n\nencore",
    "**gras _italique_**",
    "_italique **gras**_",
    "~~barré **gras**~~",
    "**a _b ~~c~~_**",
    "**_a_**",
    "_**a**_",
    "*a* _b_ *c d*",
    "<https://www.exemple.test/a> et \\<https://b.test>",
    "| a \\| b |",
    "\\[[ventes/devis]] et [[ventes/suivi]]",
    "**https://x.fr** et _https://y.fr_",
    "**gras\nsur deux lignes**",
    "a_b_c, snake_case, 2*3*4",
    "<img src=x onerror=alert(1)> <script>alert(1)</script>",
    "Émoji \u{1F600} et accents : « guillemets » — tiret",
    "",
  ]

  it("should write every syntax of the corpus back byte for byte", () => {
    expect(Object.fromEntries(CORPUS.map((texte) => [texte, relu(texte)]))).toEqual(Object.fromEntries(CORPUS.map((texte) => [texte, texte])))
  })

  /** Les fichiers `.md` d'un dossier, sous-dossiers compris. */
  const markdownDe = (dossier: string): string[] =>
    readdirSync(dossier).flatMap((nom) => {
      const chemin = path.join(dossier, nom)
      if (statSync(chemin).isDirectory()) return markdownDe(chemin)
      return chemin.endsWith(".md") ? [chemin] : []
    })

  it("should write every inline text of the repository documents back byte for byte", () => {
    const textes: string[] = []
    for (const fichier of [...markdownDe("docs"), ...markdownDe(".method"), "README.md", "CLAUDE.md", "packages/plateforme/CHANGELOG.md"]) {
      const analyse = parseMarkdown(readFileSync(fichier, "utf8").replace(/\r\n/g, "\n"), { tolerant: true })
      if ("problem" in analyse) continue
      for (const bloc of analyse.blocks) {
        if (typeof bloc.text === "string" && ["paragraph", "heading", "callout"].includes(bloc.type)) textes.push(bloc.text)
        if (bloc.type === "list") textes.push(...listItemTexts(bloc.data.items))
        if (bloc.type === "checklist") textes.push(...bloc.data.items.map((item) => item.text))
        if (bloc.type === "simple_table") textes.push(...tableCells(bloc.data))
      }
    }
    expect({ assez: textes.length > 10_000, differents: textes.filter((texte) => relu(texte) !== texte) }).toEqual({ assez: true, differents: [] })
  })

  it("should keep what any text shows, and leave a written text as it is (seeded random texts)", () => {
    // Un générateur à graine : le même tirage à chaque passage.
    let graine = 112
    const hasard = () => (graine = (graine * 1103515245 + 12345) % 2147483648) / 2147483648
    const JETONS = ["a", "é", " ", "*", "**", "_", "~~", "~", "`", "``", "\\", "[[", "]]", "[", "]", "(", ")", "|", "#", ".", "<", ">", "<br>", "\n", "ventes/a", "https://x.fr", "http://y.test/p"]
    const ecarts: string[] = []
    for (let tirage = 0; tirage < 5_000; tirage++) {
      const texte = Array.from({ length: 1 + Math.floor(hasard() * 12) }, () => JETONS[Math.floor(hasard() * JETONS.length)]).join("")
      const ecrit = relu(texte)
      if (ecrit !== texte && (vuDuContenu(lu(ecrit)) !== vuDuContenu(lu(texte)) || relu(ecrit) !== ecrit)) ecarts.push(JSON.stringify([texte, ecrit]))
    }
    expect(ecarts).toEqual([])
  })

  const BORNE = 100_000
  const jusquA = (motif: string) => (taille: number) => motif.repeat(Math.floor(taille / motif.length))
  // Une marque, un atome ou un caractère de balisage par motif : chaque lecture et chaque écriture en balaient des milliers.
  const MOTIFS = ["**a _b_ c** ", "`a` ", "[[a/b]] ", "\\*", "https://a.fr ", "a\n"]

  // Chaque motif se lit et s'écrit seize fois à la borne : sur le poste partagé chargé, plus que les 20 s par défaut.
  it("should read and write hostile texts in linear time, to the bound of a paragraph", { timeout: 90_000 }, () => {
    const verdicts = Object.fromEntries(
      MOTIFS.map((motif) => {
        const { linear, whole, ratio } = readingRatio(relu, jusquA(motif)(BORNE / 4), jusquA(motif)(BORNE))
        return [motif, linear ? "linear" : `${whole.toFixed(0)} ms, ${ratio.toFixed(1)} times a quarter`]
      }),
    )
    expect(verdicts).toEqual(Object.fromEntries(MOTIFS.map((motif) => [motif, "linear"])))
  })

  const t = (texte: string, ...marques: Mark[]) => schema.text(texte, marques)
  const gras = schema.marks.gras.create()
  const italique = schema.marks.italique.create()
  const barre = schema.marks.barre.create()
  const lien = (href: string, forme = "markdown") => schema.marks.lien.create({ href, forme })
  const saut = schema.nodes.saut.create()
  const ecrit = (noeuds: Noeud[], titre = false) => texteDuContenu(Fragment.from(noeuds), titre)

  it("should write an edited content so that it reads back as it shows", () => {
    const CAS: [string, string][] = [
      ["typed marks", ecrit([t("**pas gras** et [[pas/lien]]")])],
      ["bold with blank edges", ecrit([t("un"), t(" mot ", gras), t("seul")])],
      ["italic inside bold", ecrit([t("a ", gras), t("b", gras, italique), t(" c", gras)])],
      ["bold inside italic", ecrit([t("a ", italique), t("b", gras, italique), t(" c", italique)])],
      ["a third level dropped", ecrit([t("c", gras, italique, barre)])],
      ["a typed star inside bold", ecrit([t("2 * 3", gras)])],
      ["a bare address followed by letters", ecrit([t("https://x.fr", lien("https://x.fr", "nu")), t("abc")])],
      ["a label that differs from its address", ecrit([t("le site", lien("https://x.fr", "nu"))])],
      ["code with a backtick", ecrit([t("a`b", schema.marks.codeEnLigne.create())])],
      ["a typed line break", ecrit([t("a"), saut, t("b")])],
      ["a typed line break in a heading", ecrit([t("a"), saut, t("b")], true)],
      ["a cited page put by the editor", ecrit([schema.nodes.lienDePage.create({ chemin: "ventes/grille", reference: "tarifs", libelle: "la grille" })])],
      ["a plain address, which reads back as a link", ecrit([t("voir https://x.fr")])],
    ]
    expect(Object.fromEntries(CAS)).toEqual({
      "typed marks": "\\*\\*pas gras\\*\\* et \\[\\[pas/lien]]",
      "bold with blank edges": "un **mot** seul",
      "italic inside bold": "**a _b_ c**",
      "bold inside italic": "_a **b** c_",
      "a third level dropped": "**_c_**",
      "a typed star inside bold": "**2 \\* 3**",
      "a bare address followed by letters": "<https://x.fr>abc",
      "a label that differs from its address": "[le site](https://x.fr)",
      "code with a backtick": "``a`b``",
      "a typed line break": "a\nb",
      "a typed line break in a heading": "a<br>b",
      "a cited page put by the editor": "[[ventes/grille#tarifs|la grille]]",
      "a plain address, which reads back as a link": "voir https://x.fr",
    })
  })

  it("should never write a link to an address the inline reader does not read as a web address", () => {
    const DANGEREUSES = ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "vbscript:msgbox(1)", "//exemple.test", 'https://x.fr" onmouseover="alert(1)', "https://x.fr javascript:alert(1)", "file:///etc/passwd"]
    expect({
      sures: ["https://x.fr", "http://x.fr/a?b=1#c", "HTTPS://X.FR/A"].map(adresseSure),
      dangereuses: [...DANGEREUSES, "", 42, null].map(adresseSure),
      ecrites: DANGEREUSES.map((href) => ecrit([t("piège", lien(href))])),
    }).toEqual({ sures: ["https://x.fr", "http://x.fr/a?b=1#c", "HTTPS://X.FR/A"], dangereuses: DANGEREUSES.map(() => null).concat([null, null, null]), ecrites: DANGEREUSES.map(() => "piège") })
  })
})
