// La recette navigateur de JB sur #434 (19/12/2026), en navigateur réel, sur le banc : Entrée dans le code d'un
// diagramme, la bulle des gestes d'un bloc qui ne recouvre jamais le texte ni ne sort de l'écran (1 440 px panneau
// ouvert, 800 px, 390 px au doigt), les glyphes et les raccourcis du menu de la poignée, le bloc commenté mis en
// évidence, le schéma d'un diagramme au-dessus de son code pendant l'écriture.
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
const diagramme = (page: Page) => documentDe(page).locator(".oto-editeur-diagramme").first()

/** Le texte du premier diagramme, et le bloc qui le suit. */
const autourDuDiagramme = (page: Page) =>
  page.evaluate(() => {
    const editeur = (document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
    let rang = -1
    editeur.state.doc.forEach((noeud, _position, un) => {
      if (rang < 0 && noeud.type.name === "mermaid") rang = un
    })
    return { code: editeur.state.doc.child(rang).textContent, suivant: editeur.state.doc.child(rang + 1).textContent }
  })

/** Le diagramme en écriture : « Voir le code », puis un clic dans le code déplié, comme le geste de JB. */
async function ecrireLeDiagramme(page: Page) {
  await diagramme(page).scrollIntoViewIfNeeded()
  await diagramme(page).getByText("Voir le code").click()
  await diagramme(page).locator("details.oto-diagramme-code pre").click()
  await expect(diagramme(page).locator(".oto-editeur-source")).toBeVisible()
}

/**
 * Ce que recouvrent les gestes des blocs montrés : le texte du document, ses liens et ses boutons, et le bord de
 * l'écran. Vide quand rien n'est recouvert.
 */
const recouvrements = (page: Page) =>
  page.evaluate(() => {
    const trouves: string[] = []
    const coupe = (a: DOMRect, b: DOMRect) => a.right > b.left + 1 && a.left < b.right - 1 && a.bottom > b.top + 1 && a.top < b.bottom - 1
    const gestes = [...document.querySelectorAll(".oto-editeur-rangee .oto-block-menu button")].filter((bouton) => {
      const cadre = bouton.getBoundingClientRect()
      return cadre.width > 0 && getComputedStyle(bouton).visibility !== "hidden" && Number(getComputedStyle(bouton.closest(".oto-block-tools") ?? bouton).opacity) > 0
    })
    const texte = document.querySelector(".oto-editeur-riche-texte") as HTMLElement
    // Ce qui se voit d'un cadre : coupé par les ancêtres qui rognent leur contenu (un tableau qui défile), et, pour un
    // champ, sa boîte de contenu (son texte ne va pas dans son rembourrage).
    const visible = (element: Element, cadre: DOMRect): DOMRect | null => {
      let { left, right, top, bottom } = cadre
      if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
        const style = getComputedStyle(element)
        left += parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth)
        right -= parseFloat(style.paddingRight) + parseFloat(style.borderRightWidth)
      }
      for (let ancetre = element.parentElement; ancetre && ancetre !== texte.parentElement; ancetre = ancetre.parentElement) {
        if (getComputedStyle(ancetre).overflowX === "visible") continue
        const borne = ancetre.getBoundingClientRect()
        left = Math.max(left, borne.left)
        right = Math.min(right, borne.right)
        top = Math.max(top, borne.top)
        bottom = Math.min(bottom, borne.bottom)
      }
      return right > left && bottom > top ? new DOMRect(left, top, right - left, bottom - top) : null
    }
    const rectsDuTexte: { quoi: string; cadre: DOMRect }[] = []
    const marcheur = document.createTreeWalker(texte, NodeFilter.SHOW_TEXT)
    for (let noeud = marcheur.nextNode(); noeud; noeud = marcheur.nextNode()) {
      if (!noeud.textContent?.trim()) continue
      const plage = document.createRange()
      plage.selectNodeContents(noeud)
      for (const cadre of plage.getClientRects()) {
        const vu = noeud.parentElement ? visible(noeud.parentElement, cadre) : cadre
        if (vu) rectsDuTexte.push({ quoi: noeud.textContent.slice(0, 24), cadre: vu })
      }
    }
    for (const element of texte.querySelectorAll("a, button, textarea")) {
      const vu = visible(element, element.getBoundingClientRect())
      if (vu) rectsDuTexte.push({ quoi: element.textContent?.slice(0, 24) || element.getAttribute("aria-label") || element.tagName, cadre: vu })
    }
    for (const bouton of gestes) {
      const cadre = bouton.getBoundingClientRect()
      if (cadre.right > window.innerWidth + 0.5 || cadre.left < -0.5) trouves.push(`hors de l'écran : ${bouton.getAttribute("aria-label")}`)
      for (const { quoi, cadre: autre } of rectsDuTexte) if (coupe(cadre, autre)) trouves.push(`${bouton.getAttribute("aria-label")} sur « ${quoi} »`)
    }
    return [...new Set(trouves)]
  })

