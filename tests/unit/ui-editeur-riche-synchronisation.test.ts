import { history, undo } from "@tiptap/pm/history"
import type { Node as Noeud } from "@tiptap/pm/model"
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FileDEnvois } from "../../packages/plateforme/ui/noeud/editeur/file-d-operations"
import type { BlocEdite } from "../../packages/plateforme/ui/noeud/editeur/modele"
import { blocDuNoeud, documentDesBlocs } from "../../packages/plateforme/ui/noeud/editeur-riche/document"
import type { Servi } from "../../packages/plateforme/ui/noeud/editeur-riche/fusion"
import { EDITEUR } from "../../packages/plateforme/ui/noeud/libelles"
import { schemaDuDocument } from "../../packages/plateforme/ui/noeud/editeur-riche/schema"
import { DIFFERE_MS, lireLaPage, SynchronisationDuDocument } from "../../packages/plateforme/ui/noeud/editeur-riche/synchronisation"

// La synchronisation du document de l'éditeur riche (étape 2) : la différence du document part par la vraie file
// d'opérations, contre un service simulé qui tient les blocs, leurs révisions et refuse une révision périmée ; les
// écritures venues d'ailleurs (un assistant, un autre onglet) s'écrivent dans ce service et se relisent par la veille
// confiée. Un état ProseMirror avec son historique tient lieu d'éditeur : sans DOM monté.

const schema = schemaDuDocument()
const CHEMIN = "ventes/offre"
const idDe = (rang: number) => `00000000-0000-4000-8000-${String(rang).padStart(12, "0")}`

type Op = { op: string; block?: string; after_block?: string; revision?: number; input?: { type: string; text?: string; data?: Record<string, unknown>; key?: string } }
type Corps = { path: string; base_revision: number; publish?: boolean; ops?: Op[] }

const repondre = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

/** Le service : les blocs du brouillon, la révision publiée ; une écriture est entière ou rien, comme `write`. */
class Service {
  blocs: Servi[]
  revision = 3
  ecritures: Corps[] = []
  /** Le refus de l'écriture suivante, comme une page publiée entre-temps (`stale_revision`). */
  refus: string | null = null
  /** Un envoi retenu en route jusqu'à ce que le test le relâche. */
  retenue: Promise<void> | null = null
  private compteur = 0

  constructor(textes: string[]) {
    this.blocs = textes.map((text, rang) => ({ id: idDe(rang), ref: `r${rang}`, revision: 2, type: "paragraph", text, data: {}, key: null }))
  }

  /** Une écriture venue d'ailleurs, publiée : la révision de la page monte, et celle de chaque bloc changé. */
  ailleurs(changer: (blocs: Servi[]) => Servi[]): void {
    const avant = new Map(this.blocs.map((bloc) => [bloc.id, bloc]))
    this.blocs = changer(this.blocs.map((bloc) => ({ ...bloc }))).map((bloc) => {
      const ancien = avant.get(bloc.id)
      return ancien && (ancien.text !== bloc.text || ancien.type !== bloc.type) ? { ...bloc, revision: ancien.revision + 1 } : bloc
    })
    this.revision += 1
  }

  nouveau(text: string): Servi {
    this.compteur += 1
    return { id: `a${String(this.compteur).padStart(7, "0")}-0000-4000-8000-000000000000`, ref: `n${this.compteur}`, revision: 1, type: "paragraph", text, data: {}, key: null }
  }

