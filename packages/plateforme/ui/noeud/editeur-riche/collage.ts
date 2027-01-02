// Le collage d'un texte sans HTML dans l'éditeur riche (étape 3, décision du 17/12/2026) : le `text/plain` se lit en
// markdown d'oto, bloc par bloc, comme on l'écrirait au clavier. Une ligne blanche sépare deux blocs ; `# `, `## ` et
// `### ` (et au-delà) font un titre, comme les préfixes tapés (`PREFIXES` de `editeur/modele.ts`) ; des lignes `- `,
// `* ` ou `1. ` une liste, deux espaces par niveau ; des lignes `- [ ] ` ou `- [x] ` une liste à cocher ; des lignes `> `
// une citation (`> [!INFO]` en tête : son ton) ; une clôture de trois accents graves un bloc de code. Le texte de chaque bloc se lit par `lecture.ts`,
// le seul lecteur du markdown en ligne. Un HTML collé, lui, se lit par le schéma (`schema.ts`, `parseHTML`).
import { Fragment, Slice, type Schema } from "@tiptap/pm/model"
import { calloutTone, fenceLanguage } from "../../../schemas/blocks-words"
import { avecForme, type BlocEdite } from "../editeur/modele"
import { noeudDuBloc } from "./document"

const bloc = (type: string, text: string | null, data: Record<string, unknown> = {}): BlocEdite => ({ type, text, data, key: null })

const LIGNE_DE_LISTE = /^(\s*)([-*+]|\d{1,9}[.)]) (.*)$/
const LIGNE_DE_CASE = /^[-*+] \[([ xX])\] (.*)$/
const LIGNE_DE_TITRE = /^(#{1,6}) (.*)$/
const LIGNE_DE_CITATION = /^> ?(.*)$/
/** La première ligne d'un encart qui a un ton (`> [!INFO]`), comme l'écrit la copie (`toneLine`). */
const LIGNE_DE_TON = /^\[!([A-Za-z]+)\]\s*$/

/** Une citation : le ton de sa première ligne en est retiré, comme le lit `parseMarkdown`. */
function citation(lignes: readonly string[]): BlocEdite {
  const contenu = lignes.map((ligne) => LIGNE_DE_CITATION.exec(ligne)?.[1] ?? "")
  const ton = calloutTone(LIGNE_DE_TON.exec(contenu[0])?.[1]).toLowerCase()
  return ton ? bloc("callout", contenu.slice(1).join("\n"), { tone: ton }) : bloc("callout", contenu.join("\n"))
}

/** Une suite de lignes d'une même forme : la liste qu'elles font, à puces ou numérotée selon la première. */
function liste(lignes: readonly string[]): BlocEdite {
  const premiere = LIGNE_DE_LISTE.exec(lignes[0])
  const numerotee = premiere !== null && /\d/.test(premiere[2])
  // Le champ d'une liste écrit ses éléments de premier niveau sans marque, et ses sous-éléments avec (`elementsLus`).
  const texte = lignes.map((ligne) => (/^\S/.test(ligne) ? (LIGNE_DE_LISTE.exec(ligne)?.[3] ?? ligne) : ligne)).join("\n")
  return avecForme(bloc("paragraph", texte), numerotee ? "numerotee" : "puces")
}

/** Les lignes d'un paragraphe en un bloc, selon la forme de sa première ligne. */
function blocDesLignes(lignes: readonly string[]): BlocEdite {
  const titre = LIGNE_DE_TITRE.exec(lignes[0])
  if (titre && lignes.length === 1) return bloc("heading", titre[2], { level: Math.min(titre[1].length, 3) })
  if (lignes.every((ligne) => LIGNE_DE_CASE.test(ligne))) {
    return bloc("checklist", null, { items: lignes.map((ligne) => LIGNE_DE_CASE.exec(ligne)).map((lu) => ({ text: lu?.[2] ?? "", checked: lu?.[1] !== " " })) })
  }
  if (LIGNE_DE_LISTE.test(lignes[0]) && /^\S/.test(lignes[0]) && lignes.every((ligne) => LIGNE_DE_LISTE.test(ligne))) return liste(lignes)
  if (lignes.every((ligne) => LIGNE_DE_CITATION.test(ligne))) return citation(lignes)
  return bloc("paragraph", lignes.join("\n"))
}

/** Les blocs d'un texte collé, dans l'ordre ; un texte vide n'en a aucun. */
export function blocsDuTexteColle(texte: string): BlocEdite[] {
  const blocs: BlocEdite[] = []
  let lignes: string[] = []
  let code: { langage: string; lignes: string[] } | null = null
  const finir = () => {
    if (lignes.length > 0) blocs.push(blocDesLignes(lignes))
    lignes = []
  }
  for (const ligne of texte.replace(/\r\n?/g, "\n").split("\n")) {
    if (code) {
      if (ligne.trim() === "```") {
        blocs.push(bloc("code", code.lignes.join("\n"), code.langage ? { language: code.langage } : {}))
        code = null
      } else code.lignes.push(ligne)
    } else if (ligne.startsWith("```")) {
      finir()
      code = { langage: fenceLanguage(ligne.slice(3)), lignes: [] }
    } else if (ligne.trim() === "") finir()
    else lignes.push(ligne)
  }
  // Une clôture jamais refermée garde son code : rien du texte collé ne se perd.
  if (code) blocs.push(bloc("code", code.lignes.join("\n"), code.langage ? { language: code.langage } : {}))
  finir()
  return blocs
}

/**
 * Le morceau qu'un texte collé insère : ses blocs, le premier et le dernier ouverts quand ce sont des Textes, pour que
 * leur texte se fonde dans le bloc où il arrive ; un texte d'une ligne se colle dans la phrase.
 */
export function morceauDuTexteColle(texte: string, schema: Schema): Slice {
  const noeuds = blocsDuTexteColle(texte).map((un) => noeudDuBloc(un, schema))
  if (noeuds.length === 0) return Slice.empty
  const ouvert = (rang: number) => (noeuds[rang].type.name === "paragraph" ? 1 : 0)
  return new Slice(Fragment.from(noeuds), ouvert(0), ouvert(noeuds.length - 1))
}
