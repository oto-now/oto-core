// Le contenu d'un bloc de texte du document en markdown en ligne (étape 1 de l'éditeur riche) : l'inverse de
// `lecture.ts`. Un texte lu puis écrit revient à l'octet : chaque marque garde son bord, chaque lien sa forme, chaque
// échappement et chaque saut de ligne leur écriture. Un contenu changé dans l'éditeur s'écrit au plus près de ce qu'il
// était ; l'écriture est relue par `lecture.ts`, et si la relecture ne rend pas le même contenu (un `*` tapé qui
// ouvrirait une marque), le texte est réécrit en sûreté : caractères de balisage échappés, adresse nue entre chevrons.
// Ni `@tiptap/markdown` ni `prosemirror-markdown` : chacun serait un second lecteur de la syntaxe.
import { Fragment, type Mark, type Node as Noeud } from "@tiptap/pm/model"
import { liensDuTexte } from "../en-ligne"
import { contenuDuTexte } from "./lecture"
import { adresseSure, seLitEnLien } from "./schema"

/** Les marques de forme, dans l'ordre où elles s'ouvrent à égalité : elles s'imbriquent, sur deux niveaux au plus. */
const FORMES = ["gras", "italique", "barre"]

/** Les caractères qu'une barre oblique inverse échappe (`ECHAPPEMENT` de `en-ligne.ts`). */
const ECHAPPABLES = new Set(["*", "_", "|", "`", "[", "~", "<", "\\"])

/** Ceux qu'une écriture sûre échappe dans un texte : ce qui ouvrirait une marque, un lien ou un saut de ligne écrit. */
const A_ECHAPPER = new Set(["*", "_", "~", "[", "<", "\\"])

/** Un morceau du contenu : un texte, un caractère échappé, du code, une adresse web, un saut de ligne ou une page citée. */
type Morceau = {
  genre: "texte" | "echappe" | "code" | "web" | "saut" | "page"
  texte: string
  formes: Mark[]
  /** La marque de code ou de lien ; le nœud d'un saut ou d'une page citée. */
  marque?: Mark
  noeud?: Noeud
}

const estBlanc = (texte: string) => texte !== "" && texte.trim() === ""

/** Le saut tel qu'il s'écrit : son écriture si elle tient dans le bloc, sinon `<br>` dans un titre (une ligne), `\n` ailleurs. */
function sautEcrit(noeud: Noeud, titre: boolean): string {
  const ecrit: unknown = noeud.attrs.ecrit
  if (typeof ecrit === "string" && (ecrit !== "\n" || !titre)) return ecrit
  return titre ? "<br>" : "\n"
}

/** Le texte en trois morceaux au plus : ses blancs de tête, son cœur, ses blancs de fin ; une marque se retire de ses bords. */
function bords(texte: string, formes: Mark[]): Morceau[] {
  const debut = texte.length - texte.trimStart().length
  const fin = texte.trimEnd().length
  if (fin <= debut) return [{ genre: "texte", texte, formes }]
  return [texte.slice(0, debut), texte.slice(debut, fin), texte.slice(fin)].filter((part) => part !== "").map((part) => ({ genre: "texte", texte: part, formes }))
}

/** Les morceaux d'un contenu, dans l'ordre : les textes d'un même lien se rejoignent, sous les formes qu'ils ont tous. */
function morceauxDe(contenu: Fragment): Morceau[] {
  const morceaux: Morceau[] = []
  contenu.forEach((noeud) => {
    const formes = noeud.marks.filter((marque) => FORMES.includes(marque.type.name))
    const marque = (nom: string) => noeud.marks.find((une) => une.type.name === nom)
    const lien = marque("lien")
    const precedent = morceaux.at(-1)
    if (!noeud.isText) morceaux.push({ genre: noeud.type.name === "saut" ? "saut" : "page", texte: "", formes, noeud })
    else if (lien && precedent?.genre === "web" && precedent.marque?.eq(lien)) {
      precedent.texte += noeud.text ?? ""
      precedent.formes = precedent.formes.filter((forme) => formes.some((une) => une.eq(forme)))
    } else if (lien) morceaux.push({ genre: "web", texte: noeud.text ?? "", formes, marque: lien })
    else if (marque("codeEnLigne")) morceaux.push({ genre: "code", texte: noeud.text ?? "", formes, marque: marque("codeEnLigne") })
    else if (marque("echappement")) morceaux.push({ genre: "echappe", texte: noeud.text ?? "", formes })
    else morceaux.push(...bords(noeud.text ?? "", formes))
  })
  return morceaux
}

