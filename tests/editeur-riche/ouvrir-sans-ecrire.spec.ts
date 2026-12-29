// Une page ouverte dans l'éditeur riche n'est jamais réécrite en silence : lue, parcourue, sélectionnée, enregistrée sans
// un changement, elle n'envoie aucune opération ; un caractère tapé puis effacé dans chaque texte, chacun enregistré, rend
// chaque bloc à l'octet. En navigateur réel, avec les extensions de la vue, sur les types de bloc du modèle et sur des
// documents du dépôt (listes imbriquées, tableaux, code, liens, encadrés).
import { readFileSync } from "node:fs"
import path from "node:path"
import { expect, test, type Page } from "@playwright/test"
import type { Editor } from "@tiptap/core"
import { parseMarkdown } from "../../packages/plateforme/server/nodes/markdown-parse"
import { DOCUMENT_CASES } from "../helpers/block-cases"
import type { BlocDExemple } from "./banc/page-d-exemple"
import type { ServiceSimule } from "./banc/service-simule"

declare global {
  interface Window {
    banc: ServiceSimule
  }
}

const RACINE = path.resolve(__dirname, "../..")
const APRES_LE_DIFFERE = 2_000

const documentDuDepot = (fichier: string): BlocDExemple[] => {
  const lu = parseMarkdown(readFileSync(path.join(RACINE, fichier), "utf8"), { tolerant: true })
  if ("problem" in lu) throw new Error(`${fichier} : ${lu.problem}`)
  return lu.blocks.slice(0, 300).map(({ type, text, data }) => ({ type, text: text ?? null, data }) as BlocDExemple)
}

const PAGES: Record<string, BlocDExemple[]> = {
  "tous les types de bloc": DOCUMENT_CASES.filter((cas) => cas.valid).map(({ block }) => ({ type: block.type, text: typeof block.text === "string" ? block.text : null, data: block.data ?? {}, key: typeof block.key === "string" ? block.key : null }) as BlocDExemple),
  "README du dépôt": documentDuDepot("README.md"),
  "conception de l'éditeur": documentDuDepot("docs/conception/editeur-de-blocs.md"),
  "conception des pages": documentDuDepot("docs/conception/pages-et-blocs.md"),
}

const texte = (page: Page) => page.locator(".oto-editeur-riche-texte")
const stockes = (page: Page) => page.evaluate(() => window.banc.blocs.map(({ type, text, data, key }) => ({ type, text, data, key })))
/** Les opérations de blocs reçues de l'éditeur (une publication seule n'en porte aucune). */
const operations = (page: Page) => page.evaluate(() => window.banc.journal.flatMap((une) => (une.refus ? [`refus ${une.refus}`] : une.ops.map((op) => op.op))))

async function ouvrir(page: Page, blocs: BlocDExemple[]) {
  await page.addInitScript((blocs) => Object.assign(window, { blocsDuBanc: blocs }), blocs)
  await page.goto("/")
  await expect(texte(page)).toBeVisible({ timeout: 30_000 })
}

/** Tape « x » à la fin de chaque texte du document, ou l'en efface, d'une seule transaction. */
const partout = (page: Page, geste: "taper" | "effacer") =>
  page.evaluate((geste) => {
    const editeur = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
    const fins: number[] = []
    editeur.state.doc.descendants((noeud, position) => {
      if (noeud.isTextblock) fins.push(position + 1 + noeud.content.size)
    })
    const { tr } = editeur.state
    for (const fin of fins.reverse()) if (geste === "taper") tr.insertText("x", fin)
    else tr.delete(fin - 1, fin)
    editeur.view.dispatch(tr)
    return fins.length
  }, geste)

for (const [nom, blocs] of Object.entries(PAGES)) {
  test(`ouvrir, parcourir et enregistrer sans écrire n'envoie rien : ${nom}`, async ({ page }) => {
    await ouvrir(page, blocs)
    const avant = await stockes(page)
    await texte(page).locator(":scope > p, :scope > h1, :scope > h2").first().click()
    for (const touche of ["ArrowDown", "ArrowDown", "End", "ControlOrMeta+a", "ControlOrMeta+c", "ArrowRight", "ControlOrMeta+z", "ControlOrMeta+s"]) await page.keyboard.press(touche)
    await page.evaluate(() => (globalThis.document.activeElement as HTMLElement | null)?.blur())
    await page.waitForTimeout(APRES_LE_DIFFERE)
    expect(await operations(page)).toEqual([])
    expect(await stockes(page)).toEqual(avant)
  })

  test(`un caractère tapé puis effacé dans chaque texte rend la page à l'octet : ${nom}`, async ({ page }) => {
    await ouvrir(page, blocs)
    const avant = await stockes(page)
    expect(await partout(page, "taper")).toBeGreaterThan(0)
    await expect.poll(async () => (await operations(page)).length, { timeout: 15_000 }).toBeGreaterThan(0)
    await page.waitForTimeout(APRES_LE_DIFFERE)
    const ecrites = (await operations(page)).length
    await partout(page, "effacer")
    await expect.poll(async () => (await operations(page)).length, { timeout: 15_000 }).toBeGreaterThan(ecrites)
    await page.waitForTimeout(APRES_LE_DIFFERE)
    expect(await stockes(page)).toEqual(avant)
    expect((await operations(page)).filter((une) => une !== "replace_block")).toEqual([])
  })
}

test("une vraie frappe garde les images et les syntaxes que l'éditeur ne montre pas, dans le bloc et chez ses voisins", async ({ page }) => {
  const image = DOCUMENT_CASES.find((cas) => cas.valid && cas.block.type === "image")
  if (!image) throw new Error("aucun bloc image valide dans les cas d'essai")
  const bloc = (type: string, text: string | null, data: unknown = {}) => ({ type, text, data }) as BlocDExemple
  const textes = [
    "Avant ![un schéma](https://exemple.test/a.png) après",
    "Touche <kbd>Ctrl</kbd>, note[^1], formule $x^2$ et <!-- remarque -->",
    "Un [lien][ref] par référence, ==surligné== et H~2~O",
  ]
  const blocs = [bloc("image", null, image.block.data), bloc("paragraph", textes[0]), bloc("image", null, image.block.data), bloc("paragraph", textes[1]), bloc("heading", textes[2], { level: 2 }), bloc("simple_table", null, { header: true, rows: [["Image", "HTML"], [textes[0], textes[1]]] }), bloc("list", null, { items: textes })]
  await ouvrir(page, blocs)
  const avant = await stockes(page)
  for (const rang of [1, 3, 4, 6]) {
    await page.evaluate((rang) => {
      const editeur = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
      let fin = 0
      for (let un = 0; un <= rang; un++) fin += editeur.state.doc.child(un).nodeSize
      editeur.view.focus()
      editeur.commands.setTextSelection(editeur.state.doc.child(rang).isTextblock ? fin - 1 : fin - 3)
    }, rang)
    await page.keyboard.type(" mot")
  }
  await page.keyboard.press("ControlOrMeta+s")
  const attendus = structuredClone(avant)
  for (const rang of [1, 3, 4]) attendus[rang].text += " mot"
  attendus[6].data = { ...attendus[6].data, items: [textes[0], textes[1], `${textes[2]} mot`] }
  await expect.poll(() => stockes(page), { timeout: 15_000 }).toEqual(attendus)
  expect(new Set(await operations(page))).toEqual(new Set(["replace_block"]))
})
