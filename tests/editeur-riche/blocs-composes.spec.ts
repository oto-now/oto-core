// Les blocs composés de l'éditeur riche (étape 6), en navigateur réel, sur le banc : tableau simple, menu dépliant,
// image jointe, cadre intégré, leurs entrées au « + » et à « / », leurs menus ; le panneau de conflit ; les plis des
// titres ; « Copier mon texte » d'un refus.
import { expect, test, type Page } from "@playwright/test"
import type { Editor } from "@tiptap/core"
import type { ServiceSimule } from "./banc/service-simule"

declare global {
  interface Window {
    banc: ServiceSimule
  }
}

const POLL = { timeout: 10_000 }
const IMAGE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")
const documentDe = (page: Page) => page.locator(".oto-editeur-riche-texte")
const blocs = (page: Page) => documentDe(page).locator(":scope > *")

async function finDuBloc(page: Page, rang: number) {
  await page.evaluate((rang) => {
    const editeur = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
    let position = 0
    for (let un = 0; un <= rang; un++) position += editeur.state.doc.child(un).nodeSize
    // Tout de suite : `commands.focus()` attend l'image suivante, et la touche qui suit partait encore dans une cellule.
    editeur.view.focus()
    editeur.commands.setTextSelection(position - 1)
  }, rang)
}

test.beforeEach(async ({ page }) => {
  await page.goto("/")
  await expect(documentDe(page)).toBeVisible({ timeout: 30_000 })
})

test("écrit un tableau simple cellule par cellule, et ajoute une rangée par le menu de la poignée", async ({ page }) => {
  const tableau = documentDe(page).locator("[data-bloc=simple_table]").first()
  await tableau.getByRole("textbox", { name: "En-tête de la colonne 1" }).click()
  await page.keyboard.press("End")
  await page.keyboard.type(" prévue")
  await expect.poll(() => page.evaluate(() => (window.banc.blocs.find((bloc) => bloc.type === "simple_table")?.data.columns as string[])[0]), POLL).toBe("Heure prévue")
  await tableau.hover()
  await page.getByRole("button", { name: /^Actions sur ce bloc — Heure/ }).click()
  await page.getByRole("menuitem", { name: "Ajouter une rangée après" }).click()
  await expect.poll(() => page.evaluate(() => (window.banc.blocs.find((bloc) => bloc.type === "simple_table")?.data.rows as unknown[]).length), POLL).toBe(6)
})

test("écrit le résumé d'un menu dépliant", async ({ page }) => {
  const repli = documentDe(page).locator("[data-bloc=toggle]").first()
  const resume = repli.getByRole("textbox").first()
  await resume.click()
  await page.keyboard.press("End")
  await page.keyboard.type(" utiles")
  await expect.poll(() => page.evaluate(() => window.banc.blocs.find((bloc) => bloc.type === "toggle")?.data.summary), POLL).toBe("Conseils pour la présentation utiles")
})

test("insère un tableau et un menu dépliant par « / »", async ({ page }) => {
  await finDuBloc(page, 0)
  await page.keyboard.press("Enter")
  await page.keyboard.type("/tableau")
  await page.getByRole("option", { name: "Tableau simple" }).click()
  await blocs(page).nth(1).getByRole("textbox", { name: "En-tête de la colonne 1" }).fill("Nom")
  await expect.poll(() => page.evaluate(() => window.banc.blocs[1].type), POLL).toBe("simple_table")
  await finDuBloc(page, 0)
  await page.keyboard.press("Enter")
  await page.keyboard.type("/dépliant")
  await page.keyboard.press("Enter")
  await expect(blocs(page).nth(1).locator("[data-bloc]")).toHaveAttribute("data-bloc", "toggle")
})

test("joint une image par le « + », envoyée au stockage puis posée dans la page", async ({ page }) => {
  await blocs(page).nth(1).hover()
  const plus = page.getByRole("button", { name: /^Ajouter un bloc après — Toute question/ })
  await plus.hover()
  await plus.click()
  const [choix] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("menuitem", { name: "Image" }).click()])
  await choix.setFiles({ name: "plan.png", mimeType: "image/png", buffer: IMAGE })
  await expect(documentDe(page).locator("[data-bloc=image] img")).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => window.banc.blocs[2].type), POLL).toBe("image")
})