  async repondre(adresse: string, init?: RequestInit): Promise<Response> {
    if (adresse.startsWith("/api/platform/nodes/view")) return repondre(200, { data: { revision: this.revision, blocks: this.blocs, draft: null } })
    const corps = JSON.parse(String(init?.body)) as Corps
    this.ecritures.push(corps)
    if (this.retenue) await this.retenue
    if (this.refus) {
      const code = this.refus
      this.refus = null
      return repondre(409, { error: { code } })
    }
    const blocs = [...this.blocs]
    const touched: { op: string; blocks: { id: string; ref: string; revision: number }[] }[] = []
    for (const op of corps.ops ?? []) {
      const rang = blocs.findIndex((bloc) => bloc.id === op.block)
      const vise = blocs[rang]
      if (op.op !== "insert_after" && !vise) return repondre(404, { error: { code: "not_found" } })
      if (op.revision !== undefined && vise.revision !== op.revision) return repondre(409, { error: { code: "stale_revision" } })
      if (op.op === "replace_block" && op.input) blocs[rang] = { ...vise, type: op.input.type, text: op.input.text ?? null, data: op.input.data ?? {}, key: op.input.key ?? null, revision: vise.revision + 1 }
      if (op.op === "delete_block") blocs.splice(rang, 1)
      if (op.op === "move_block") {
        blocs.splice(rang, 1)
        blocs.splice(op.after_block ? blocs.findIndex((bloc) => bloc.id === op.after_block) + 1 : 0, 0, vise)
      }
      if (op.op === "insert_after" && op.input) {
        const neuf = { ...this.nouveau(op.input.text ?? ""), type: op.input.type, data: op.input.data ?? {} }
        blocs.splice(op.block ? rang + 1 : 0, 0, neuf)
        touched.push({ op: op.op, blocks: [{ id: neuf.id, ref: neuf.ref ?? "", revision: neuf.revision }] })
        continue
      }
      const ecrit = blocs.find((bloc) => bloc.id === op.block)
      touched.push({ op: op.op, blocks: ecrit ? [{ id: ecrit.id, ref: ecrit.ref ?? "", revision: ecrit.revision }] : [] })
    }
    this.blocs = blocs
    return repondre(200, { data: { path: corps.path, revision: this.revision, status: "draft", draft_stamp: `2026-12-17T10:00:0${this.ecritures.length % 10}.000000+00:00`, touched } })
  }

  /** Les opérations écrites, sans les identifiants : ce qui est parti, dans l'ordre. */
  operations(): string[] {
    return this.ecritures.flatMap((corps) => (corps.ops ?? []).map((op) => `${op.op}${op.revision === undefined ? "" : `@${op.revision}`}${op.input?.text === undefined ? "" : ` « ${op.input.text} »`}`))
  }
}

/** Un éditeur : l'état et son historique, la vraie file, la synchronisation qui voit chaque transaction. */
function monter(textes: string[]) {
  const service = new Service(textes)
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (adresse, init) => service.repondre(String(adresse), init)),
  )
  const file = new FileDEnvois(CHEMIN, { revision: service.revision, tampon: null })
  let etat = EditorState.create({ doc: documentDesBlocs(service.blocs, schema), plugins: [history()] })
  let synchronisation: SynchronisationDuDocument | null = null
  const vue = {
    get state() {
      return etat
    },
    dispatch(tr: Transaction) {
      etat = etat.apply(tr)
      synchronisation?.apresTransaction(tr)
    },
  }
  synchronisation = new SynchronisationDuDocument({ vue, file, lire: () => lireLaPage(CHEMIN), servis: service.blocs })
  const sync = synchronisation
  /** Le début du contenu du bloc de rang `rang`. */
  const dans = (rang: number) => {
    let position = 0
    for (let un = 0; un < rang; un++) position += etat.doc.child(un).nodeSize
    return position + 1
  }
  return {
    service,
    file,
    sync,
    vue,
    dans,
    taper: (rang: number, decalage: number, texte: string) => vue.dispatch(etat.tr.insertText(texte, dans(rang) + decalage)),
    placer: (rang: number, decalage: number) => vue.dispatch(etat.tr.setSelection(TextSelection.create(etat.doc, dans(rang) + decalage))),
    /** La veille passe une révision changée : celle que la file a confiée à la synchronisation. */
    veiller: async () => {
      file.veilleConfiee()?.()
      await vi.advanceTimersByTimeAsync(0)
    },
    textes: () => enfants(etat.doc).map((noeud) => blocDuNoeud(noeud).text),
    blocs: (): BlocEdite[] => enfants(etat.doc).map((noeud) => blocDuNoeud(noeud)),
    curseur: () => ({ rang: etat.selection.$head.index(0), decalage: etat.selection.head - dans(etat.selection.$head.index(0)) }),
    annuler: () => undo(etat, vue.dispatch),
  }
}

