// Parité de l'éditeur riche avec l'éditeur actuel, liens et clavier (`docs/conception/editeur-de-blocs.md § Éditeur
// riche`) : les refus d'un niveau de liste dits dans la ligne d'annonce ; Alt+Entrée dans un lien ; la page d'un lien
// changée par une recherche ; le refus d'un lien qui ne se relirait pas tel quel ; le correcteur coupé sur un bloc à lien ;
// la confirmation à la fermeture quand une écriture attend ; ↑ et ↓ qui sautent une section repliée.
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
const stocke = (page: Page, rang: number) => page.evaluate((rang) => window.banc.blocs[rang].text, rang)
const ecrituresDeLEditeur = (page: Page) => page.evaluate(() => window.banc.journal.filter((une) => une.par === "editeur").length)

/** Le curseur posé dans le bloc de rang `rang` : à sa fin, ou à son début. */
async function placer(page: Page, rang: number, ou: "debut" | "fin" = "fin") {
  await page.evaluate(
    ([rang, ou]) => {
      const editeur = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
      let position = 0
      for (let un = 0; un < rang; un++) position += editeur.state.doc.child(un).nodeSize
      editeur.view.focus()
      editeur.commands.setTextSelection(ou === "debut" ? position + 1 : position + editeur.state.doc.child(rang).nodeSize - 1)
    },
    [rang, ou] as const,
  )
}

/** Le curseur posé au début du texte `texte`, où qu'il soit dans le document (un élément de liste compris). */
async function placerAuTexte(page: Page, texte: string) {
  await page.evaluate((texte) => {
    const editeur = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
    let trouve: number | null = null
    editeur.state.doc.descendants((noeud, position) => {
      if (trouve === null && noeud.isText && noeud.text?.startsWith(texte)) trouve = position
      return trouve === null
    })
    if (trouve === null) throw new Error(`texte introuvable : ${texte}`)
    editeur.view.focus()
    editeur.commands.setTextSelection(trouve)
  }, texte)
}