test("intègre un cadre par « / » depuis le code d'un iframe, et change sa hauteur", async ({ page }) => {
  await finDuBloc(page, 0)
  await page.keyboard.press("Enter")
  await page.keyboard.type("/iframe")
  await page.keyboard.press("Enter")
  await page.getByLabel("Adresse de la page").fill('<iframe src="https://www.exemple.test/embed/x?a=1&amp;b=2"></iframe>')
  await page.getByRole("button", { name: "Intégrer" }).click()
  await expect.poll(() => page.evaluate(() => window.banc.blocs.find((bloc) => bloc.data.url === "https://www.exemple.test/embed/x?a=1&b=2")?.type), POLL).toBe("embed")
  // Un cadre garde les mouvements du pointeur : on l'approche par la marge gauche, à sa hauteur.
  const cadre = await documentDe(page).locator("[data-bloc=embed]").first().boundingBox()
  if (!cadre) throw new Error("cadre introuvable")
  await page.mouse.move(cadre.x - 20, cadre.y + 10)
  await page.getByRole("button", { name: /^Actions sur ce bloc/ }).click()
  await page.getByRole("menuitemradio", { name: "Grande" }).click()
  await expect.poll(() => page.evaluate(() => window.banc.blocs.find((bloc) => bloc.data.url === "https://www.exemple.test/embed/x?a=1&b=2")?.data.height), POLL).toBe("large")
})

test("replie et déplie la section d'un titre, gardée au rechargement", async ({ page }) => {
  const chevron = page.getByRole("button", { name: "Replier la section — Avant l'arrivée" })
  await chevron.click()
  await expect(documentDe(page).locator(".oto-editeur-replie").first()).toBeHidden()
  const caches = await documentDe(page).locator(".oto-editeur-replie").count()
  expect(caches).toBeGreaterThan(3)
  await page.reload()
  await expect(page.getByRole("button", { name: "Déplier la section — Avant l'arrivée" })).toBeVisible({ timeout: 30_000 })
  await page.getByRole("button", { name: "Déplier la section — Avant l'arrivée" }).click()
  await expect(documentDe(page).locator(".oto-editeur-replie")).toHaveCount(0)
})

test("règle un conflit dans son panneau : les deux versions, puis le texte final enregistré", async ({ page }) => {
  await finDuBloc(page, 3)
  // D'une seule tâche : sur une machine lente, le texte partait (1 200 ms) avant l'écriture venue d'ailleurs, et rien n'était en conflit.
  await page.evaluate(() => {
    const { view } = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
    view.dispatch(view.state.tr.insertText(" Ma version."))
    const geste = [...globalThis.document.querySelectorAll("button")].find((bouton) => bouton.textContent === "… sur le bloc du curseur")
    if (!geste) throw new Error("geste du banc introuvable")
    geste.click()
  })
  await expect(page.getByText("Ce bloc a changé pendant que vous écriviez.", { exact: false })).toBeVisible(POLL)
  await expect(page.getByLabel("Votre texte, non enregistré")).toHaveValue(/Ma version\.$/)
  await expect(page.getByLabel("Version enregistrée")).toHaveValue(/relu par l'assistant/)
  await page.getByLabel("Texte final").fill("Le texte final, des deux côtés.")
  await page.getByRole("button", { name: "Enregistrer le texte final" }).click()
  await expect.poll(() => page.evaluate(() => window.banc.blocs[3].text), POLL).toBe("Le texte final, des deux côtés.")
})

test("dit un refus avec « Copier mon texte »", async ({ page }) => {
  await page.evaluate(() => (window.banc.prochainRefus = { code: "forbidden", statut: 403 }))
  await finDuBloc(page, 0)
  await page.keyboard.type(" refusé")
  await expect(page.getByRole("alert").filter({ hasText: "Vous n'avez pas le droit de modifier cette page" })).toBeVisible(POLL)
  await expect(page.getByRole("button", { name: "Copier mon texte" })).toBeVisible()
})
