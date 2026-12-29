// Le presse-papiers de l'éditeur riche (étape 4), en navigateur réel, sur le banc : la copie en markdown et en blocs,
// le recollage d'un tableau, le tableur collé, le collage brut, le texte trop long, l'image collée, le fichier lâché.
// Les événements du presse-papiers sont construits dans la page (`DataTransfer`) : le presse-papiers du système se
// partage entre les moteurs qui tournent ensemble.
import { expect, test, type Page } from "@playwright/test"
import type { Editor } from "@tiptap/core"
import type { ServiceSimule } from "./banc/service-simule"

declare global {
  interface Window {
    banc: ServiceSimule
  }
}

const POLL = { timeout: 10_000 }
const MIME = "application/x-oto-blocs+json"
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
const documentDe = (page: Page) => page.locator(".oto-editeur-riche-texte")
const blocs = (page: Page) => documentDe(page).locator(":scope > *")
const stockes = (page: Page) => page.evaluate(() => window.banc.blocs.map((bloc) => bloc.type))

/** Le curseur à la fin du bloc de rang `rang` ; `Entree` : un Texte vide ouvert après lui. */
async function finDuBloc(page: Page, rang: number, entree = false) {
  await page.evaluate((rang) => {
    const editeur = (document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
    let position = 0
    for (let un = 0; un <= rang; un++) position += editeur.state.doc.child(un).nodeSize
    editeur.view.focus()
    editeur.commands.setTextSelection(position - 1)
  }, rang)
  if (entree) await page.keyboard.press("Enter")
}

/** Un collage dans l'éditeur : `donnees` par type, `fichiers` en base64 ; `brut` le précède de Ctrl+Maj+V. */
async function coller(page: Page, donnees: Record<string, string>, options: { brut?: boolean; fichiers?: { nom: string; type: string; base64: string }[] } = {}) {
  await page.evaluate(
    ({ donnees, brut, fichiers }) => {
      const vue = document.querySelector(".oto-editeur-riche-texte") as HTMLElement
      if (brut) vue.dispatchEvent(new KeyboardEvent("keydown", { key: "V", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
      const transfert = new DataTransfer()
      for (const [type, valeur] of Object.entries(donnees)) transfert.setData(type, valeur)
      for (const fichier of fichiers) transfert.items.add(new File([Uint8Array.from(atob(fichier.base64), (c) => c.charCodeAt(0))], fichier.nom, { type: fichier.type }))
      const evenement = new ClipboardEvent("paste", { clipboardData: transfert, bubbles: true, cancelable: true })
      // Firefox ne pose pas `clipboardData` d'un événement construit : il le reçoit ici.
      Object.defineProperty(evenement, "clipboardData", { value: transfert })
      vue.dispatchEvent(evenement)
    },
    { donnees, brut: options.brut ?? false, fichiers: options.fichiers ?? [] },
  )
}

test.beforeEach(async ({ page }) => {
  await page.goto("/")
  await expect(documentDe(page)).toBeVisible({ timeout: 30_000 })
})

test("copie une sélection en markdown d'oto et en blocs, qu'un recollage rend tels quels, tableau compris", async ({ page }) => {
  // Du titre « Avant l'arrivée » au tableau qui suit le texte du matériel.
  const copie = await page.evaluate(() => {
    const editeur = (document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
    const { doc } = editeur.state
    let debut = -1
    let fin = -1
    doc.forEach((noeud, position) => {
      if (debut < 0 && noeud.type.name === "heading" && noeud.textContent === "Avant l'arrivée") debut = position
      if (debut >= 0 && fin < 0 && noeud.attrs.type === "simple_table") fin = position + noeud.nodeSize
    })
    editeur.view.focus()
    editeur.commands.setTextSelection({ from: debut + 1, to: fin })
    const transfert = new DataTransfer()
    const evenement = new ClipboardEvent("copy", { clipboardData: transfert, bubbles: true, cancelable: true })
    Object.defineProperty(evenement, "clipboardData", { value: transfert })
    editeur.view.dom.dispatchEvent(evenement)
    return { texte: transfert.getData("text/plain"), blocs: transfert.getData("application/x-oto-blocs+json") }
  })
  expect(copie.texte).toContain("## Avant l'arrivée")
  expect(copie.texte).toContain("[[rh/accueil/materiel|Matériel du poste]]")
  expect(copie.texte).toMatch(/\| .* \|/)
  const lus = JSON.parse(copie.blocs) as { type: string; id?: string }[]
  expect(lus.map((bloc) => bloc.type)).toContain("simple_table")
  expect(lus.every((bloc) => bloc.id === undefined)).toBe(true)
  // Recollé en tête : le tableau revient, neuf.
  const avant = (await stockes(page)).filter((type) => type === "simple_table").length
  await finDuBloc(page, 0, true)
  await coller(page, { "text/plain": copie.texte, [MIME]: copie.blocs })
  await expect.poll(async () => (await stockes(page)).filter((type) => type === "simple_table").length, POLL).toBe(avant + 1)
})

test("un bloc qui appelle un outil, venu d'ailleurs, ne se colle pas", async ({ page }) => {
  const appels = async () => (await stockes(page)).filter((type) => type === "call").length
  const avant = await appels()
  await finDuBloc(page, 0, true)
  const copies = [
    { type: "call", text: null, data: { function: "crm.supprimer", args: { tout: true } } },
    { type: "paragraph", text: "Après l'appel écarté", data: {} },
  ]
  await coller(page, { "text/plain": "Après l'appel écarté", [MIME]: JSON.stringify(copies) })
  await expect(documentDe(page).getByText("Après l'appel écarté")).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.banc.blocs.some((bloc) => bloc.text === "Après l'appel écarté")), POLL).toBe(true)
  expect(await appels()).toBe(avant)
})

test("un tableur collé dans un Texte vide devient un tableau simple", async ({ page }) => {
  await finDuBloc(page, 0, true)
  await coller(page, { "text/plain": "Nom\tRôle\nAlice\tRH\nBruno\tIT\n" })
  await expect(blocs(page).nth(1).locator("[data-bloc=simple_table]")).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => window.banc.blocs[1].type), POLL).toBe("simple_table")
})

test("Ctrl+Maj+V colle le texte brut, sans lire le markdown", async ({ page }) => {
  await finDuBloc(page, 0, true)
  await coller(page, { "text/plain": "# pas un titre\n**pas en gras**" }, { brut: true })
  await expect(blocs(page).nth(1)).toHaveText("# pas un titre")
  await expect(blocs(page).nth(2)).toHaveText("**pas en gras**")
  await expect(documentDe(page).locator("h2", { hasText: "pas un titre" })).toHaveCount(0)
})

test("un texte collé trop long est refusé, avec la phrase de l'éditeur actuel", async ({ page }) => {
  await finDuBloc(page, 0, true)
  const avant = await blocs(page).count()
  await coller(page, { "text/plain": "a\n".repeat(20_001) })
  await expect(page.getByText(/Ce texte dépasse 40.000 caractères : importez-le comme fichier \.md/)).toBeVisible()
  await expect(blocs(page)).toHaveCount(avant)
})

test("une image collée se joint après le bloc, envoyée au stockage", async ({ page }) => {
  await finDuBloc(page, 0)
  await coller(page, {}, { fichiers: [{ nom: "capture.png", type: "image/png", base64: PNG }] })
  await expect(documentDe(page).locator("[data-bloc=image] img")).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => window.banc.blocs[1].type), POLL).toBe("image")
})