/** Une marque de forme sur une suite de morceaux : `debut` et `fin` inclus. */
type Etendue = { marque: Mark; debut: number; fin: number }

/**
 * Les étendues de chaque marque de forme, blancs de bord retirés (`** gras **` ne se relirait pas) : un parcours par
 * forme. `blanc` dit si un morceau est un blanc (texte blanc, saut écrit `\n`).
 */
function etendues(morceaux: Morceau[], blanc: (morceau: Morceau) => boolean): Etendue[] {
  const toutes: Etendue[] = []
  for (const nom of FORMES) {
    let ouverte: Etendue | null = null
    morceaux.forEach((morceau, rang) => {
      const marque = morceau.formes.find((forme) => forme.type.name === nom)
      if (ouverte && marque?.eq(ouverte.marque)) ouverte.fin = rang
      else {
        if (ouverte) toutes.push(ouverte)
        ouverte = marque ? { marque, debut: rang, fin: rang } : null
      }
    })
    if (ouverte) toutes.push(ouverte)
  }
  for (const etendue of toutes) {
    const retirer = (rang: number) => (morceaux[rang].formes = morceaux[rang].formes.filter((forme) => !forme.eq(etendue.marque)))
    while (etendue.debut <= etendue.fin && blanc(morceaux[etendue.debut])) retirer(etendue.debut++)
    while (etendue.fin >= etendue.debut && blanc(morceaux[etendue.fin])) retirer(etendue.fin--)
  }
  return toutes.filter((etendue) => etendue.debut <= etendue.fin)
}

