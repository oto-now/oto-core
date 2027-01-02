// « Annuler » et « Refaire » au clavier dans l'éditeur riche, en navigateur réel, sur le banc : chaque geste courant se défait
// jusqu'à la page de départ, telle que le service l'a stockée, puis se refait. Un seul historique pour le texte et la
// structure ; une écriture venue d'ailleurs n'est jamais défaite.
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

/**
 * Toute la page stockée, sans l'identité des blocs (un bloc ramené après sa suppression en prend une neuve) ni l'alignement
 * d'un tableau qui n'en a aucun : `[null, null, null]`, une fois réécrit, est retiré.
 */
const stockes = (page: Page) =>
  page.evaluate(() =>
    JSON.stringify(
      window.banc.blocs.map(({ type, text, data: { align, ...data } }) => ({ type, text, data: Array.isArray(align) && align.some((un) => un !== null) ? { ...data, align } : data })),
      null,
      1,
    ),
  )

async function placer(page: Page, rang: number, ou: "debut" | "fin" | "tout" = "fin") {
  await page.evaluate(
    ([rang, ou]) => {
      const editeur = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
      let debut = 0
      for (let un = 0; un < rang; un++) debut += editeur.state.doc.child(un).nodeSize
      const fin = debut + editeur.state.doc.child(rang).nodeSize - 1
      editeur.view.focus()
      editeur.commands.setTextSelection(ou === "tout" ? { from: debut + 1, to: fin } : ou === "fin" ? fin : debut + 1)
    },
    [rang, ou] as const,
  )
}

/** Le geste enregistré, puis `fois` « Annuler » : la page de départ revient ; autant de « Refaire » : le geste revient. */
async function defaireEtRefaire(page: Page, depart: string, fois: number) {
  await expect.poll(() => stockes(page), POLL).not.toBe(depart)
  // Le différé (1 200 ms) et l'écriture passés : ce qui se défait est déjà enregistré.
  await page.waitForTimeout(2_000)
  const fait = await stockes(page)
  for (let un = 0; un < fois; un++) await page.keyboard.press("ControlOrMeta+z")
  await expect.poll(() => stockes(page), POLL).toBe(depart)
  for (let un = 0; un < fois; un++) await page.keyboard.press("ControlOrMeta+y")
  await expect.poll(() => stockes(page), POLL).toBe(fait)
}

const tableau = (page: Page) => documentDe(page).locator("[data-bloc=simple_table]").first()