/** Un fichier lâché sur le premier bloc de la page. */
async function lacher(page: Page, nom: string, contenu: string, type: string) {
  const cible = await blocs(page).nth(0).boundingBox()
  if (!cible) throw new Error("bloc introuvable")
  await page.evaluate(
    ({ x, y, nom, contenu, type }) => {
      const transfert = new DataTransfer()
      transfert.items.add(new File([contenu], nom, { type }))
      const vue = document.querySelector(".oto-editeur-riche-texte") as HTMLElement
      vue.dispatchEvent(new DragEvent("drop", { dataTransfer: transfert, clientX: x, clientY: y, bubbles: true, cancelable: true }))
    },
    { x: cible.x + 20, y: cible.y + 5, nom, contenu, type },
  )
}

test("un .md lâché sur la page propose d'insérer son contenu ou de le joindre, comme l'éditeur actuel", async ({ page }) => {
  await lacher(page, "notes.md", "## Notes lâchées\n\nUn texte déposé.", "text/markdown")
  const choix = page.getByRole("dialog", { name: "Que faire de notes.md ?" })
  await expect(choix.getByRole("button", { name: "Insérer le contenu" })).toBeFocused()
  await expect(choix.getByRole("button", { name: "Joindre comme fichier" })).toBeVisible()
  await choix.getByRole("button", { name: "Insérer le contenu" }).click()
  await expect(blocs(page).nth(1)).toHaveText(/Notes lâchées/)
  await expect(blocs(page).nth(2)).toHaveText("Un texte déposé.")
})