/** Le code en ligne écrit : son délimiteur s'il tient (aucune suite d'accents graves de sa longueur dedans), sinon le plus court qui tient. */
function codeEcrit(morceau: Morceau): string {
  const { texte } = morceau
  if (texte.startsWith("`") || texte.endsWith("`")) return [...texte].map((caractere) => (caractere === "`" ? "\\`" : caractere)).join("")
  const longueurs = new Set((texte.match(/`+/g) ?? []).map((suite) => suite.length))
  const ecrit: unknown = morceau.marque?.attrs.delimiteur
  let delimiteur = typeof ecrit === "string" && /^`+$/.test(ecrit) && !longueurs.has(ecrit.length) ? ecrit : "`"
  while (longueurs.has(delimiteur.length)) delimiteur += "`"
  return `${delimiteur}${texte}${delimiteur}`
}

/**
 * L'adresse web écrite dans sa forme, sinon dans la première qui se relit en ce lien (nue, entre chevrons, en lien
 * markdown) ; une adresse que `en-ligne.ts` ne relit pas en adresse web n'est jamais un lien.
 */
function webEcrit(morceau: Morceau, sur: boolean, texte: (brut: string) => string): string {
  const href = adresseSure(morceau.marque?.attrs.href)
  if (href === null) return texte(morceau.texte)
  const forme: unknown = morceau.marque?.attrs.forme
  const markdown = `[${morceau.texte}](${href})`
  const formes = morceau.texte !== href ? [markdown, `<${href}>`] : forme === "markdown" ? [markdown, href, `<${href}>`] : forme === "chevrons" || sur ? [`<${href}>`, href] : [href, `<${href}>`]
  return formes.find((ecrit) => seLitEnLien(ecrit, href)) ?? texte(morceau.texte)
}

/** La page citée écrite : telle qu'elle était écrite si elle se relit en ce lien, sinon reconstruite de ses attributs. */
function pageEcrite(noeud: Noeud): string {
  const chemin = String(noeud.attrs.chemin)
  const reference = typeof noeud.attrs.reference === "string" ? noeud.attrs.reference : null
  const libelle = typeof noeud.attrs.libelle === "string" ? noeud.attrs.libelle : ""
  const ecrit: unknown = noeud.attrs.ecrit
  const seRelit = (texte: string) => {
    const [lu, ...autres] = liensDuTexte(texte)
    return autres.length === 0 && lu?.forme === "page" && lu.debut === 0 && lu.fin === texte.length && lu.lien.genre === "lien" && lu.lien.chemin === chemin && lu.lien.reference === reference && lu.lien.libelle === libelle.trim()
  }
  if (typeof ecrit === "string" && seRelit(ecrit)) return ecrit
  const construit = `[[${chemin}${reference === null ? "" : `#${reference}`}${libelle === "" ? "" : `|${libelle}`}]]`
  return seRelit(construit) ? construit : libelle || chemin
}

/**
 * Le bord d'une marque de forme qui s'ouvre : un italique dans un gras, ou qui en contient un, s'écrit `_` ;
 * `grasAvant[rang]` compte les morceaux en gras avant `rang`.
 */
function bordDe(etendue: Etendue, ouvertes: readonly Etendue[], grasAvant: readonly number[], sur: boolean): string {
  const nom = etendue.marque.type.name
  if (nom === "gras") return "**"
  if (nom === "barre") return "~~"
  const autourDUnGras = ouvertes.some((une) => une.marque.type.name === "gras")
  const contientUnGras = grasAvant[etendue.fin + 1] > grasAvant[etendue.debut]
  if (autourDUnGras || contientUnGras) return "_"
  const bord: unknown = etendue.marque.attrs.bord
  return !sur && (bord === "*" || bord === "_") ? bord : "*"
}

/** L'ordre d'ouverture : la marque qui court le plus loin d'abord (elle contient les autres), puis son rang lu, puis sa forme. */
const ordre = (a: Etendue, b: Etendue) =>
  b.fin - a.fin || Number(a.marque.attrs.rang ?? 0) - Number(b.marque.attrs.rang ?? 0) || FORMES.indexOf(a.marque.type.name) - FORMES.indexOf(b.marque.type.name)

/** Les morceaux écrits, marques ouvertes et fermées en pile, deux niveaux au plus (`en-ligne.ts` n'en lit pas plus). */
function ecrire(morceaux: Morceau[], titre: boolean, sur: boolean): string {
  const blanc = (morceau: Morceau) => (morceau.genre === "texte" && estBlanc(morceau.texte)) || (morceau.genre === "saut" && morceau.noeud !== undefined && sautEcrit(morceau.noeud, titre) === "\n")
  // Les étendues par début : en balayant les morceaux, celles qui couvrent le morceau (trois au plus, une par forme).
  const toutes = etendues(morceaux, blanc).sort((a, b) => a.debut - b.debut)
  const grasAvant = [0]
  for (const morceau of morceaux) grasAvant.push(grasAvant[grasAvant.length - 1] + (morceau.formes.some((forme) => forme.type.name === "gras") ? 1 : 0))
  const texte = (brut: string) => (sur ? [...brut].map((caractere) => (A_ECHAPPER.has(caractere) ? `\\${caractere}` : caractere)).join("") : brut)
  const sortie: string[] = []
  const pile: { etendue: Etendue; bord: string }[] = []
  let ici: Etendue[] = []
  let prochaine = 0
  morceaux.forEach((morceau, rang) => {
    ici = ici.filter((etendue) => etendue.fin >= rang)
    for (; prochaine < toutes.length && toutes[prochaine].debut <= rang; prochaine++) ici.push(toutes[prochaine])
    let gardees = 0
    while (gardees < pile.length && ici.includes(pile[gardees].etendue)) gardees++
    while (pile.length > gardees) sortie.push(pile.pop()?.bord ?? "")
    for (const etendue of ici.filter((une) => !pile.some((ouverte) => ouverte.etendue === une)).sort(ordre)) {
      if (pile.length >= 2 || pile.some((ouverte) => ouverte.etendue.marque.type === etendue.marque.type)) continue
      const bord = bordDe(etendue, pile.map((ouverte) => ouverte.etendue), grasAvant, sur)
      sortie.push(bord)
      pile.push({ etendue, bord })
    }
    if (morceau.genre === "texte") sortie.push(texte(morceau.texte))
    else if (morceau.genre === "echappe") sortie.push([...morceau.texte].map((caractere) => (ECHAPPABLES.has(caractere) ? `\\${caractere}` : caractere)).join(""))
    else if (morceau.genre === "code") sortie.push(codeEcrit(morceau))
    else if (morceau.genre === "web") sortie.push(webEcrit(morceau, sur, texte))
    else if (morceau.noeud && morceau.genre === "saut") sortie.push(sautEcrit(morceau.noeud, titre))
    else if (morceau.noeud) sortie.push(pageEcrite(morceau.noeud))
  })
  while (pile.length > 0) sortie.push(pile.pop()?.bord ?? "")
  return sortie.join("")
}

/**
 * Ce qu'un contenu montre, pour comparer deux contenus : le texte par suites de mêmes marques (une adresse par la
 * sienne), un blanc sans marque de forme, un échappement comme son caractère, un saut et une page citée d'un tenant.
 */
export function vuDuContenu(contenu: Fragment | readonly Noeud[]): string {
  const suites: [string, string][] = []
  const ajouter = (cle: string, texte: string) => {
    const derniere = suites.at(-1)
    if (derniere && derniere[0] === cle && texte !== "") derniere[1] += texte
    else suites.push([cle, texte])
  }
  const noeuds: Noeud[] = []
  contenu.forEach((noeud: Noeud) => void noeuds.push(noeud))
  for (const noeud of noeuds) {
    if (noeud.type.name === "saut") ajouter("saut", "")
    else if (!noeud.isText) ajouter(`page:${String(noeud.attrs.chemin)}#${String(noeud.attrs.reference)}|${String(noeud.attrs.libelle).trim()}`, "")
    else {
      const cles = noeud.marks.flatMap((marque) => (marque.type.name === "lien" ? [`web:${String(marque.attrs.href)}`] : marque.type.name === "echappement" ? [] : [marque.type.name])).sort()
      const sansFormes = cles.filter((cle) => !FORMES.includes(cle)).join(",")
      for (const [suite] of (noeud.text ?? "").matchAll(/\s+|\S+/gu)) ajouter(suite.trim() === "" ? sansFormes : cles.join(","), suite)
    }
  }
  return JSON.stringify(suites)
}

/**
 * Le contenu d'un bloc de texte en markdown en ligne (`titre` : un titre, qui tient sur une ligne). L'écriture fidèle
 * d'abord ; si sa relecture ne montre pas le même contenu, l'écriture sûre.
 */
export function texteDuContenu(contenu: Fragment, titre = false): string {
  const schema = contenu.firstChild?.type.schema
  if (!schema) return ""
  const fidele = ecrire(morceauxDe(contenu), titre, false)
  // Un contenu lu d'un texte se relit à l'identique, attributs compris : la comparaison de ce qu'il montre est épargnée.
  const relu = Fragment.from(contenuDuTexte(fidele, schema))
  if (relu.eq(contenu) || vuDuContenu(relu) === vuDuContenu(contenu)) return fidele
  return ecrire(morceauxDe(contenu), titre, true)
}

/** Les liens d'un contenu, chacun par sa place (un atome compte pour un), son texte et sa cible. */
function liensDuContenu(contenu: Fragment): string[] {
  const liens: { de: number; a: number; cle: string; texte: string }[] = []
  contenu.forEach((noeud, de) => {
    const a = de + noeud.nodeSize
    if (noeud.type.name === "lienDePage") {
      const { chemin, reference, libelle } = noeud.attrs as Record<string, unknown>
      return void liens.push({ de, a, cle: `page:${String(chemin)}#${String(reference)}|${String(libelle ?? "").trim()}`, texte: "" })
    }
    const href: unknown = noeud.marks.find((marque) => marque.type.name === "lien")?.attrs.href
    if (!noeud.isText || typeof href !== "string") return
    const dernier = liens.at(-1)
    if (dernier && dernier.a === de && dernier.cle === `web:${href}`) {
      dernier.a = a
      dernier.texte += noeud.text ?? ""
    } else liens.push({ de, a, cle: `web:${href}`, texte: noeud.text ?? "" })
  })
  return liens.map(({ de, a, cle, texte }) => `${de}-${a}:${cle}:${texte}`)
}

/**
 * Le lien qui occupe `de` à `a` dans `doc` se relit tel quel à sa place, une fois son bloc écrit : même place, même texte,
 * même adresse ou même page (HN-E11S06-9, l'éditeur actuel). Sinon l'écriture sûre le changerait (son texte perdu, ou le
 * lien rendu en texte) : la bulle du lien refuse plutôt, avec la phrase de l'éditeur actuel.
 */
export function lienSeRelit(doc: Noeud, de: number, a: number): boolean {
  const $de = doc.resolve(de)
  const bloc = $de.parent
  if (!bloc.isTextblock || !$de.sameParent(doc.resolve(a))) return false
  const debut = $de.start()
  const voulu = liensDuContenu(bloc.content).find((lien) => lien.startsWith(`${de - debut}-${a - debut}:`))
  if (voulu === undefined) return false
  const relu = Fragment.from(contenuDuTexte(texteDuContenu(bloc.content, bloc.type.name === "heading"), bloc.type.schema))
  return liensDuContenu(relu).includes(voulu)
}
