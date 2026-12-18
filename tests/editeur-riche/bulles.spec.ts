// Chaque bulle et chaque menu de l'éditeur riche se ferme sur un appui hors de lui, et sur Échap (décision de JB du
// 18/12/2026) : la bulle d'édition d'un lien enregistre alors ce qui est valide, comme Entrée, et Échap n'enregistre rien
// et rend le curseur au lien ; la barre d'un lien, les listes « / » et « @ », le menu de mise en forme se ferment.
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
const ligne = (page: Page) => page.evaluate(() => window.banc.blocs.find((bloc) => bloc.text?.startsWith("Dès la signature"))?.text)

async function finDuBloc(page: Page, rang: number) {
  await page.evaluate((rang) => {
    const editeur = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
    let position = 0
    for (let un = 0; un <= rang; un++) position += editeur.state.doc.child(un).nodeSize
    editeur.commands.focus()
    editeur.commands.setTextSelection(position - 1)
  }, rang)
}

/**
 * Un point sur le début de la dernière ligne d'un lien : le centre de son cadre tombe hors de lui quand il est coupé sur
 * deux lignes, et la fin de la première ligne d'un bloc survolé porte ses gestes (« Commenter ce bloc », « Historique »).
 */
async function pointDuLien(page: Page, nom: string) {
  const lien = page.locator(".oto-editeur-riche-texte").getByRole("link", { name: nom })
  await lien.scrollIntoViewIfNeeded()
  const lignes = await lien.evaluate((lien) => [...lien.getClientRects()].map(({ x, y, height }) => ({ x, y, height })))
  const derniere = lignes[lignes.length - 1]
  return { x: derniere.x + 4, y: derniere.y + derniere.height / 2 }
}

/** Un appui hors de toute bulle : sur le titre de la page. */
const appuiDehors = (page: Page) => page.getByRole("heading", { level: 1 }).click()

async function ouvrirLaBulle(page: Page) {
  const point = await pointDuLien(page, "Matériel du poste")
  await page.mouse.move(point.x, point.y)
  await page.getByRole("toolbar", { name: "Lien" }).getByRole("button", { name: "Modifier" }).click()
  return page.getByRole("dialog", { name: "Lien" })
}

test.beforeEach(async ({ page }) => {
  await page.goto("/")
  await expect(documentDe(page)).toBeVisible({ timeout: 30_000 })
})

test("la bulle d'édition d'un lien enregistre au clic dehors ce qui est valide", async ({ page }) => {
  const bulle = await ouvrirLaBulle(page)
  await bulle.getByLabel("Texte", { exact: true }).fill("Le poste")
  await appuiDehors(page)
  await expect(bulle).toBeHidden()
  await expect.poll(() => ligne(page), POLL).toContain("[[rh/accueil/materiel|Le poste]]")
})

test("la bulle d'édition d'un lien abandonne au clic dehors une adresse vide", async ({ page }) => {
  await finDuBloc(page, 0)
  await page.keyboard.press("ControlOrMeta+k")
  const bulle = page.getByRole("dialog", { name: "Lien" })
  await bulle.getByLabel("Texte", { exact: true }).fill("rien")
  await appuiDehors(page)
  await expect(bulle).toBeHidden()
  await page.waitForTimeout(1_500)
  expect(await page.evaluate(() => window.banc.journal.filter((une) => une.par === "editeur").length)).toBe(0)
})

test("la bulle d'édition d'un lien se ferme sur Échap sans rien enregistrer, le curseur dans le lien", async ({ page }) => {
  const bulle = await ouvrirLaBulle(page)
  await bulle.getByLabel("Texte", { exact: true }).fill("Autre texte")
  await page.keyboard.press("Escape")
  await expect(bulle).toBeHidden()
  await expect(page.getByRole("toolbar", { name: "Lien" })).toBeVisible()
  await page.waitForTimeout(1_500)
  expect(await ligne(page)).toContain("[[rh/accueil/materiel|Matériel du poste]]")
})

test("la barre d'un lien se ferme au clic dehors et sur Échap", async ({ page }) => {
  const point = await pointDuLien(page, "Matériel du poste")
  await page.mouse.move(point.x, point.y)
  const barre = page.getByRole("toolbar", { name: "Lien" })
  await expect(barre).toBeVisible()
  await appuiDehors(page)
  await expect(barre).toBeHidden()
  await finDuBloc(page, 3)
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.press("ArrowLeft")
  await expect(barre).toBeVisible()
  await barre.getByRole("button", { name: "Copier" }).focus()
  await page.keyboard.press("Escape")
  await expect(barre).toBeHidden()
})

test("la liste « / » se ferme au clic dehors et sur Échap", async ({ page }) => {
  await finDuBloc(page, 0)
  await page.keyboard.press("Enter")
  await page.keyboard.type("/ti")
  const liste = page.getByRole("listbox", { name: "Blocs à insérer" })
  await expect(liste).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(liste).toBeHidden()
  // Fermée, elle le reste pour cette saisie ; une nouvelle saisie la rouvre.
  for (let un = 0; un < 3; un++) await page.keyboard.press("Backspace")
  await page.keyboard.type("/ti")
  await expect(liste).toBeVisible()
  await appuiDehors(page)
  await expect(liste).toBeHidden()
})

test("la liste « @ » se ferme au clic dehors et sur Échap", async ({ page }) => {
  await finDuBloc(page, 0)
  await page.keyboard.type(" @co")
  const liste = page.getByRole("listbox", { name: "Contenus à citer" })
  await expect(liste).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(liste).toBeHidden()
  await page.keyboard.type(" @co")
  await expect(liste).toBeVisible()
  await appuiDehors(page)
  await expect(liste).toBeHidden()
})

test("le menu de mise en forme se ferme au clic dehors et sur Échap", async ({ page }) => {
  await finDuBloc(page, 0)
  await page.keyboard.press("Shift+Home")
  const menu = page.getByRole("toolbar", { name: "Mise en forme" })
  await expect(menu).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(menu).toBeHidden()
  await page.keyboard.press("End")
  await page.keyboard.press("Shift+Home")
  await expect(menu).toBeVisible()
  await appuiDehors(page)
  await expect(menu).toBeHidden()
})

test.describe("au doigt", () => {
  // Firefox n'émule pas un appareil sans survol (`isMobile`) : la condition se lit avant la création du contexte.
  test.skip(({ browserName }) => browserName === "firefox", "Firefox n'émule pas un appareil sans survol.")
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 412, height: 860 } })

  test("un toucher sur un lien montre la barre Ouvrir, Copier, Modifier, sans ouvrir le lien", async ({ page }) => {
    const avant = page.url()
    const point = await pointDuLien(page, "Matériel du poste")
    await page.touchscreen.tap(point.x, point.y)
    const barre = page.getByRole("toolbar", { name: "Lien" })
    await expect(barre).toBeVisible()
    await expect(barre.getByRole("button")).toHaveText(["Ouvrir", "Copier", "Modifier"])
    expect(page.url()).toBe(avant)
  })
})
