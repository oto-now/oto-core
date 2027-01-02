// Les blocs d'une page en document, et le document en opérations par bloc (étape 1 de l'éditeur riche). Le stockage ne
// change pas : un bloc par ligne, son texte en markdown en ligne. La différence entre le document et les blocs servis
// donne les opérations de la file actuelle (`replace_block`, `insert_after`, `delete_block`, `move_block`), avec les
// révisions lues, chaque bloc contrôlé par `controler` comme dans l'éditeur actuel. Un bloc dont le nœud n'a pas changé
// n'est jamais réécrit, même si son texte ne se réécrirait pas à l'octet.
import type { Node as Noeud, Schema } from "@tiptap/pm/model"
import type { WriteOpBody } from "../../../schemas"
import { imageAddress } from "../../../schemas/image-address"
import { formeDe, type BlocEdite } from "../editeur/modele"
import { controler, estVide, operationDeplacer, operationInserer, operationRemplacer, operationSupprimer } from "../editeur/operations"
import { texteDuContenu } from "./ecriture"
import { EDITEUR_RICHE } from "./libelles"
import { contenuDuTexte } from "./lecture"
import { contenuDeLaListe, donneesDeLaListe, peutSeLire } from "./listes"
import { BLOC_ATOME, BLOCS_DE_CODE, BLOCS_DE_LISTE, BLOCS_DE_TEXTE } from "./schema"

/**
 * Le nœud d'un bloc : un bloc de texte porte son contenu, une liste ses éléments ; tout autre bloc, ou une liste dont le
 * `data` ne se lit pas en éléments, est un atome qui le garde tel quel.
 */
export function noeudDuBloc(bloc: BlocEdite, schema: Schema): Noeud {
  const attrs = { id: bloc.id ?? null, ref: bloc.ref ?? null, revision: bloc.revision ?? null, cle: bloc.key, donnees: bloc.data }
  if (BLOCS_DE_CODE.has(bloc.type)) return schema.nodes[bloc.type].create(attrs, bloc.text ? schema.text(bloc.text) : null)
  if (BLOCS_DE_TEXTE.has(bloc.type)) return schema.nodes[bloc.type].create(attrs, contenuDuTexte(bloc.text ?? "", schema))
  if (BLOCS_DE_LISTE.has(bloc.type) && bloc.text === null && peutSeLire(bloc.type, bloc.data)) {
    const { donnees, contenu } = contenuDeLaListe(bloc.type, bloc.data, schema)
    return schema.nodes[bloc.type].create({ ...attrs, donnees }, contenu)
  }
  return schema.nodes[BLOC_ATOME].create({ ...attrs, type: bloc.type, texte: bloc.text })
}

/** Le document d'une page : un nœud par bloc, dans l'ordre ; une page sans bloc a un Texte vide, neuf. */
export function documentDesBlocs(blocs: readonly BlocEdite[], schema: Schema): Noeud {
  const noeuds = blocs.length > 0 ? blocs.map((bloc) => noeudDuBloc(bloc, schema)) : [schema.nodes.paragraph.create()]
  return schema.nodes.doc.create(null, noeuds)
}

/** Le bloc d'un nœud ; `neuf` : un bloc à créer, sans `id`, référence, révision ni clé (une copie ne reprend pas la clé). */
export function blocDuNoeud(noeud: Noeud, neuf = false): BlocEdite {
  const { id, ref, revision, cle, donnees } = noeud.attrs
  const identite = neuf ? { key: null } : { ...(typeof id === "string" ? { id } : {}), ...(typeof ref === "string" ? { ref } : {}), ...(typeof revision === "number" ? { revision } : {}), key: typeof cle === "string" ? cle : null }
  // `donnees` est posé par `noeudDuBloc` (le `data` servi) ou par le schéma (`{}`) : toujours un objet.
  const data = { ...(donnees as Record<string, unknown>) }
  if (noeud.type.name === BLOC_ATOME) return { ...identite, type: String(noeud.attrs.type), text: typeof noeud.attrs.texte === "string" ? noeud.attrs.texte : null, data }
  if (BLOCS_DE_LISTE.has(noeud.type.name)) return { ...identite, type: noeud.type.name, text: null, data: donneesDeLaListe(noeud) }
  const text = BLOCS_DE_CODE.has(noeud.type.name) ? noeud.textContent : texteDuContenu(noeud.content, noeud.type.name === "heading")
  return { ...identite, type: noeud.type.name, text, data }
}

