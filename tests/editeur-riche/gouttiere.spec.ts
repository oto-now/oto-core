// Les gestes de l'étape 5 de l'éditeur riche, en navigateur réel, sur le banc : la gouttière (« + » et poignée) dans la
// marge gauche, le menu de la poignée, la sélection de blocs entiers et ses touches, le glisser-déposer, le rectangle.
import { expect, test, type Page } from "@playwright/test"
import type { Editor } from "@tiptap/core"
import type { ServiceSimule } from "./banc/service-simule"

declare global {
  interface Window {
    banc: ServiceSimule
    copie?: string | null
  }
}

const POLL = { timeout: 10_000 }
const documentDe = (page: Page) => page.locator(".oto-editeur-riche-texte")
const blocs = (page: Page) => documentDe(page).locator(":scope > *")

/** Les premiers mots des blocs stockés, de `de` à `a` (exclu). */
const stockes = (page: Page, de: number, a: number) => page.evaluate(([de, a]) => window.banc.blocs.slice(de, a).map((bloc) => (bloc.text ?? bloc.type).slice(0, 20)), [de, a] as const)

/** Les écritures de l'éditeur, chacune par ses opérations. */
const ecritures = (page: Page) => page.evaluate(() => window.banc.journal.filter((une) => une.par === "editeur" && !une.publier).map((une) => une.ops.map((op) => op.op)).reverse())

async function placer(page: Page, position: number) {
  await page.evaluate((position) => {
    const editeur = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
    editeur.commands.focus()
    editeur.commands.setTextSelection(position)
  }, position)
}

test.beforeEach(async ({ page }) => {
  await page.goto("/")
  await expect(documentDe(page)).toBeVisible({ timeout: 30_000 })
})

test("montre le « + » et la poignée dans la marge gauche du bloc survolé, alignés sur sa première ligne", async ({ page }) => {
  const bloc = blocs(page).nth(3)
  await bloc.hover()
  const poignee = page.getByRole("button", { name: /^Actions sur ce bloc — Dès la signature/ })
  const plus = page.getByRole("button", { name: /^Ajouter un bloc après — Dès la signature/ })
  await expect(poignee).toBeVisible()
  const [cadre, dePoignee, duPlus] = await Promise.all([bloc.boundingBox(), poignee.boundingBox(), plus.boundingBox()])
  if (!cadre || !dePoignee || !duPlus) throw new Error("gouttière introuvable")
  expect({ poigneeAGauche: dePoignee.x + dePoignee.width <= cadre.x + 1, plusAvant: duPlus.x < dePoignee.x, alignee: Math.abs(dePoignee.y - cadre.y) < 12 }).toEqual({ poigneeAGauche: true, plusAvant: true, alignee: true })
})

test("change le style, monte, duplique et supprime un bloc par le menu de la poignée", async ({ page }) => {
  await blocs(page).nth(3).hover()
  await page.getByRole("button", { name: /^Actions sur ce bloc — Dès la signature/ }).click()
  await page.getByRole("menuitemradio", { name: "Citation" }).click()
  await expect.poll(() => page.evaluate(() => window.banc.blocs[3].type), POLL).toBe("callout")
  await blocs(page).nth(3).hover()
  await page.getByRole("button", { name: /^Actions sur ce bloc — Dès la signature/ }).click()
  await page.getByRole("menuitem", { name: "Monter" }).click()
  await expect.poll(() => stockes(page, 2, 4), POLL).toEqual(["Dès la signature, le", "Avant l'arrivée"])
  await blocs(page).nth(2).hover()
  await page.getByRole("button", { name: /^Actions sur ce bloc — Dès la signature/ }).click()
  await page.getByRole("menuitem", { name: "Dupliquer" }).click()
  await expect.poll(() => stockes(page, 2, 4), POLL).toEqual(["Dès la signature, le", "Dès la signature, le"])
  await blocs(page).nth(3).hover()
  await page.getByRole("button", { name: /^Actions sur ce bloc — Dès la signature/ }).click()
  await page.getByRole("menuitem", { name: "Supprimer" }).click()
  await expect.poll(() => stockes(page, 2, 4), POLL).toEqual(["Dès la signature, le", "Avant l'arrivée"])
  await expect(page.getByText("Bloc supprimé.")).toBeVisible()
})