const enfants = (doc: Noeud) => Array.from({ length: doc.childCount }, (_, rang) => doc.child(rang))
const apresLeDiffere = () => vi.advanceTimersByTimeAsync(DIFFERE_MS)

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("SynchronisationDuDocument, sending", () => {
  it("should send typed text after 1 200 ms without a keystroke, on the read revision, once", async () => {
    const page = monter(["Un", "Deux", "Trois"])
    const frappes = vi.fn()
    page.file.ecouterLesFrappes(frappes)
    page.taper(1, 4, " et")
    await vi.advanceTimersByTimeAsync(DIFFERE_MS - 1)
    page.taper(1, 7, " demi")
    await vi.advanceTimersByTimeAsync(DIFFERE_MS - 1)
    expect(page.service.ecritures).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect({ operations: page.service.operations(), base: page.service.ecritures[0].base_revision, frappes: frappes.mock.calls.length }).toEqual({ operations: ["replace_block@2 « Deux et demi »"], base: 3, frappes: 2 })
    // Rien de plus ne part : le bloc tient la révision rendue, et les deux autres n'ont jamais été touchés.
    page.sync.enregistrer()
    await apresLeDiffere()
    expect(page.service.ecritures).toHaveLength(1)
    expect(page.vue.state.doc.child(1).attrs.revision).toBe(3)
  })

  it("should send the structure at once, and give the new block the identity the service made", async () => {
    const page = monter(["Un", "Deux"])
    page.vue.dispatch(page.vue.state.tr.split(page.dans(0) + 2).insertText("Neuf", page.dans(0) + 4))
    await vi.advanceTimersByTimeAsync(0)
    const neuf = page.service.blocs[1]
    expect({ operations: page.service.operations(), id: page.vue.state.doc.child(1).attrs.id, revision: page.vue.state.doc.child(1).attrs.revision }).toEqual({ operations: ["insert_after « Neuf »"], id: neuf.id, revision: 1 })
    page.taper(1, 4, " bloc")
    page.sync.enregistrer()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.service.operations().slice(1)).toEqual(["replace_block@1 « Neuf bloc »"])
    expect(page.service.blocs.map((bloc) => bloc.text)).toEqual(["Un", "Neuf bloc", "Deux"])
  })

  it("should give a block brought back by undo after its deletion was saved a new identity, and leave it alone afterwards", async () => {
    const page = monter(["Un", "Deux", "Trois"])
    page.vue.dispatch(page.vue.state.tr.delete(page.dans(1) - 1, page.dans(2) - 1))
    await vi.advanceTimersByTimeAsync(0)
    expect(page.service.blocs.map((bloc) => bloc.text)).toEqual(["Un", "Trois"])
    page.annuler()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.service.operations()).toEqual(["delete_block@2", "insert_after « Deux »"])
    const rendu = page.service.blocs[1]
    expect({ id: page.vue.state.doc.child(1).attrs.id, revision: page.vue.state.doc.child(1).attrs.revision }).toEqual({ id: rendu.id, revision: rendu.revision })
    // Une frappe ailleurs ne réécrit pas le bloc revenu, puis une frappe dedans le remplace, sans le recréer.
    page.taper(0, 2, " bis")
    await apresLeDiffere()
    page.taper(1, 4, " bis")
    await apresLeDiffere()
    expect(page.service.operations().slice(2)).toEqual(["replace_block@2 « Un bis »", "replace_block@1 « Deux bis »"])
    expect(page.service.blocs.map((bloc) => bloc.id)).toEqual([idDe(0), rendu.id, idDe(2)])
  })

  it("should read what an assistant writes in a block brought back by undo, without a second copy", async () => {
    const page = monter(["Un", "Deux", "Trois"])
    page.vue.dispatch(page.vue.state.tr.delete(page.dans(1) - 1, page.dans(2) - 1))
    await vi.advanceTimersByTimeAsync(0)
    page.annuler()
    await vi.advanceTimersByTimeAsync(0)
    page.service.ailleurs((blocs) => blocs.map((bloc) => (bloc.text === "Deux" ? { ...bloc, text: "Deux, relu" } : bloc)))
    await page.veiller()
    expect(page.textes()).toEqual(["Un", "Deux, relu", "Trois"])
    page.taper(0, 2, " bis")
    await apresLeDiffere()
    expect(page.service.blocs.map((bloc) => bloc.text)).toEqual(["Un bis", "Deux, relu", "Trois"])
  })

  it("should give a new identity to a block brought back while its deletion is still on its way", async () => {
    const page = monter(["Un", "Deux", "Trois"])
    let relacher = () => {}
    page.service.retenue = new Promise((suite) => (relacher = suite))
    page.vue.dispatch(page.vue.state.tr.delete(page.dans(1) - 1, page.dans(2) - 1))
    await vi.advanceTimersByTimeAsync(0)
    page.annuler()
    page.service.retenue = null
    relacher()
    await vi.advanceTimersByTimeAsync(0)
    page.taper(0, 2, " bis")
    await apresLeDiffere()
    expect(page.service.operations()).toEqual(["delete_block@2", "insert_after « Deux »", "replace_block@2 « Un bis »"])
    expect(page.vue.state.doc.child(1).attrs.id).toBe(page.service.blocs[1].id)
  })

  it("should keep a single queue: what is typed during a write leaves after it, on the revision it returned", async () => {
    const page = monter(["Un", "Deux"])
    let relacher = () => {}
    page.service.retenue = new Promise((fin) => (relacher = fin))
    page.taper(0, 2, " premier")
    page.sync.enregistrer()
    await vi.advanceTimersByTimeAsync(0)
    page.taper(0, 10, " second")
    page.sync.enregistrer()
    page.taper(1, 4, " aussi")
    page.sync.enregistrer()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.service.ecritures).toHaveLength(1)
    page.service.retenue = null
    relacher()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.service.operations()).toEqual(["replace_block@2 « Un premier »", "replace_block@3 « Un premier second »", "replace_block@2 « Deux aussi »"])
    expect(page.service.blocs.map((bloc) => bloc.text)).toEqual(["Un premier second", "Deux aussi"])
  })

  it("should send the pending text when the lone publication asks", async () => {
    const page = monter(["Un"])
    page.taper(0, 2, " deux")
    expect(page.file.preparer()).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.service.operations()).toEqual(["replace_block@2 « Un deux »"])
  })
})