/**
 * Un bloc neuf vide ne part pas (un Texte, un titre, une liste, un tableau ou un repli encore vides), comme dans l'éditeur
 * actuel. Un bloc qu'on n'écrit pas (référence, appel, type inconnu : `formeDe` nul), posé par un geste (la référence d'un
 * CSV importé, un recollage), n'est jamais vide : il porte ses données, et part.
 */
const videANePasEnvoyer = (bloc: BlocEdite) => estVide(bloc) && formeDe(bloc) !== null

/** Les rangs (dans `valeurs`) d'une plus longue suite croissante : les blocs qui restent en place, les autres se déplacent. */
export function plusLongueSuiteCroissante(valeurs: readonly number[]): Set<number> {
  const fins: number[] = []
  const precedents: number[] = []
  valeurs.forEach((valeur, rang) => {
    let bas = 0
    let haut = fins.length
    while (bas < haut) {
      const milieu = (bas + haut) >> 1
      if (valeurs[fins[milieu]] < valeur) bas = milieu + 1
      else haut = milieu
    }
    precedents[rang] = bas > 0 ? fins[bas - 1] : -1
    fins[bas] = rang
  })
  const gardes = new Set<number>()
  for (let rang = fins.length > 0 ? fins[fins.length - 1] : -1; rang !== -1; rang = precedents[rang]) gardes.add(rang)
  return gardes
}

/** Un bloc que le contrôle retient (`controler`) : son rang dans le document et le message de l'éditeur. */
export type BlocRetenu = { rang: number; message: string }

/** L'adresse extérieure d'une image ; `null` pour une image jointe ou tout autre bloc. */
const adresseDImage = (bloc: BlocEdite): string | null => (bloc.type === "image" && typeof bloc.data.src === "string" ? bloc.data.src : null)

type Place = { noeud: Noeud; rang: number; servi: (BlocEdite & { id: string; revision: number }) | null }

/** Une opération de la différence, et le rang dans le document du nœud qu'elle écrit (`null` : une suppression). */
export type OperationDuDocument = { operation: WriteOpBody; rang: number | null }

/** Le nœud qu'un bloc servi a dans le document quand personne n'y touche : par défaut, celui que sa lecture donne. */
export type NoeudServi = (bloc: BlocEdite & { id: string; revision: number }) => Noeud

/**
 * Les opérations qui font des blocs servis le document, dans l'ordre où elles s'appliquent : suppressions, blocs
 * changés, déplacements, puis blocs neufs. Un bloc servi garde son `id` à sa première place dans le document ; une
 * autre place qui le porte (une copie) est un bloc neuf. Un bloc neuf vide ne part pas, comme dans l'éditeur actuel.
 * `noeudServi` : le nœud d'un bloc servi non touché ; la synchronisation (étape 2) y passe le nœud qu'elle a envoyé et
 * que le service a pris, qui ne se relit pas toujours à l'identique de son texte écrit.
 */