test.beforeEach(async ({ page }) => {
  await page.goto("/")
  await expect(documentDe(page)).toBeVisible({ timeout: 30_000 })
})

test("Entrée dans le code d'un diagramme ouvre une ligne dans le code, la dernière comprise", async ({ page }) => {
  const avant = await autourDuDiagramme(page)
  await ecrireLeDiagramme(page)
  await page.keyboard.press("End")
  await page.keyboard.press("Enter")
  await page.keyboard.type("F --> G[Bilan]")
  await expect.poll(async () => (await autourDuDiagramme(page)).code, POLL).toBe(`${avant.code}\nF --> G[Bilan]`)
  expect((await autourDuDiagramme(page)).suivant).toBe(avant.suivant)
  // Au milieu du code aussi.
  await page.keyboard.press("ArrowUp")
  await page.keyboard.press("End")
  await page.keyboard.press("Enter")
  await page.keyboard.type("Z --> Y")
  await expect.poll(async () => (await autourDuDiagramme(page)).code, POLL).toContain("\nZ --> Y\nF --> G[Bilan]")
  expect((await autourDuDiagramme(page)).suivant).toBe(avant.suivant)
})

test("pendant l'écriture d'un diagramme, son schéma reste au-dessus du code, redessiné après la frappe ; un code invalide garde le dernier", async ({ page }) => {
  await ecrireLeDiagramme(page)
  const dessin = diagramme(page).locator(".oto-editeur-dessin-en-direct svg")
  await expect(dessin).toBeVisible()
  const [cadreDuDessin, cadreDuCode] = await Promise.all([dessin.boundingBox(), diagramme(page).locator(".oto-editeur-source").boundingBox()])
  expect(cadreDuDessin!.y + cadreDuDessin!.height).toBeLessThanOrEqual(cadreDuCode!.y)
  await page.keyboard.press("End")
  await page.keyboard.press("Enter")
  await page.keyboard.type("F --> G[Bilan]")
  await expect(dessin).toContainText("Bilan", { timeout: 15_000 })
  await page.keyboard.type(" -->> (((")
  await expect(diagramme(page).getByRole("status")).toHaveText("Code invalide : le dernier schéma valide reste affiché.", { timeout: 15_000 })
  await expect(dessin).toContainText("Bilan")
})

test.describe("la bulle des gestes d'un bloc ne recouvre jamais le texte", () => {
  test("à 1 440 px, l'encart des commentaires ouvert ; le bloc commenté mis en évidence", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await blocs(page).nth(3).hover()
    await page.getByRole("button", { name: /^Commenter ce bloc/ }).click()
    await expect(page.locator(".oto-two-columns-aside").getByRole("textbox")).toBeVisible()
    await expect(blocs(page).nth(3)).toHaveClass(/oto-editeur-bloc-commente/)
    await blocs(page).nth(3).hover()
    await expect(page.getByRole("button", { name: /^Commenter ce bloc/ })).toBeVisible()
    expect(await recouvrements(page)).toEqual([])
  })

  test("à 800 px", async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 900 })
    for (const rang of [3, 6, 9]) {
      await blocs(page).nth(rang).scrollIntoViewIfNeeded()
      await blocs(page).nth(rang).hover()
      await expect(page.getByRole("button", { name: /^Commenter ce bloc/ })).toBeVisible()
      expect(await recouvrements(page)).toEqual([])
    }
  })
})

