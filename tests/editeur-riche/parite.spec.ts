// Les retours de JB sur la démo de l'étape 5 (18/12/2026), en navigateur réel, sur le banc : l'encart des commentaires à
// droite sans toucher au texte, les chevrons des titres, les barres flottantes en pilule, l'ordre et les glyphes de « / »,
// le clic sous le dernier bloc. Chaque fois, ce que fait l'éditeur actuel.
import { expect, test, type Page } from "@playwright/test"
import type { Editor } from "@tiptap/core"
import type { ServiceSimule } from "./banc/service-simule"

declare global {
  interface Window {
    banc: ServiceSimule
  }
}

const POLL = { timeout: 10_000 }
const documentDe = (page: Page) => page.locator(".oto-editeur-riche-texte")
const blocs = (page: Page) => documentDe(page).locator(":scope > *")

/** Le curseur à la fin du bloc de rang `rang`. */
async function finDuBloc(page: Page, rang: number) {
  await page.evaluate((rang) => {
    const editeur = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
    let position = 0
    for (let un = 0; un <= rang; un++) position += editeur.state.doc.child(un).nodeSize
    editeur.view.focus()
    editeur.commands.setTextSelection(position - 1)
  }, rang)
}

test.beforeEach(async ({ page }) => {
  await page.goto("/")
  await expect(documentDe(page)).toBeVisible({ timeout: 30_000 })
})

test.describe("l'encart des commentaires", () => {
  // Une fenêtre où la colonne de lecture et la piste de l'encart tiennent côte à côte, comme dans l'application.
  test.use({ viewport: { width: 1600, height: 900 } })

  test("« Commenter ce bloc » ouvre l'encart à droite, sans décaler ni resserrer le texte", async ({ page }) => {
    const avant = await documentDe(page).boundingBox()
    await blocs(page).nth(3).hover()
    await page.getByRole("button", { name: /^Commenter ce bloc/ }).click()
    const encart = page.locator(".oto-two-columns-aside")
    await expect(encart.getByRole("textbox")).toBeVisible()
    const [apres, cadre] = await Promise.all([documentDe(page).boundingBox(), encart.boundingBox()])
    if (!avant || !apres || !cadre) throw new Error("cadre introuvable")
    expect(Math.abs(apres.x - avant.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(apres.width - avant.width)).toBeLessThanOrEqual(1)
    expect(cadre.x).toBeGreaterThanOrEqual(apres.x + apres.width)
  })
})

test("chaque titre porte à gauche de son texte le chevron de l'éditeur actuel, qui replie sa section", async ({ page }) => {
  const titre = documentDe(page).locator("h2", { hasText: "Avant l'arrivée" })
  const chevron = titre.getByRole("button", { name: "Replier la section — Avant l'arrivée" })
  await expect(chevron).toBeVisible()
  await expect(chevron).toHaveAttribute("aria-expanded", "true")
  // À gauche du texte, au même dessin que l'éditeur actuel (`.oto-pli-bouton`, `.oto-pli-chevron`).
  const [cadreDuChevron, debutDuTexte] = await Promise.all([
    chevron.boundingBox(),
    titre.evaluate((element) => {
      const marcheur = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, { acceptNode: (texte) => (texte.parentElement?.closest("button") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) })
      const texte = marcheur.nextNode()
      const plage = document.createRange()
      plage.setStart(texte!, 0)
      plage.setEnd(texte!, 1)
      return plage.getBoundingClientRect().left
    }),
  ])
  expect(cadreDuChevron!.x + cadreDuChevron!.width).toBeLessThanOrEqual(debutDuTexte)
  await expect(chevron.locator(".oto-pli-chevron svg")).toBeVisible()
  const suite = documentDe(page).locator("p", { hasText: "Dès la signature" })
  await chevron.click()
  await expect(suite).toBeHidden()
  await expect(titre.getByRole("button", { name: "Déplier la section — Avant l'arrivée" })).toHaveAttribute("aria-expanded", "false")
  await titre.getByRole("button", { name: "Déplier la section — Avant l'arrivée" }).click()
  await expect(suite).toBeVisible()
  // Le pli ne s'écrit pas.
  await page.waitForTimeout(1_500)
  expect(await page.evaluate(() => window.banc.journal.filter((une) => une.par === "editeur").length)).toBe(0)
})