test("insère par le « + » le bloc choisi après le bloc, le curseur dedans", async ({ page }) => {
  await blocs(page).nth(1).hover()
  await page.getByRole("button", { name: /^Ajouter un bloc après — Toute question/ }).click()
  await page.getByRole("menuitem", { name: "Moyen titre" }).click()
  await page.keyboard.type("Titre par le plus")
  await expect.poll(() => page.evaluate(() => window.banc.blocs.slice(2, 3).map(({ type, text, data }) => ({ type, text, data }))), POLL).toEqual([{ type: "heading", text: "Titre par le plus", data: { level: 2 } }])
})

test("sélectionne des blocs entiers par Échap et Maj+↓, les copie en markdown et les retire en une écriture", async ({ page }) => {
  await placer(page, 3)
  await page.keyboard.press("Escape")
  await page.keyboard.press("Shift+ArrowDown")
  await expect(page.locator(".oto-editeur-bloc-selectionne")).toHaveCount(2)
  await page.evaluate(() => {
    window.copie = null
    window.addEventListener("copy", (evenement) => (window.copie = evenement.clipboardData?.getData("text/plain") ?? null))
  })
  await page.keyboard.press("ControlOrMeta+c")
  await expect.poll(() => page.evaluate(() => window.copie), POLL).toContain("> Toute question sur cette procédure")
  await page.keyboard.press("Delete")
  await expect.poll(() => stockes(page, 0, 1), POLL).toEqual(["Avant l'arrivée"])
  expect(await ecritures(page)).toEqual([["delete_block", "delete_block"]])
  await expect(page.getByText("2 blocs supprimés.")).toBeVisible()
  // « Annuler » les remet, en une écriture.
  await page.getByRole("button", { name: "Annuler" }).click()
  await expect.poll(() => stockes(page, 0, 2), POLL).toEqual(["Cette page décrit l'", "Toute question sur c"])
})