test.describe("au doigt, à 390 px", () => {
  // Firefox n'émule pas un appareil sans survol (`isMobile`).
  test.skip(({ browserName }) => browserName === "firefox", "Firefox n'émule pas un appareil sans survol.")
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test("chaque bloc garde un bouton de gestes, qui ne recouvre rien et ouvre Commenter et Historique", async ({ page }) => {
    const gestes = page.locator(".oto-editeur-gestes-au-doigt")
    await expect(gestes.first()).toBeVisible()
    expect(await gestes.count()).toBeGreaterThan(10)
    for (const rang of [0, 3, 8, 14]) {
      await blocs(page).nth(rang).scrollIntoViewIfNeeded()
      expect(await recouvrements(page)).toEqual([])
    }
    await blocs(page).nth(3).scrollIntoViewIfNeeded()
    await page.getByRole("button", { name: /^Actions du bloc — Dès la signature/ }).tap()
    await expect(page.getByRole("menuitem", { name: /^Commenter ce bloc/ })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: /^Historique du bloc/ })).toBeVisible()
  })
})

test("le menu de la poignée porte les glyphes de « + » et « / », et ses raccourcis s'écrivent comme le clavier", async ({ page }) => {
  await blocs(page).nth(3).hover()
  await page.getByRole("button", { name: /^Actions sur ce bloc/ }).click()
  const styles = page.getByRole("menuitemradio")
  await expect(styles).toHaveText(["Texte", "Grand titre", "Moyen titre", "Petit titre", "Liste à puces", "Liste numérotée", "Liste à cocher", "Citation", "Code", "Diagramme", "Menu dépliant"].map((nom) => new RegExp(nom)))
  expect(await styles.evaluateAll((lignes) => lignes.every((ligne) => ligne.querySelector("svg") !== null))).toBe(true)
  const surMac = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent))
  await expect(page.getByRole("menuitem", { name: /^Monter/ })).toContainText(surMac ? "⌥↑" : "Alt+↑")
  await expect(page.getByRole("menuitem", { name: /^Descendre/ })).toContainText(surMac ? "⌥↓" : "Alt+↓")
})

/** Une couleur CSS en RVB, lue par un canevas : `oklab()` et `color-mix()` compris. */
const enRvb = (page: Page, couleurs: string[]) =>
  page.evaluate((couleurs) => {
    const contexte = document.createElement("canvas").getContext("2d")!
    return couleurs.map((couleur) => {
      contexte.clearRect(0, 0, 1, 1)
      contexte.fillStyle = couleur
      contexte.fillRect(0, 0, 1, 1)
      return [...contexte.getImageData(0, 0, 1, 1).data.slice(0, 3)]
    })
  }, couleurs)

for (const theme of ["clair", "sombre"] as const) {
  test(`le survol de « Télécharger » d'une carte de fichier se voit sur la carte, au thème ${theme}`, async ({ page }) => {
    if (theme === "sombre") await page.evaluate(() => document.documentElement.classList.add("dark"))
    const carte = documentDe(page).locator(".oto-file").first()
    await carte.scrollIntoViewIfNeeded()
    const bouton = carte.getByRole("link", { name: /^Télécharger/ })
    await bouton.hover()
    // L'écart du gris du bouton fantôme sur la carte était de 14 : la teinte du thème le double au moins (lu une fois la
    // transition du fond finie).
    const ecart = async () => {
      const [survol, fond] = await enRvb(page, await bouton.evaluate((element) => [getComputedStyle(element).backgroundColor, getComputedStyle(element.closest(".oto-file")!).backgroundColor]))
      return Math.hypot(survol[0] - fond[0], survol[1] - fond[1], survol[2] - fond[2])
    }
    await expect.poll(ecart, POLL).toBeGreaterThan(28)
  })
}