/** L'air d'une barre de chaque côté : du bord gauche de la barre à son premier élément, de son dernier élément au bord droit. */
const airDeLaBarre = (barre: Element) => {
  const cadre = barre.getBoundingClientRect()
  const elements = [...barre.children].filter((element) => element.getBoundingClientRect().width > 0)
  return { gauche: elements[0].getBoundingClientRect().left - cadre.left, droite: cadre.right - elements[elements.length - 1].getBoundingClientRect().right }
}

test("la barre d'un lien, le menu de mise en forme et les gestes d'un bloc sont des pilules compactes, au même air à gauche et à droite", async ({ page }) => {
  await blocs(page).nth(3).hover()
  const gestes = page.locator(".oto-editeur-rangee .oto-block-tools")
  await expect(gestes).toBeVisible()
  const rayon = (element: Element) => parseFloat(getComputedStyle(element).borderTopLeftRadius)
  expect(await gestes.evaluate(rayon)).toBeGreaterThanOrEqual(999)
  expect(await gestes.evaluate((element) => getComputedStyle(element).paddingTop)).toBe("2px")
  // Le pointeur loin du document : la barre du lien vient du curseur seul.
  await page.mouse.move(0, 0)
  await finDuBloc(page, 3)
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.press("ArrowLeft")
  const barre = page.getByRole("toolbar", { name: "Lien" })
  await expect(barre).toBeVisible({ timeout: 10_000 })
  expect(await barre.evaluate(rayon)).toBeGreaterThanOrEqual(999)
  expect(await barre.evaluate((element) => getComputedStyle(element).paddingTop)).toBe("2px")
  const airs = [await barre.evaluate(airDeLaBarre)]
  // Le menu de mise en forme, sur une sélection.
  await page.evaluate(() => {
    const editeur = (document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
    editeur.commands.setTextSelection({ from: 3, to: 15 })
  })
  const menu = page.locator(".oto-editeur-menu")
  await expect(menu).toBeVisible()
  expect(await menu.evaluate(rayon)).toBeGreaterThanOrEqual(999)
  airs.push(await menu.evaluate(airDeLaBarre))
  await blocs(page).nth(3).hover()
  await expect(gestes).toBeVisible()
  airs.push(await gestes.evaluate(airDeLaBarre))
  for (const { gauche, droite } of airs) expect(Math.abs(gauche - droite)).toBeLessThanOrEqual(1)
})

test("« / » propose, dans l'ordre de l'éditeur actuel, un glyphe et un libellé par ligne", async ({ page }) => {
  await finDuBloc(page, 0)
  await page.keyboard.press("Enter")
  await page.keyboard.type("/")
  const liste = page.getByRole("listbox", { name: "Blocs à insérer" })
  await expect(liste).toBeVisible()
  // Menu dépliant, Tableau simple (avant Séparateur), Image, Fichier et Iframe (après lui) viennent avec l'étape 6, à leur place.
  await expect(liste.getByRole("option")).toHaveText(["Texte", "Grand titre", "Moyen titre", "Petit titre", "Liste à puces", "Liste numérotée", "Liste à cocher", "Citation", "Code", "Diagramme", "Séparateur"])
  const glyphes = await liste.getByRole("option").evaluateAll((options) => options.map((option) => option.querySelector(".oto-icon svg") !== null))
  expect(glyphes.every(Boolean)).toBe(true)
})

test("un clic sous le dernier bloc écrit à la suite dans un Texte vide, sans en ajouter un second", async ({ page }) => {
  const avant = await blocs(page).count()
  const pied = page.locator(".oto-editeur-fin")
  await pied.scrollIntoViewIfNeeded()
  await pied.click()
  await expect(blocs(page)).toHaveCount(avant + 1)
  await expect(blocs(page).last()).toHaveText("")
  await pied.click()
  await expect(blocs(page)).toHaveCount(avant + 1)
  await page.keyboard.type("La suite")
  await expect(blocs(page).last()).toHaveText("La suite")
  await expect.poll(() => page.evaluate(() => window.banc.blocs.at(-1)?.text), POLL).toBe("La suite")
})