describe("SynchronisationDuDocument, writes from elsewhere", () => {
  it("should apply a write from elsewhere to untouched blocks, keep the caret, and send nothing back", async () => {
    const page = monter(["Bonjour", "Deux", "Trois"])
    page.taper(0, 7, " à vous")
    page.placer(0, 3)
    page.service.ailleurs((blocs) => blocs.map((bloc, rang) => (rang === 2 ? { ...bloc, text: "Trois, revu par l'assistant" } : bloc)))
    await page.veiller()
    expect({ textes: page.textes(), curseur: page.curseur() }).toEqual({ textes: ["Bonjour à vous", "Deux", "Trois, revu par l'assistant"], curseur: { rang: 0, decalage: 3 } })
    await apresLeDiffere()
    expect(page.service.operations()).toEqual(["replace_block@2 « Bonjour à vous »"])
  })

  it("should keep the caret at its place in the text of a block rewritten elsewhere", async () => {
    const page = monter(["Un", "Le début et la fin"])
    page.placer(1, "Le début et la ".length)
    page.service.ailleurs((blocs) => [blocs[0], { ...blocs[1], text: "Le tout début et la fin" }])
    await page.veiller()
    expect({ textes: page.textes(), curseur: page.curseur() }).toEqual({ textes: ["Un", "Le tout début et la fin"], curseur: { rang: 1, decalage: "Le tout début et la ".length } })
  })

  it("should insert, remove and reorder untouched blocks as the page read says, around a new local block", async () => {
    const page = monter(["Un", "Deux", "Trois"])
    page.vue.dispatch(page.vue.state.tr.split(page.dans(2) + 5))
    await vi.advanceTimersByTimeAsync(0)
    // Le Texte vide neuf ne part pas : il reste ici, après « Trois ».
    page.placer(0, 1)
    const ecritAilleurs = page.service.nouveau("Écrit ailleurs")
    // « Deux » retiré, « Trois » monté en tête, un bloc écrit après « Un ».
    page.service.ailleurs(([un, , trois]) => [trois, un, ecritAilleurs])
    await page.veiller()
    expect({ textes: page.textes(), curseur: page.curseur(), operations: page.service.operations() }).toEqual({ textes: ["Trois", "", "Un", "Écrit ailleurs"], curseur: { rang: 2, decalage: 1 }, operations: [] })
    await apresLeDiffere()
    expect(page.service.operations()).toEqual([])
  })

  it("should never undo a write from elsewhere, even in a block typed here before", async () => {
    const page = monter(["Bonjour", "Deux"])
    page.taper(0, 7, " monde")
    page.taper(1, 4, " fois")
    page.sync.enregistrer()
    await vi.advanceTimersByTimeAsync(0)
    page.service.ailleurs(([un, deux]) => [{ ...un, text: "Bonjour à tous" }, deux])
    await page.veiller()
    expect(page.textes()).toEqual(["Bonjour à tous", "Deux fois"])
    page.annuler()
    expect(page.textes()).toEqual(["Bonjour à tous", "Deux"])
    // La frappe d'ici dans le bloc réécrit ailleurs ne s'annule plus : elle défairait une partie du texte relu.
    page.annuler()
    expect(page.textes()).toEqual(["Bonjour à tous", "Deux"])
    page.sync.enregistrer()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.service.blocs.map((bloc) => bloc.text)).toEqual(["Bonjour à tous", "Deux"])
  })

  it("should wait for the editor's write in flight before reading the page", async () => {
    const page = monter(["Un", "Deux"])
    let relacher = () => {}
    page.service.retenue = new Promise((fin) => (relacher = fin))
    page.taper(0, 2, " ici")
    page.sync.enregistrer()
    await vi.advanceTimersByTimeAsync(0)
    page.service.ailleurs(([un, deux]) => [un, { ...deux, text: "Deux ailleurs" }])
    await page.veiller()
    expect({ textes: page.textes(), lectures: vi.mocked(fetch).mock.calls.filter(([adresse]) => String(adresse).includes("nodes/view")).length }).toEqual({ textes: ["Un ici", "Deux"], lectures: 0 })
    page.service.retenue = null
    relacher()
    await vi.advanceTimersByTimeAsync(0)
    expect({ textes: page.textes(), conflits: page.sync.lire().conflits, operations: page.service.operations() }).toEqual({ textes: ["Un ici", "Deux ailleurs"], conflits: [], operations: ["replace_block@2 « Un ici »"] })
  })

  it("should take only the revision of a block that already reads what the page shows", async () => {
    const page = monter(["Un"])
    page.taper(0, 2, " deux")
    page.service.ailleurs(([un]) => [{ ...un, text: "Un deux" }])
    await page.veiller()
    await apresLeDiffere()
    expect({ conflits: page.sync.lire().conflits, operations: page.service.operations(), revision: page.vue.state.doc.child(0).attrs.revision }).toEqual({ conflits: [], operations: [], revision: 3 })
  })
})

