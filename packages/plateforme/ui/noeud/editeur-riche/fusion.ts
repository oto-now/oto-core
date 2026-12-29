// La fusion des écritures venues d'ailleurs dans le document de l'éditeur riche (étape 2, `docs/conception/editeur-de-blocs.md
// § Éditeur riche`) : un assistant (MCP, `oto_write`), un autre onglet ou une autre personne a écrit la page ; les blocs relus
// entrent dans le document sans rien perdre de la frappe ni de la sélection de la personne qui édite. Fonctions pures :
// elles rendent la transaction à appliquer, les blocs servis tenus après elle et les conflits ; la synchronisation
// (`synchronisation.ts`) l'applique.
//
// Règles, bloc par bloc, d'après sa révision :
// - un bloc que personne n'a touché ici prend la version relue ; un bloc relu qui montre déjà ce que le document montre
//   ne prend que sa révision ;
// - un bloc touché ici et changé ailleurs passe en conflit, supprimé ailleurs aussi ; il reste tel quel dans le document ;
// - un bloc supprimé ici et changé ailleurs reparaît, relu, comme dans l'éditeur actuel (`EDITEUR.blocGarde`) ; un bloc
//   déjà en conflit que l'édition de texte efface aussi (`leverLesEffaces`) ;
// - un bloc écrit ailleurs entre après le bloc qui le précède dans la page relue ;
// - l'ordre relu s'applique si l'ordre n'a pas changé ici ; sinon l'ordre d'ici reste, et la différence le renverra.
//
// La transaction est hors historique (`addToHistory: false`) : « Annuler » n'annule jamais une écriture venue d'ailleurs.
// Un bloc relu remplace son nœud entier, pour que les pas d'historique d'ici qui tombaient dedans se perdent au lieu de
// défaire une partie du texte relu ; le curseur et la sélection y gardent leur place dans le texte, au plus près.
import { Fragment, type Node as Noeud, type Schema } from "@tiptap/pm/model"
import { NodeSelection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state"
import type { BlocEdite } from "../editeur/modele"
import { noeudDuBloc, plusLongueSuiteCroissante } from "./document"

/** Un bloc servi : il a un `id` et une révision. */
export type Servi = BlocEdite & { id: string; revision: number }

/**
 * Un bloc servi tel que la synchronisation le tient : le bloc enregistré, et le nœud que le document a quand personne n'y
 * touche. Pour un bloc que l'éditeur a écrit, c'est le nœud envoyé, qui ne se relit pas toujours à l'identique de son texte.
 */
export type Tenu = { bloc: Servi; noeud: Noeud }

/**
 * Un bloc en conflit : touché ici, changé (`change`) ou supprimé (`supprime`) ailleurs. `servi` : la version enregistrée,
 * `null` quand elle n'existe plus ; `encore` : elle a encore changé depuis l'ouverture du conflit.
 */
export type ConflitDuBloc = { id: string; nature: "change" | "supprime"; servi: Servi | null; encore: boolean }

/** La méta d'une transaction de la synchronisation : elle ne vient pas de la frappe et ne part pas comme elle. */
export const META_EXTERNE = "otoEcritureVenueDAilleurs"

/** La place d'un nœud de premier niveau : sa position, son rang. */
export type Place = { noeud: Noeud; pos: number; rang: number }

/** La première place de chaque `id` du document : une autre place qui porte le même `id` est un bloc neuf. */
export function premieresPlaces(doc: Noeud): Map<string, Place> {
  const places = new Map<string, Place>()
  doc.forEach((noeud, pos, rang) => {
    const id: unknown = noeud.attrs.id
    if (typeof id === "string" && !places.has(id)) places.set(id, { noeud, pos, rang })
  })
  return places
}

/** La première place d'un `id` dans le document. */
export function trouver(doc: Noeud, id: string): Place | null {
  let trouvee: Place | null = null
  doc.forEach((noeud, pos, rang) => {
    if (trouvee === null && noeud.attrs.id === id) trouvee = { noeud, pos, rang }
  })
  return trouvee
}

/** Le nœud montre ce que le bloc écrit, identité (`id`, référence, révision) mise à part. */
export function memeContenu(noeud: Noeud, bloc: BlocEdite): boolean {
  const { id, ref, revision } = noeud.attrs
  const identite = { id: typeof id === "string" ? id : undefined, ref: typeof ref === "string" ? ref : undefined, revision: typeof revision === "number" ? revision : undefined }
  return noeud.eq(noeudDuBloc({ ...bloc, ...identite }, noeud.type.schema))
}

/** Le nœud avec l'identité d'un bloc enregistré, contenu gardé. */
export function avecIdentite(noeud: Noeud, identite: { id: string; ref?: string; revision: number }, cle?: string | null): Noeud {
  const attrs = { ...noeud.attrs, id: identite.id, ref: identite.ref ?? null, revision: identite.revision, ...(cle === undefined ? {} : { cle }) }
  return noeud.type.create(attrs, noeud.content, noeud.marks)
}

/** Ce que la fusion décide, avant de toucher au document. */
type Plan = {
  remplacer: Servi[]
  identites: Servi[]
  inserer: Servi[]
  supprimer: string[]
  base: Map<string, Tenu>
  conflits: Map<string, ConflitDuBloc>
  gardes: string[]
  reordonner: boolean
}

/** Le bloc relu d'un `id` que la base tient, ou qu'elle ne tient pas encore (écrit ailleurs). */
type Contexte = { schema: Schema; base: ReadonlyMap<string, Tenu>; places: ReadonlyMap<string, Place>; conflits: ReadonlyMap<string, ConflitDuBloc> }

function deciderDuServi(plan: Plan, servi: Servi, contexte: Contexte): Tenu {
  const tenu = contexte.base.get(servi.id)
  const place = contexte.places.get(servi.id)
  const conflit = contexte.conflits.get(servi.id)
  const relu = (): Tenu => ({ bloc: servi, noeud: noeudDuBloc(servi, contexte.schema) })
  const accord = (de: Place): Tenu => {
    plan.identites.push(servi)
    return { bloc: servi, noeud: avecIdentite(de.noeud, servi) }
  }
  if (!tenu) {
    if (!place) {
      plan.inserer.push(servi)
      return relu()
    }
    if (memeContenu(place.noeud, servi)) return accord(place)
    // Un `id` que le document porte sans que la base le tienne : rien n'est écrasé, le bloc passe en conflit.
    plan.conflits.set(servi.id, { id: servi.id, nature: "change", servi, encore: false })
    return relu()
  }
  if (conflit) {
    if (place && memeContenu(place.noeud, servi)) {
      plan.conflits.delete(servi.id)
      return accord(place)
    }
    if (servi.revision > (conflit.servi?.revision ?? tenu.bloc.revision)) plan.conflits.set(servi.id, { id: servi.id, nature: "change", servi, encore: true })
    return tenu
  }
  if (servi.revision <= tenu.bloc.revision) return tenu
  if (place && memeContenu(place.noeud, servi)) return accord(place)
  if (place && place.noeud.eq(tenu.noeud)) {
    plan.remplacer.push(servi)
    return relu()
  }
  if (!place) {
    plan.inserer.push(servi)
    plan.gardes.push(servi.id)
    return relu()
  }
  plan.conflits.set(servi.id, { id: servi.id, nature: "change", servi, encore: false })
  return tenu
}

/** Ce que la fusion fait des blocs servis, sans toucher au document. */
function decider(doc: Noeud, base: ReadonlyMap<string, Tenu>, servis: readonly Servi[], conflits: ReadonlyMap<string, ConflitDuBloc>): Plan {
  const places = premieresPlaces(doc)
  const plan: Plan = { remplacer: [], identites: [], inserer: [], supprimer: [], base: new Map(), conflits: new Map(conflits), gardes: [], reordonner: false }
  const contexte: Contexte = { schema: doc.type.schema, base, places, conflits }
  const relus = new Set(servis.map((servi) => servi.id))
  for (const servi of servis) plan.base.set(servi.id, deciderDuServi(plan, servi, contexte))
  // Les blocs supprimés ailleurs : retirés s'ils sont restés tels quels ici, en conflit s'ils ont été touchés.
  const gardesEnConflit: string[] = []
  for (const [id, tenu] of base) {
    if (relus.has(id)) continue
    const place = places.get(id)
    if (!place) {
      plan.conflits.delete(id)
      continue
    }
    if (!plan.conflits.has(id) && place.noeud.eq(tenu.noeud)) {
      plan.supprimer.push(id)
      continue
    }
    const avant = plan.conflits.get(id)
    plan.conflits.set(id, { id, nature: "supprime", servi: null, encore: avant !== undefined && avant.nature !== "supprime" })
    gardesEnConflit.push(id)
  }
  plan.base = avecLesGardes(plan.base, base, gardesEnConflit)
  // L'ordre d'ici : celui des blocs servis dans le document, comparé à celui de la base.
  const ici = [...places.keys()].filter((id) => base.has(id))
  const tenus = [...base.keys()].filter((id) => places.has(id))
  plan.reordonner = ici.every((id, rang) => tenus[rang] === id)
  return plan
}

/** Les blocs en conflit supprimés ailleurs restent tenus, chacun après le bloc qui le précédait dans la base. */
function avecLesGardes(suivante: Map<string, Tenu>, base: ReadonlyMap<string, Tenu>, gardes: readonly string[]): Map<string, Tenu> {
  if (gardes.length === 0) return suivante
  const ordre = [...suivante.keys()]
  const anciens = [...base.keys()]
  for (const id of gardes) {
    const precedent = anciens.slice(0, anciens.indexOf(id)).findLast((un) => ordre.includes(un))
    ordre.splice(precedent === undefined ? 0 : ordre.indexOf(precedent) + 1, 0, id)
  }
  return new Map(ordre.map((id) => [id, suivante.get(id) ?? (base.get(id) as Tenu)]))
}

/** La place d'un décalage dans le contenu d'un nœud dont le contenu a changé : au plus près dans le texte. */
function correspondance(ancien: Noeud, nouveau: Noeud): (decalage: number) => number {
  const debut = ancien.content.findDiffStart(nouveau.content)
  const fin = debut === null ? null : ancien.content.findDiffEnd(nouveau.content)
  if (debut === null || fin === null) return (decalage) => decalage
  let { a, b } = fin
  // Un texte répété déborde des deux côtés : la fin ne passe pas avant le début.
  const recouvrement = debut - Math.min(a, b)
  if (recouvrement > 0) {
    a += recouvrement
    b += recouvrement
  }
  return (decalage) => (decalage <= debut ? decalage : decalage >= a ? decalage + (b - a) : b)
}

/** Un repère dans un bloc servi : son `id` et le décalage dans son contenu. */
type Repere = { id: string; decalage: number }

function repere(doc: Noeud, pos: number): Repere | null {
  const resolue = doc.resolve(pos)
  if (resolue.depth === 0) return null
  const id: unknown = resolue.node(1).attrs.id
  const debut = resolue.before(1)
  if (typeof id !== "string" || trouver(doc, id)?.pos !== debut) return null
  return { id, decalage: pos - debut - 1 }
}

function retrouver(doc: Noeud, lieu: Repere | null, decalages: ReadonlyMap<string, (decalage: number) => number>): number | null {
  const place = lieu ? trouver(doc, lieu.id) : null
  if (!lieu || !place) return null
  const decalage = decalages.get(lieu.id)?.(lieu.decalage) ?? lieu.decalage
  return place.pos + 1 + Math.max(0, Math.min(decalage, place.noeud.content.size))
}

/** La sélection retrouvée par ses blocs : un bloc relu ou déplacé la garde à sa place dans son texte. */
function garderLaSelection(etat: EditorState, tr: Transaction, decalages: ReadonlyMap<string, (decalage: number) => number>): void {
  const { selection } = etat
  if (selection instanceof NodeSelection) {
    const id: unknown = selection.node.attrs.id
    const place = typeof id === "string" && selection.$from.depth === 0 ? trouver(tr.doc, id) : null
    if (place) tr.setSelection(NodeSelection.create(tr.doc, place.pos))
    return
  }
  const ancre = retrouver(tr.doc, repere(etat.doc, selection.anchor), decalages)
  const tete = retrouver(tr.doc, repere(etat.doc, selection.head), decalages)
  if (ancre === null || tete === null) return
  tr.setSelection(TextSelection.between(tr.doc.resolve(ancre), tr.doc.resolve(tete)))
}

/** La position où entre un bloc écrit ailleurs : après le bloc qui le précède dans la page relue, en tête sinon. */
function placeDInsertion(doc: Noeud, ordre: readonly string[], id: string): number {
  for (let rang = ordre.indexOf(id) - 1; rang >= 0; rang--) {
    const place = trouver(doc, ordre[rang])
    if (place) return place.pos + place.noeud.nodeSize
  }
  return 0
}

/** Un groupe de nœuds : un bloc servi et les blocs neufs qui le suivent ; `cle` `null` pour les blocs neufs de tête. */
type Groupe = { cle: string | null; debut: number; fin: number }

function groupes(doc: Noeud, rangs: ReadonlyMap<string, number>): Groupe[] {
  const liste: Groupe[] = [{ cle: null, debut: 0, fin: 0 }]
  const vus = new Set<string>()
  doc.forEach((noeud, pos) => {
    const id: unknown = noeud.attrs.id
    if (typeof id === "string" && rangs.has(id) && !vus.has(id)) {
      vus.add(id)
      liste.push({ cle: id, debut: pos, fin: pos + noeud.nodeSize })
    } else liste[liste.length - 1].fin = pos + noeud.nodeSize
  })
  return liste
}

/** L'ordre relu appliqué au document : seuls bougent les groupes hors d'une plus longue suite croissante. */
function reordonner(tr: Transaction, ordre: readonly string[]): void {
  const rangs = new Map(ordre.map((id, rang) => [id, rang]))
  const cibles = groupes(tr.doc, rangs)
    .slice(1)
    .map((groupe) => groupe.cle as string)
  const voulues = [...cibles].sort((a, b) => (rangs.get(a) ?? 0) - (rangs.get(b) ?? 0))
  if (voulues.every((cle, rang) => cibles[rang] === cle)) return
  const enPlace = plusLongueSuiteCroissante(cibles.map((cle) => rangs.get(cle) ?? 0))
  const gardees = new Set(cibles.filter((_, rang) => enPlace.has(rang)))
  voulues.forEach((cle, rang) => {
    if (gardees.has(cle)) return
    const groupe = groupes(tr.doc, rangs).find((un) => un.cle === cle) as Groupe
    const contenu = tr.doc.slice(groupe.debut, groupe.fin).content
    tr.delete(groupe.debut, groupe.fin)
    const apres = groupes(tr.doc, rangs).find((un) => un.cle === (rang > 0 ? voulues[rang - 1] : null)) as Groupe
    tr.insert(apres.fin, contenu)
  })
}

/** Ce que rend la fusion : les blocs tenus, les conflits, les blocs gardés qui reparaissent, la transaction (`null` : rien à faire). */
export type Fusion = { base: Map<string, Tenu>; conflits: Map<string, ConflitDuBloc>; gardes: string[]; transaction: Transaction | null }

/** Les blocs relus fondus dans le document d'`etat` ; `base` : les blocs servis tenus jusqu'ici, dans leur ordre. */
export function fusionner(etat: EditorState, base: ReadonlyMap<string, Tenu>, servis: readonly Servi[], conflits: ReadonlyMap<string, ConflitDuBloc>): Fusion {
  const plan = decider(etat.doc, base, servis, conflits)
  const schema = etat.schema
  const tr = etat.tr
  const decalages = new Map<string, (decalage: number) => number>()
  for (const servi of plan.remplacer) {
    const place = trouver(tr.doc, servi.id)
    if (!place) continue
    const nouveau = noeudDuBloc(servi, schema)
    decalages.set(servi.id, correspondance(place.noeud, nouveau))
    tr.replaceWith(place.pos, place.pos + place.noeud.nodeSize, nouveau)
  }
  for (const servi of plan.identites) {
    const place = trouver(tr.doc, servi.id)
    if (!place) continue
    if (place.noeud.attrs.revision !== servi.revision) tr.setNodeAttribute(place.pos, "revision", servi.revision)
    if (place.noeud.attrs.ref !== (servi.ref ?? null)) tr.setNodeAttribute(place.pos, "ref", servi.ref ?? null)
  }
  const ordre = servis.map((servi) => servi.id)
  for (const servi of plan.inserer) tr.insert(placeDInsertion(tr.doc, ordre, servi.id), noeudDuBloc(servi, schema))
  for (const id of plan.supprimer) {
    const place = trouver(tr.doc, id)
    if (!place) continue
    // Le document garde un bloc : le dernier retiré laisse un Texte vide, neuf, comme une page vide.
    if (tr.doc.childCount === 1) tr.replaceWith(place.pos, place.pos + place.noeud.nodeSize, Fragment.from(schema.nodes.paragraph.create()))
    else tr.delete(place.pos, place.pos + place.noeud.nodeSize)
  }
  if (plan.reordonner) reordonner(tr, ordre)
  if (!tr.docChanged) return { base: plan.base, conflits: plan.conflits, gardes: plan.gardes, transaction: null }
  garderLaSelection(etat, tr, decalages)
  tr.setMeta(META_EXTERNE, true).setMeta("addToHistory", false)
  return { base: plan.base, conflits: plan.conflits, gardes: plan.gardes, transaction: tr }
}

/** Les conflits dont le bloc n'est plus dans le document. */
export const conflitsEffaces = (doc: Noeud, conflits: ReadonlyMap<string, ConflitDuBloc>) => [...conflits.values()].filter(({ id }) => trouver(doc, id) === null)

/**
 * Les conflits des blocs que l'édition de texte a effacés (Retour arrière à leur début, une coupe), levés : aucun de leurs
 * gestes ne retrouverait le bloc, et rien ne partirait plus. La version enregistrée reparaît à sa place, comme celle d'un
 * bloc supprimé ici et changé ailleurs ; un bloc supprimé ailleurs aussi s'en va.
 */
export function leverLesEffaces(etat: EditorState, base: ReadonlyMap<string, Tenu>, conflits: ReadonlyMap<string, ConflitDuBloc>): Omit<Fusion, "gardes"> {
  const suite = { base: new Map(base), conflits: new Map(conflits) }
  const { tr } = etat
  for (const { id, servi } of conflitsEffaces(etat.doc, conflits)) {
    suite.conflits.delete(id)
    if (!servi) {
      suite.base.delete(id)
      continue
    }
    const noeud = noeudDuBloc(servi, etat.schema)
    suite.base.set(id, { bloc: servi, noeud })
    tr.insert(placeDInsertion(tr.doc, [...base.keys()], id), noeud)
  }
  return { ...suite, transaction: tr.docChanged ? tr.setMeta(META_EXTERNE, true).setMeta("addToHistory", false) : null }
}