test.describe("annuler au clavier", () => {
  let depart = ""
  test.beforeEach(async ({ page }) => {
    await page.goto("/")
    await expect(documentDe(page)).toBeVisible({ timeout: 30_000 })
    depart = await stockes(page)
  })

  test("une frappe dans deux blocs, l'un après l'autre", async ({ page }) => {
    await placer(page, 0)
    await page.keyboard.insertText(" Un.")
    await placer(page, 3)
    await page.keyboard.insertText(" Deux.")
    await defaireEtRefaire(page, depart, 2)
  })

  test("une mise en forme", async ({ page }) => {
    await placer(page, 8, "tout")
    await page.keyboard.press("ControlOrMeta+b")
    await defaireEtRefaire(page, depart, 1)
  })

  test("un bloc coupé en deux par Entrée", async ({ page }) => {
    await placer(page, 8, "debut")
    for (let un = 0; un < 8; un++) await page.keyboard.press("ArrowRight")
    await page.keyboard.press("Enter")
    await defaireEtRefaire(page, depart, 1)
  })

  test("deux blocs fondus par Retour arrière", async ({ page }) => {
    await placer(page, 3, "debut")
    await page.keyboard.press("Backspace")
    await defaireEtRefaire(page, depart, 1)
  })

  test("plusieurs blocs supprimés d'un geste", async ({ page }) => {
    await placer(page, 2, "debut")
    await page.keyboard.press("Escape")
    await page.keyboard.press("Shift+ArrowDown")
    await page.keyboard.press("Shift+ArrowDown")
    await page.keyboard.press("Delete")
    await defaireEtRefaire(page, depart, 1)
  })

  test("un bloc déplacé au clavier", async ({ page }) => {
    await placer(page, 0)
    await page.keyboard.press("Alt+ArrowDown")
    await defaireEtRefaire(page, depart, 1)
  })

  test("un élément de liste rentré d'un niveau", async ({ page }) => {
    await documentDe(page).getByText("Les premiers dossiers à lire").click()
    await page.keyboard.press("Tab")
    await defaireEtRefaire(page, depart, 1)
  })

  test("une case cochée à la souris", async ({ page }) => {
    await documentDe(page).getByRole("checkbox").nth(2).click()
    await defaireEtRefaire(page, depart, 1)
  })

  test("deux cellules d'un tableau, depuis la seconde", async ({ page }) => {
    await tableau(page).getByRole("textbox", { name: "En-tête de la colonne 1" }).click()
    await page.keyboard.press("End")
    await page.keyboard.insertText(" prévue")
    await page.keyboard.press("Tab")
    await page.keyboard.press("End")
    await page.keyboard.insertText(" suivante")
    await defaireEtRefaire(page, depart, 2)
  })

  test("une cellule d'un tableau, une fois sorti du tableau", async ({ page }) => {
    await tableau(page).getByRole("textbox", { name: "En-tête de la colonne 1" }).click()
    await page.keyboard.press("End")
    await page.keyboard.insertText(" prévue")
    await expect.poll(() => stockes(page), POLL).not.toBe(depart)
    await placer(page, 0)
    await defaireEtRefaire(page, depart, 1)
  })

  test("une rangée ajoutée par le menu d'un tableau", async ({ page }) => {
    await tableau(page).hover()
    await page.getByRole("button", { name: /^Actions sur ce bloc — Heure/ }).click()
    await page.getByRole("menuitem", { name: "Ajouter une rangée après" }).click()
    await defaireEtRefaire(page, depart, 1)
  })

  test("le résumé d'un menu dépliant", async ({ page }) => {
    await documentDe(page).locator("[data-bloc=toggle]").first().getByRole("textbox").first().click()
    await page.keyboard.press("End")
    await page.keyboard.insertText(" utiles")
    await defaireEtRefaire(page, depart, 1)
  })

  test("un bloc changé par « / »", async ({ page }) => {
    await placer(page, 0)
    await page.keyboard.press("Enter")
    await page.keyboard.type("/tableau")
    await page.getByRole("option", { name: "Tableau simple" }).click()
    await tableau(page).getByRole("textbox", { name: "En-tête de la colonne 1" }).fill("Nom")
    await expect.poll(() => stockes(page), POLL).not.toBe(depart)
    for (let un = 0; un < 8; un++) await page.keyboard.press("ControlOrMeta+z")
    await expect.poll(() => stockes(page), POLL).toBe(depart)
  })

  test("un tableau inséré, depuis sa cellule, puis ce qui le précède", async ({ page }) => {
    await placer(page, 0)
    await page.keyboard.insertText(" Un.")
    await expect.poll(() => stockes(page), POLL).not.toBe(depart)
    await page.waitForTimeout(600)
    await page.keyboard.press("Enter")
    await page.keyboard.type("/tableau")
    await page.getByRole("option", { name: "Tableau simple" }).click()
    await tableau(page).getByRole("textbox", { name: "En-tête de la colonne 1" }).click()
    // Le tableau parti, rien n'a plus le focus : les « Annuler » suivants arrivent quand même au document.
    for (let un = 0; un < 8; un++) {
      await page.keyboard.press("ControlOrMeta+z")
      await page.waitForTimeout(50)
    }
    await expect.poll(() => stockes(page), POLL).toBe(depart)
  })

  test("rien, quand le dernier geste était hors de la page", async ({ page }) => {
    await documentDe(page).getByRole("checkbox").nth(2).click()
    await expect.poll(() => stockes(page), POLL).not.toBe(depart)
    const fait = await stockes(page)
    await page.evaluate(() => globalThis.document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })))
    await page.keyboard.press("ControlOrMeta+z")
    await page.waitForTimeout(2_000)
    expect(await stockes(page)).toBe(fait)
  })

  test("avec la touche de verrouillage des majuscules", async ({ page }) => {
    await placer(page, 0)
    await page.keyboard.insertText(" Un.")
    await expect.poll(() => stockes(page), POLL).not.toBe(depart)
    await page.evaluate(() => {
      const mac = /Mac|iP(hone|[oa]d)/.test(navigator.platform)
      globalThis.document.querySelector(".oto-editeur-riche-texte")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Z", code: "KeyZ", keyCode: 90, ctrlKey: !mac, metaKey: mac, bubbles: true, cancelable: true } as KeyboardEventInit))
    })
    await expect.poll(() => stockes(page), POLL).toBe(depart)
  })

  test("sa frappe, sans défaire ce qu'un assistant a écrit entre-temps dans un autre bloc", async ({ page }) => {
    await placer(page, 0)
    await page.keyboard.insertText(" Un.")
    await expect.poll(() => stockes(page), POLL).not.toBe(depart)
    await page.waitForTimeout(2_000)
    const ecrit = await page.evaluate(() => window.banc.ecrireCommeLAssistant(window.banc.blocs[3].id))
    expect(ecrit).not.toBeNull()
    // La veille relit la page au retour sur l'onglet, sans attendre son tour de 30 secondes.
    await page.evaluate(() => globalThis.document.dispatchEvent(new Event("visibilitychange")))
    await expect(documentDe(page)).toContainText("(relu par l'assistant", { timeout: 20_000 })
    await page.keyboard.press("ControlOrMeta+z")
    await expect.poll(() => page.evaluate(() => window.banc.blocs[0].text), POLL).not.toContain(" Un.")
    await page.keyboard.press("ControlOrMeta+z")
    await page.waitForTimeout(2_000)
    expect(await page.evaluate(() => window.banc.blocs[3].text)).toContain("(relu par l'assistant")
  })
})