test("glisse un bloc par sa poignée, et un titre avec sa section", async ({ page }) => {
  // « Ce que prépare l'IT » (titre) et sa liste montent avant « Avant l'arrivée ».
  await blocs(page).nth(4).hover()
  const poignee = await page.getByRole("button", { name: /^Actions sur ce bloc — Ce que prépare l'IT/ }).boundingBox()
  const cible = await blocs(page).nth(2).boundingBox()
  if (!poignee || !cible) throw new Error("bloc introuvable")
  await page.mouse.move(poignee.x + poignee.width / 2, poignee.y + poignee.height / 2)
  await page.mouse.down()
  await page.mouse.move(poignee.x + 4, cible.y + 3, { steps: 12 })
  await page.mouse.up()
  await expect.poll(() => stockes(page, 2, 5), POLL).toEqual(["Ce que prépare l'IT", "list", "Avant l'arrivée"])
  expect((await ecritures(page)).flat().every((op) => op === "move_block")).toBe(true)
})

test("sélectionne les blocs couverts par un rectangle tiré depuis la marge", async ({ page }) => {
  const cadre = await documentDe(page).boundingBox()
  const troisieme = await blocs(page).nth(2).boundingBox()
  if (!cadre || !troisieme) throw new Error("document introuvable")
  await page.mouse.move(cadre.x - 60, cadre.y + 4)
  await page.mouse.down()
  await page.mouse.move(cadre.x - 50, troisieme.y + 4, { steps: 10 })
  await page.mouse.up()
  await expect(page.locator(".oto-editeur-bloc-selectionne")).toHaveCount(3)
})

test("centre la poignée sur la première ligne de chaque type de bloc, à 1 px près", async ({ page }) => {
  // Un bloc de chaque type de la page d'exemple : titres 1, 2 et 3, Texte, liste, case à cocher, citation, code.
  const types: [string, string][] = [
    ["titre 1", "h2.oto-reader-heading"],
    ["titre 2", "h3.oto-reader-heading"],
    ["titre 3", "h4.oto-reader-heading"],
    ["texte", ":scope > p.oto-reader-para"],
    ["liste", ":scope > ul.oto-reader-list"],
    ["case à cocher", ":scope > ul.oto-editeur-cases"],
    ["citation", ":scope > .oto-editeur-citation"],
    ["code", ":scope > pre.oto-editeur-code"],
  ]
  const ecarts: Record<string, number> = {}
  for (const [nom, selecteur] of types) {
    const bloc = documentDe(page).locator(selecteur).first()
    await bloc.scrollIntoViewIfNeeded()
    // Dans le rembourrage, loin des coins arrondis (Firefox ne touche pas un bloc de code hors de son arrondi).
    await bloc.hover({ position: { x: 8, y: 8 } })
    const poignee = page.getByRole("button", { name: /^Actions sur ce bloc/ })
    await expect(poignee).toBeVisible()
    // Le centre de la première ligne, lu sur le premier caractère du bloc, sans passer par l'éditeur.
    const ligne = await bloc.evaluate((element) => {
      const marcheur = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, { acceptNode: (texte) => (texte.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) })
      const texte = marcheur.nextNode()
      if (!texte) return null
      const plage = document.createRange()
      plage.setStart(texte, 0)
      plage.setEnd(texte, 1)
      const cadre = plage.getBoundingClientRect()
      return cadre.top + cadre.height / 2
    })
    const cadre = await poignee.boundingBox()
    if (ligne === null || !cadre) throw new Error(`${nom} : première ligne introuvable`)
    ecarts[nom] = Math.round(Math.abs(cadre.y + cadre.height / 2 - ligne) * 10) / 10
  }
  expect(Object.entries(ecarts).filter(([, ecart]) => ecart > 1)).toEqual([])
})

test("montre à droite du bloc survolé « Commenter ce bloc » et « Historique du bloc »", async ({ page }) => {
  await blocs(page).nth(3).hover()
  await expect(page.getByRole("button", { name: /^Commenter ce bloc/ })).toBeVisible()
  await expect(page.getByRole("button", { name: /^Historique du bloc/ })).toBeVisible()
  const [bloc, commenter] = await Promise.all([blocs(page).nth(3).boundingBox(), page.getByRole("button", { name: /^Commenter ce bloc/ }).boundingBox()])
  if (!bloc || !commenter) throw new Error("bloc introuvable")
  expect(commenter.x).toBeGreaterThan(bloc.x + bloc.width / 2)
  await page.getByRole("button", { name: /^Commenter ce bloc/ }).click()
  // Le panneau des commentaires s'ouvre, comme depuis l'éditeur actuel.
  await expect(page.locator(".oto-two-columns-aside")).toBeVisible()
})

test("« Voir le code » d'un diagramme déplie son code sous le dessin, sans cacher le dessin ni ouvrir la source", async ({ page }) => {
  const diagramme = documentDe(page).locator(".oto-editeur-diagramme").first()
  await diagramme.scrollIntoViewIfNeeded()
  const voir = diagramme.getByText("Voir le code")
  await expect(voir).toBeVisible({ timeout: 15_000 })
  await voir.click()
  const code = diagramme.locator("details.oto-diagramme-code")
  await expect(code).toHaveAttribute("open", "")
  const dessin = diagramme.locator(".oto-editeur-diagramme-lu svg").first()
  await expect(dessin).toBeVisible()
  await expect(diagramme.locator(".oto-editeur-source")).toBeHidden()
  // Le code se lit sous le dessin, jamais par-dessus.
  const [cadreDuDessin, cadreDuCode] = await Promise.all([dessin.boundingBox(), code.boundingBox()])
  expect(cadreDuCode!.y).toBeGreaterThanOrEqual(cadreDuDessin!.y + cadreDuDessin!.height - 1)
  await voir.click()
  await expect(code).not.toHaveAttribute("open", "")
  await expect(dessin).toBeVisible()
})

test("montre un diagramme dessiné, son code replié ; un clic montre sa source, qu'on écrit", async ({ page }) => {
  const diagramme = documentDe(page).locator(".oto-editeur-diagramme").first()
  await diagramme.scrollIntoViewIfNeeded()
  await expect(diagramme.locator(".oto-editeur-source")).toBeHidden()
  await expect(diagramme.getByText("Voir le code")).toBeVisible({ timeout: 15_000 })
  await diagramme.locator(".oto-editeur-diagramme-lu").click({ position: { x: 20, y: 20 } })
  await expect(diagramme.locator(".oto-editeur-source")).toBeVisible()
  await page.keyboard.type("\n  F --> G[Fin]")
  await expect.poll(() => page.evaluate(() => window.banc.blocs.find((bloc) => bloc.type === "mermaid")?.text), POLL).toContain("F --> G[Fin]")
  await placer(page, 0)
  await expect(diagramme.locator(".oto-editeur-source")).toBeHidden()
})