export function differenceDuDocument(doc: Noeud, servis: readonly BlocEdite[], noeudServi?: NoeudServi): { operations: OperationDuDocument[]; retenus: BlocRetenu[] } {
  const schema = doc.type.schema
  const noeudDe = noeudServi ?? ((bloc: BlocEdite) => noeudDuBloc(bloc, schema))
  const parId = new Map(servis.flatMap((bloc) => (bloc.id !== undefined && bloc.revision !== undefined ? [[bloc.id, { ...bloc, id: bloc.id, revision: bloc.revision }] as const] : [])))
  const places: Place[] = []
  const vus = new Set<string>()
  doc.forEach((noeud, _decalage, rang) => {
    const id: unknown = noeud.attrs.id
    const servi = typeof id === "string" && !vus.has(id) ? (parId.get(id) ?? null) : null
    if (servi) vus.add(servi.id)
    places.push({ noeud, rang, servi })
  })
  const operations: OperationDuDocument[] = []
  const retenus: BlocRetenu[] = []
  // Les adresses que le service admet telles quelles : celles que la page porte (`server/nodes/write-images.ts`).
  const adresses = new Set(servis.map(adresseDImage))
  const controle = (place: Place, neuf: boolean) => {
    const bloc = blocDuNoeud(place.noeud, neuf)
    // Une image sans `https` qui n'est plus dans la page (supprimée puis « Annuler ») : le service refuserait toute l'écriture.
    const adresse = adresseDImage(bloc)
    if (adresse !== null && !adresses.has(adresse) && imageAddress(adresse) === null) {
      retenus.push({ rang: place.rang, message: EDITEUR_RICHE.imageRetenue })
      return null
    }
    const verdict = controler(bloc)
    if ("message" in verdict) retenus.push({ rang: place.rang, message: verdict.message })
    return "entree" in verdict ? verdict.entree : null
  }
  for (const servi of parId.values()) if (!vus.has(servi.id)) operations.push({ operation: operationSupprimer(servi.id, servi.revision), rang: null })
  for (const place of places) {
    if (!place.servi || place.noeud.eq(noeudDe(place.servi))) continue
    const entree = controle(place, false)
    if (entree) operations.push({ operation: operationRemplacer(place.servi.id, place.servi.revision, entree), rang: place.rang })
  }
  const ordreServi = new Map([...parId.keys()].map((id, rang) => [id, rang]))
  const gardes = places.filter((place) => place.servi !== null)
  const enPlace = plusLongueSuiteCroissante(gardes.map((place) => ordreServi.get(place.servi?.id ?? "") ?? 0))
  gardes.forEach((place, rang) => {
    if (!enPlace.has(rang) && place.servi) operations.push({ operation: operationDeplacer(place.servi.id, rang > 0 ? (gardes[rang - 1].servi?.id ?? null) : null), rang: place.rang })
  })
  // Une suite de blocs neufs s'insère après le dernier bloc servi qui la précède, de la fin vers le début : chaque
  // `insert_after` se pose juste après l'ancre, et la suite garde son ordre.
  const neufs: { ancre: string | null; place: Place }[] = []
  let ancre: string | null = null
  for (const place of places) {
    if (place.servi) ancre = place.servi.id
    else if (!videANePasEnvoyer(blocDuNoeud(place.noeud, true))) neufs.push({ ancre, place })
  }
  for (const { ancre: apres, place } of neufs.reverse()) {
    const entree = controle(place, true)
    if (entree) operations.push({ operation: operationInserer(apres, entree), rang: place.rang })
  }
  retenus.sort((a, b) => a.rang - b.rang)
  return { operations, retenus }
}

/** Les opérations seules de `differenceDuDocument`, avec la lecture de chaque bloc servi. */
export function operationsDuDocument(doc: Noeud, servis: readonly BlocEdite[]): { operations: WriteOpBody[]; retenus: BlocRetenu[] } {
  const { operations, retenus } = differenceDuDocument(doc, servis)
  return { operations: operations.map((une) => une.operation), retenus }
}

/** La structure du document a changé : un bloc ajouté, retiré, déplacé ou changé de forme. */
export function structureChangee(avant: Noeud, apres: Noeud): boolean {
  if (avant.childCount !== apres.childCount) return true
  for (let rang = 0; rang < avant.childCount; rang++) {
    const [un, autre] = [avant.child(rang), apres.child(rang)]
    if (un.type !== autre.type || un.attrs.id !== autre.attrs.id || un.attrs.type !== autre.attrs.type) return true
  }
  return false
}