describe("SynchronisationDuDocument, conflicts", () => {
  it("should put a block changed on both sides in conflict, send nothing, then send the final text on the saved revision", async () => {
    const page = monter(["Un", "Deux"])
    page.taper(1, 4, " ici")
    page.taper(0, 2, " aussi")
    page.service.ailleurs(([un, deux]) => [un, { ...deux, text: "Deux ailleurs" }])
    await page.veiller()
    await apresLeDiffere()
    expect({ textes: page.textes(), conflits: page.sync.lire().conflits.map(({ nature, servi }) => [nature, servi?.text]), operations: page.service.operations(), retient: page.file.preparer() }).toEqual({
      textes: ["Un aussi", "Deux ici"],
      conflits: [["change", "Deux ailleurs"]],
      operations: [],
      retient: false,
    })
    page.sync.enregistrerLeTexteFinal(page.service.blocs[1].id, "Deux ici et ailleurs")
    await vi.advanceTimersByTimeAsync(0)
    expect({ textes: page.textes(), operations: page.service.operations(), conflits: page.sync.lire().conflits }).toEqual({
      textes: ["Un aussi", "Deux ici et ailleurs"],
      operations: ["replace_block@2 « Un aussi »", "replace_block@3 « Deux ici et ailleurs »"],
      conflits: [],
    })
  })

  it("should give the saved version back when the person abandons their text, without writing", async () => {
    const page = monter(["Un"])
    page.taper(0, 2, " ici")
    page.service.ailleurs(([un]) => [{ ...un, text: "Un ailleurs" }])
    await page.veiller()
    page.sync.abandonnerMonTexte(page.service.blocs[0].id)
    await apresLeDiffere()
    expect({ textes: page.textes(), operations: page.service.operations(), conflits: page.sync.lire().conflits }).toEqual({ textes: ["Un ailleurs"], operations: [], conflits: [] })
  })

  it("should put a block touched here and removed elsewhere in conflict, and reinsert it as a new block", async () => {
    const page = monter(["Un", "Deux"])
    page.taper(1, 4, " ici")
    const [, deux] = page.service.blocs
    page.service.ailleurs(([un]) => [un])
    await page.veiller()
    expect(page.sync.lire().conflits.map(({ nature, servi }) => [nature, servi])).toEqual([["supprime", null]])
    page.sync.reinsererMonTexte(deux.id)
    await vi.advanceTimersByTimeAsync(0)
    expect({ operations: page.service.operations(), servis: page.service.blocs.map((bloc) => bloc.text) }).toEqual({ operations: ["insert_after « Deux ici »"], servis: ["Un", "Deux ici"] })
  })

  it("should give the saved version back when text editing erases a block changed elsewhere, say it, and send the rest", async () => {
    const page = monter(["Un", "Deux", "Trois"])
    page.taper(1, 4, " ici")
    page.service.ailleurs(([un, deux, trois]) => [un, { ...deux, text: "Deux ailleurs" }, trois])
    await page.veiller()
    // Retour arrière au début du bloc : son texte rejoint le bloc d'avant.
    page.vue.dispatch(page.vue.state.tr.join(page.dans(1) - 1))
    await vi.advanceTimersByTimeAsync(0)
    expect({ textes: page.textes(), conflits: page.sync.lire().conflits, annonce: page.sync.lire().annonce?.message, operations: page.service.operations() }).toEqual({
      textes: ["UnDeux ici", "Deux ailleurs", "Trois"],
      conflits: [],
      annonce: EDITEUR.blocGarde,
      operations: ["replace_block@2 « UnDeux ici »"],
    })
    page.taper(2, 5, " aussi")
    await apresLeDiffere()
    expect(page.service.blocs.map((bloc) => bloc.text)).toEqual(["UnDeux ici", "Deux ailleurs", "Trois aussi"])
    // « Annuler » rend le texte d'ici à côté de la version enregistrée : aucun des deux ne se perd.
    page.annuler()
    page.annuler()
    await apresLeDiffere()
    expect(page.service.blocs.map((bloc) => bloc.text)).toEqual(["Un", "Deux ici", "Deux ailleurs", "Trois"])
    expect(page.textes()).toEqual(["Un", "Deux ici", "Deux ailleurs", "Trois"])
  })

  it("should let go of a block removed elsewhere when text editing erases it too, and send the rest", async () => {
    const page = monter(["Un", "Deux", "Trois"])
    page.taper(1, 4, " ici")
    page.service.ailleurs(([un, , trois]) => [un, trois])
    await page.veiller()
    page.vue.dispatch(page.vue.state.tr.join(page.dans(1) - 1))
    await vi.advanceTimersByTimeAsync(0)
    expect({ textes: page.textes(), conflits: page.sync.lire().conflits, annonce: page.sync.lire().annonce, operations: page.service.operations() }).toEqual({
      textes: ["UnDeux ici", "Trois"],
      conflits: [],
      annonce: null,
      operations: ["replace_block@2 « UnDeux ici »"],
    })
  })

  it("should follow the text of a block in conflict at each keystroke, without publishing a new state", async () => {
    const page = monter(["Un", "Deux"])
    page.taper(1, 4, " ici")
    page.service.ailleurs(([un, deux]) => [un, { ...deux, text: "Deux ailleurs" }])
    await page.veiller()
    await apresLeDiffere()
    const lus: (string | null | undefined)[] = []
    const cesser = page.sync.suivreLesTextes(() => lus.push(page.sync.local(idDe(1))?.text))
    page.taper(1, 8, " m")
    const etat = page.sync.lire()
    page.taper(1, 10, "ême")
    expect({ lus, memeEtat: page.sync.lire() === etat }).toEqual({ lus: ["Deux ici m", "Deux ici même"], memeEtat: true })
    cesser()
    page.taper(1, 13, " !")
    expect(lus).toHaveLength(2)
  })

  it("should reread the page after a stale revision, open the conflict, and leave the queue running", async () => {
    const page = monter(["Un", "Deux"])
    page.taper(1, 4, " ici")
    // Écrit ailleurs sans que la veille l'ait vu : l'envoi part sur l'ancienne révision.
    page.service.ailleurs(([un, deux]) => [un, { ...deux, text: "Deux ailleurs" }])
    await apresLeDiffere()
    expect({ conflits: page.sync.lire().conflits.map(({ nature }) => nature), occupee: page.file.lire().occupee, arretee: page.file.lire().arretee }).toEqual({ conflits: ["change"], occupee: false, arretee: false })
    page.sync.abandonnerMonTexte(page.service.blocs[1].id)
    page.taper(0, 2, " encore")
    page.sync.enregistrer()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.service.operations()).toEqual(["replace_block@2 « Deux ici »", "replace_block@2 « Un encore »"])
  })

  it("should resend after a stale revision when the reread page changed nothing the person touched", async () => {
    const page = monter(["Un", "Deux"])
    page.taper(1, 4, " ici")
    // Une publication venue d'ailleurs a changé un autre bloc : le service refuse le brouillon parti sur l'ancienne page.
    page.service.ailleurs(([un, deux]) => [{ ...un, text: "Un ailleurs" }, deux])
    page.service.refus = "stale_revision"
    await apresLeDiffere()
    expect({ textes: page.textes(), operations: page.service.operations(), bases: page.service.ecritures.map((corps) => corps.base_revision), conflits: page.sync.lire().conflits }).toEqual({
      textes: ["Un ailleurs", "Deux ici"],
      operations: ["replace_block@2 « Deux ici »", "replace_block@2 « Deux ici »"],
      bases: [3, 4],
      conflits: [],
    })
  })

  it("should stop writing after a write refused for itself, and ask to reload", async () => {
    const page = monter(["Un"])
    page.taper(0, 2, " ici")
    page.service.refus = "invalid_arguments"
    await apresLeDiffere()
    page.taper(0, 6, " encore")
    page.sync.enregistrer()
    await apresLeDiffere()
    expect({ alerte: page.sync.lire().alerte, operations: page.service.operations(), arretee: page.file.lire().arretee, retient: !page.file.preparer() }).toEqual({
      alerte: { message: "Cette modification a été refusée : rechargez la page pour retrouver les blocs enregistrés.", copier: false, recharger: true, reessayer: false },
      operations: ["replace_block@2 « Un ici »"],
      arretee: false,
      retient: true,
    })
  })

  it("should say the refusal and wait for « Réessayer » when the reread page changed nothing", async () => {
    const page = monter(["Un"])
    page.taper(0, 2, " ici")
    page.service.refus = "stale_revision"
    await apresLeDiffere()
    expect({ alerte: page.sync.lire().alerte?.reessayer, arretee: page.file.lire().arretee }).toEqual({ alerte: true, arretee: true })
    page.sync.relancer()
    await vi.advanceTimersByTimeAsync(0)
    expect({ operations: page.service.operations(), alerte: page.sync.lire().alerte, servis: page.service.blocs.map((bloc) => bloc.text) }).toEqual({ operations: ["replace_block@2 « Un ici »", "replace_block@2 « Un ici »"], alerte: null, servis: ["Un ici"] })
  })
})