/** Le rang du bloc qui tient le curseur. */
const rangDuCurseur = (page: Page) =>
  page.evaluate(() => (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor.state.selection.$from.index(0))

async function modifierLeLien(page: Page, nom: string | RegExp) {
  const lien = documentDe(page).getByRole("link", { name: nom }).first()
  await lien.scrollIntoViewIfNeeded()
  const [ligne] = await lien.evaluate((lien) => [...lien.getClientRects()].map(({ x, y, height }) => ({ x, y, height })))
  await page.mouse.move(ligne.x + 4, ligne.y + ligne.height / 2)
  await page.getByRole("toolbar", { name: "Lien" }).getByRole("button", { name: "Modifier" }).click()
  return page.getByRole("dialog", { name: "Lien" })
}

test.beforeEach(async ({ page }) => {
  await page.goto("/")
  await expect(documentDe(page)).toBeVisible({ timeout: 30_000 })
})

test("dit pourquoi Tab ou Maj+Tab ne change pas le niveau d'une ligne de liste, sans rien changer", async ({ page }) => {
  const avant = await page.evaluate(() => JSON.stringify(window.banc.blocs[5].data))
  await placerAuTexte(page, "Un ordinateur portable")
  await page.keyboard.press("Shift+Tab")
  await expect(page.getByText("Cette ligne est déjà au premier niveau.")).toBeVisible()
  await page.keyboard.press("Tab")
  await expect(page.getByText("Rien au-dessus de cette ligne.")).toBeVisible()
  await placerAuTexte(page, "Droits d'écriture")
  await page.keyboard.press("Tab")
  await expect(page.getByText("Trois niveaux de liste au plus.")).toBeVisible()
  await expect(documentDe(page).getByText("Un ordinateur portable")).toBeVisible()
  await page.waitForTimeout(1_500)
  expect(await ecrituresDeLEditeur(page)).toBe(0)
  expect(await page.evaluate(() => JSON.stringify(window.banc.blocs[5].data))).toBe(avant)
})

test("ouvre la bulle d'un lien par Alt+Entrée, le curseur dans le lien", async ({ page }) => {
  await placer(page, 3)
  await page.keyboard.type(" Voir https://exemple.test/b ")
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.press("Alt+Enter")
  const bulle = page.getByRole("dialog", { name: "Lien" })
  await expect(bulle).toBeVisible()
  await expect(bulle.getByLabel("Texte", { exact: true })).toBeFocused()
  await expect(bulle.getByLabel("Adresse du lien")).toHaveValue("https://exemple.test/b")
})

test("change la page d'un lien par une recherche, son libellé gardé", async ({ page }) => {
  const bulle = await modifierLeLien(page, "Matériel du poste")
  await expect(bulle.getByText("rh/accueil/materiel")).toBeVisible()
  await bulle.getByLabel("Chercher une page").fill("congés")
  await bulle.getByRole("option", { name: /Congés et absences/ }).click()
  await expect(bulle.getByText("rh/conges", { exact: true })).toBeVisible()
  await bulle.getByRole("button", { name: "Appliquer" }).click()
  await expect.poll(() => stocke(page, 3), POLL).toContain("[[rh/conges|Matériel du poste]]")
})

test("change la page d'un lien sans libellé : le titre de la page choisie se montre, le lien reste sans libellé", async ({ page }) => {
  const bulle = await modifierLeLien(page, /^messagerie$|^Messagerie et agenda$/)
  await bulle.getByLabel("Chercher une page").fill("vpn")
  await expect(bulle.getByRole("option", { name: /Connexion à distance/ })).toBeVisible()
  await page.keyboard.press("Enter")
  await expect(bulle.getByLabel("Texte", { exact: true })).toHaveValue("Connexion à distance (VPN)")
  await bulle.getByRole("button", { name: "Appliquer" }).click()
  await expect.poll(() => page.evaluate(() => JSON.stringify(window.banc.blocs[5].data)), POLL).toContain("(voir [[it/vpn]])")
})

test("refuse un lien qui ne se relirait pas tel quel à sa place, sans rien écrire", async ({ page }) => {
  await placer(page, 3)
  await page.keyboard.type(" Puis `code` ")
  await expect.poll(() => stocke(page, 3), POLL).toContain("`code`")
  const bulle = await modifierLeLien(page, "Matériel du poste")
  await bulle.getByLabel("Texte", { exact: true }).fill("le `matériel")
  await bulle.getByRole("button", { name: "Appliquer" }).click()
  await expect(bulle.getByRole("alert")).toHaveText("Ce lien ne se relirait pas tel quel à sa place : changez son libellé ou son adresse.")
  await page.keyboard.press("Escape")
  await page.waitForTimeout(1_500)
  expect(await stocke(page, 3)).toContain("[[rh/accueil/materiel|Matériel du poste]]")
})

test("coupe le correcteur orthographique sur un bloc qui porte un lien", async ({ page }) => {
  await expect(blocs(page).nth(3)).toHaveAttribute("spellcheck", "false")
  await expect(blocs(page).nth(5)).toHaveAttribute("spellcheck", "false")
  await expect(blocs(page).nth(0)).not.toHaveAttribute("spellcheck", "false")
  await placer(page, 0)
  await page.keyboard.type(" Voir https://exemple.test/a ")
  await expect(blocs(page).nth(0)).toHaveAttribute("spellcheck", "false")
})

test("demande confirmation avant de quitter quand une écriture attend, et plus une fois enregistrée", async ({ page }) => {
  await placer(page, 0)
  await page.keyboard.type(" Une frappe.")
  const dialogue = page.waitForEvent("dialog")
  await page.close({ runBeforeUnload: true })
  const confirmation = await dialogue
  expect(confirmation.type()).toBe("beforeunload")
  await confirmation.dismiss()
  await expect.poll(() => stocke(page, 0), POLL).toContain("Une frappe.")
  let demande = false
  page.on("dialog", (une) => {
    demande = true
    void une.accept()
  })
  const fermee = page.waitForEvent("close")
  await page.close({ runBeforeUnload: true })
  await fermee
  expect(demande).toBe(false)
})

test("↑ et ↓ sautent une section repliée", async ({ page }) => {
  // « Déroulé » : sa section s'ouvre sur un tableau ; « Avant l'arrivée » : la sienne finit par un séparateur.
  await page.getByRole("button", { name: "Replier la section — Déroulé" }).click()
  await placer(page, 13)
  await page.keyboard.press("ArrowDown")
  expect(await rangDuCurseur(page)).toBe(22)
  await page.getByRole("button", { name: "Replier la section — Avant l'arrivée" }).click()
  await placer(page, 2)
  await page.keyboard.press("ArrowDown")
  expect(await rangDuCurseur(page)).toBe(11)
  await placer(page, 11, "debut")
  await page.keyboard.press("ArrowUp")
  expect(await rangDuCurseur(page)).toBe(2)
  await placer(page, 22, "debut")
  await page.keyboard.press("ArrowUp")
  expect(await rangDuCurseur(page)).toBe(13)
})