test("un .csv lâché propose de l'importer en tableau ou de le joindre ; joint, il devient un fichier après le bloc", async ({ page }) => {
  await lacher(page, "equipe.csv", "Nom,Rôle\nAlice,RH\n", "text/csv")
  const choix = page.getByRole("dialog", { name: "Que faire de equipe.csv ?" })
  await expect(choix.getByRole("button", { name: "Importer en tableau" })).toBeFocused()
  await choix.getByRole("button", { name: "Joindre comme fichier" }).click()
  await expect(choix).toBeHidden()
  await expect.poll(() => page.evaluate(() => window.banc.blocs[1].type), POLL).toBe("file")
  // « Importer en tableau » ouvre l'import d'E10-S01, sous la page.
  await lacher(page, "equipe.csv", "Nom,Rôle\nAlice,RH\n", "text/csv")
  await page.getByRole("dialog", { name: "Que faire de equipe.csv ?" }).getByRole("button", { name: "Importer en tableau" }).click()
  await expect(page.getByRole("dialog", { name: "Importer un fichier" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("« Convertir en tableau » d'un CSV joint l'importe sous la page, puis pose sa référence après le fichier", async ({ page }) => {
  await lacher(page, "equipe.csv", "Nom,Rôle\nAlice,RH\nBruno,IT\n", "text/csv")
  await page.getByRole("dialog", { name: "Que faire de equipe.csv ?" }).getByRole("button", { name: "Joindre comme fichier" }).click()
  await expect.poll(() => page.evaluate(() => window.banc.blocs[1].type), POLL).toBe("file")
  await blocs(page).nth(1).hover()
  await page.getByRole("button", { name: /^Actions sur ce bloc/ }).click()
  await page.getByRole("menuitem", { name: "Convertir en tableau" }).click()
  const importer = page.getByRole("dialog", { name: "Importer un fichier" })
  await expect(importer).toBeVisible()
  await importer.getByRole("button", { name: "Importer", exact: true }).click()
  await expect(importer).toBeHidden()
  await expect.poll(() => page.evaluate(() => window.banc.blocs[2]?.type), POLL).toBe("reference")
  const lots = await page.evaluate(() => window.banc.tableaux)
  // Les colonnes nommées comme le fait l'import (`columnNames`).
  expect(lots[0].columns).toEqual(["nom", "role"])
  expect(lots.flatMap((lot) => lot.rows)).toEqual([["Alice", "RH"], ["Bruno", "IT"]])
})

test("une sélection de blocs copiée l'annonce, et porte ses blocs", async ({ page }) => {
  await finDuBloc(page, 1)
  await page.keyboard.press("Escape")
  await page.keyboard.press("Shift+ArrowDown")
  await expect(page.locator(".oto-editeur-bloc-selectionne")).toHaveCount(2)
  const blocsCopies = await page.evaluate(() => {
    const transfert = new DataTransfer()
    const evenement = new ClipboardEvent("copy", { clipboardData: transfert, bubbles: true, cancelable: true })
    Object.defineProperty(evenement, "clipboardData", { value: transfert })
    document.querySelector(".oto-editeur-riche-texte")?.dispatchEvent(evenement)
    return transfert.getData("application/x-oto-blocs+json")
  })
  await expect(page.getByText("2 blocs copiés en markdown.")).toBeVisible()
  expect((JSON.parse(blocsCopies) as { type: string }[]).map((bloc) => bloc.type)).toEqual(["callout", "heading"])
})

test("un appel coupé se dit, et se recolle entier dans la même page", async ({ page }) => {
  await page.addInitScript(() => {
    const bloc = (rang: number, type: string, text: string | null, data: Record<string, unknown>) => ({ id: `00000000-0000-4000-8000-00000000000${rang}`, ref: `b${rang}`, revision: 1, key: null, type, text, data })
    ;(window as unknown as { blocsDuBanc: unknown }).blocsDuBanc = [bloc(1, "paragraph", "Un", {}), bloc(2, "call", null, { function: "crm.lire", args: { x: 1 } }), bloc(3, "paragraph", "Deux", {})]
  })
  await page.reload()
  await expect(documentDe(page)).toBeVisible({ timeout: 30_000 })
  const appels = () => page.evaluate(() => window.banc.blocs.filter((bloc) => bloc.type === "call").map((bloc) => JSON.stringify(bloc.data)))
  const avant = await appels()
  expect(avant.length).toBeGreaterThan(0)
  const presse = await page.evaluate(() => {
    const editeur = (document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
    let place = -1
    editeur.state.doc.forEach((noeud, position) => {
      if (place < 0 && noeud.attrs.type === "call") place = position
    })
    editeur.view.focus()
    editeur.commands.setNodeSelection(place)
    const transfert = new DataTransfer()
    const evenement = new ClipboardEvent("cut", { clipboardData: transfert, bubbles: true, cancelable: true })
    Object.defineProperty(evenement, "clipboardData", { value: transfert })
    editeur.view.dom.dispatchEvent(evenement)
    return Object.fromEntries([...transfert.types].map((type) => [type, transfert.getData(type)]))
  })
  await expect(page.getByText(/Un appel d'outil a été coupé/).first()).toBeVisible()
  await expect.poll(async () => (await appels()).length, POLL).toBe(avant.length - 1)
  await coller(page, presse)
  await expect.poll(appels, POLL).toEqual(avant)
})
