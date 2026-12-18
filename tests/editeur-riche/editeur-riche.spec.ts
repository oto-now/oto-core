// Les gestes de l'éditeur riche en navigateur réel (étape 3, `docs/conception/editeur-de-blocs.md § Éditeur riche`),
// sur le banc et son service simulé : chaque spec lit ce que le service a stocké, bloc par bloc, et ce qu'il a reçu.
import { expect, test, type Page } from "@playwright/test"
import type { Editor } from "@tiptap/core"
import type { ServiceSimule } from "./banc/service-simule"

declare global {
  interface Window {
    banc: ServiceSimule
  }
}

/** Le différé de l'éditeur (1 200 ms sans frappe), et la marge du réseau simulé. */
const APRES_LE_DIFFERE = 2_000

const document = (page: Page) => page.locator(".oto-editeur-riche-texte")

async function ouvrir(page: Page) {
  await page.goto("/")
  // Le premier chargement de la vue passe par `import()`, que Vite compile à la demande.
  await expect(document(page)).toBeVisible({ timeout: 30_000 })
}

/** Le curseur posé dans le bloc de rang `rang`, `decalage` caractères après son début (la fin si `null`). */
async function placer(page: Page, rang: number, decalage: number | null = null) {
  await page.evaluate(
    ([rang, decalage]) => {
      const editeur = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
      let position = 0
      for (let un = 0; un < rang; un++) position += editeur.state.doc.child(un).nodeSize
      const noeud = editeur.state.doc.child(rang)
      editeur.view.focus()
      editeur.commands.setTextSelection(decalage === null ? position + noeud.nodeSize - 1 : position + 1 + decalage)
    },
    [rang, decalage] as const,
  )
}

/** Le texte stocké du bloc de rang `rang`. */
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

const stocke = (page: Page, rang: number) => page.evaluate((rang) => window.banc.blocs[rang].text, rang)

/** Les blocs stockés de `de` à `a` (exclu), sans leur identité. */
const stockes = (page: Page, de: number, a: number) => page.evaluate(([de, a]) => window.banc.blocs.slice(de, a).map(({ type, text, data }) => ({ type, text, data })), [de, a] as const)

/** Attend ce que le service finit par stocker : le différé de l'éditeur, puis le réseau simulé. */
const POLL = { timeout: 10_000 }

/** Les écritures reçues de l'éditeur, de la plus ancienne à la plus récente, chacune par ses opérations. */
const ecritures = (page: Page) => page.evaluate(() => window.banc.journal.filter((une) => une.par === "editeur" && !une.publier).map((une) => une.ops.map((op) => op.op)).reverse())

/** Glisse la souris d'un bloc de texte à un autre : une sélection à travers les blocs. */
async function glisser(page: Page, de: number, a: number) {
  const paragraphes = document(page).locator(":scope > p")
  const debut = await paragraphes.nth(de).boundingBox()
  const fin = await paragraphes.nth(a).boundingBox()
  if (!debut || !fin) throw new Error("bloc introuvable")
  await page.mouse.move(debut.x + 40, debut.y + 6)
  await page.mouse.down()
  await page.mouse.move(fin.x + 80, fin.y + 6, { steps: 12 })
  await page.mouse.up()
}

test.describe("l'éditeur riche", () => {
  test.beforeEach(async ({ page }) => ouvrir(page))

  test("ne renvoie rien d'une page qu'on ne touche pas", async ({ page }) => {
    await page.waitForTimeout(APRES_LE_DIFFERE)
    expect(await ecritures(page)).toEqual([])
  })

  test("envoie la frappe d'un bloc en une seule écriture, après le différé", async ({ page }) => {
    await placer(page, 0, 0)
    await page.keyboard.type("Bonjour. ")
    await expect.poll(() => ecritures(page), POLL).toHaveLength(1)
    await page.waitForTimeout(APRES_LE_DIFFERE)
    expect({ texte: await stocke(page, 0), ecritures: await ecritures(page) }).toEqual({
      texte: "Bonjour. Cette page décrit l'**accueil d'un nouveau collaborateur**, de la signature du contrat à la fin de sa première semaine. Elle sert de *fil conducteur* au manager et à l'équipe RH.",
      ecritures: [["replace_block"]],
    })
  })

  test("met en forme une sélection qui traverse les blocs, par le menu puis par le raccourci", async ({ page }) => {
    // Le premier Texte, puis le Texte « Dès la signature… » : la citation et le titre entre eux sont pris aussi.
    await glisser(page, 0, 1)
    const menu = page.getByRole("toolbar", { name: "Mise en forme" })
    await expect(menu).toBeVisible()
    await menu.getByRole("button", { name: "Gras" }).click()
    await expect.poll(async () => (await Promise.all([0, 1, 2, 3].map((rang) => stocke(page, rang)))).map((texte) => texte?.includes("**")), POLL).toEqual([true, true, true, true])
    // Le raccourci retire le gras de toute la sélection, restée en place.
    await page.keyboard.press("ControlOrMeta+b")
    await expect.poll(() => stocke(page, 2), POLL).toBe("Avant l'arrivée")
  })

  test("annule une frappe déjà enregistrée, en un seul historique", async ({ page }) => {
    const avant = await stocke(page, 3)
    await placer(page, 3)
    // Une seule saisie : sous la charge, une frappe lettre à lettre peut tomber dans deux pas d'historique (500 ms).
    await page.keyboard.insertText(" Ajout.")
    await expect.poll(() => stocke(page, 3), POLL).toBe(`${avant} Ajout.`)
    await page.keyboard.press("ControlOrMeta+z")
    await expect.poll(() => stocke(page, 3), POLL).toBe(avant)
    await page.keyboard.press("ControlOrMeta+Shift+z")
    await expect.poll(() => stocke(page, 3), POLL).toBe(`${avant} Ajout.`)
  })

  test("relit un collage HTML par le schéma, et un texte en markdown d'oto", async ({ page }) => {
    // Le chemin du collage de ProseMirror (`pasteHTML`, `pasteText` : lecture du HTML par le schéma, `clipboardTextParser`),
    // sans le presse-papiers du système, que les trois moteurs lancés en parallèle se disputeraient.
    const coller = async (genre: "html" | "texte", contenu: string) => {
      await placer(page, 0)
      await page.keyboard.press("Enter")
      await page.evaluate(
        ([genre, contenu]) => {
          const vue = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor.view
          if (genre === "html") vue.pasteHTML(contenu)
          else vue.pasteText(contenu)
        },
        [genre, contenu] as const,
      )
    }
    await coller("html", '<p>Un <b>gras</b> <a href="javascript:alert(1)">piège</a><script>alert(1)</script></p><ul><li>a</li><li>b</li></ul>')
    await expect.poll(() => stockes(page, 1, 3), POLL).toEqual([
      { type: "paragraph", text: "Un **gras** piège", data: {} },
      { type: "list", text: null, data: { items: ["a", "b"] } },
    ])
    await coller("texte", "## Titre collé\n\n- un\n  - sous\n\n- [x] fait\n\nFin *penchée*")
    await expect.poll(() => stockes(page, 1, 5), POLL).toEqual([
      { type: "heading", text: "Titre collé", data: { level: 2 } },
      { type: "list", text: null, data: { items: [{ text: "un", children: { items: ["sous"] } }] } },
      { type: "checklist", text: null, data: { items: [{ text: "fait", checked: true }] } },
      { type: "paragraph", text: "Fin *penchée*", data: {} },
    ])
  })

  test("change la forme d'un Texte par « / » et cite un contenu par « @ »", async ({ page }) => {
    await placer(page, 0)
    await page.keyboard.press("Enter")
    await page.keyboard.type("/moyen")
    await expect(page.getByRole("option", { name: "Moyen titre" })).toBeVisible()
    await page.keyboard.press("Enter")
    await page.keyboard.type("Nouveau titre")
    await page.keyboard.press("Enter")
    await page.keyboard.type("Voir @conge")
    await expect(page.getByRole("option", { name: /Congés et absences/ })).toBeVisible()
    await page.keyboard.press("Enter")
    await page.keyboard.type(" pour la suite.")
    await expect.poll(() => stockes(page, 1, 3), POLL).toEqual([
      { type: "heading", text: "Nouveau titre", data: { level: 2 } },
      { type: "paragraph", text: "Voir [[rh/conges|Congés et absences]] pour la suite.", data: {} },
    ])
  })

  test("reçoit l'écriture d'un assistant sans perdre la frappe en cours ailleurs", async ({ page }) => {
    await placer(page, 3)
    await page.keyboard.type(" Ma phrase.")
    await page.getByRole("button", { name: "Simuler une écriture de l'assistant" }).click()
    await expect(document(page)).toContainText("Écrit par l'assistant : mis à jour à")
    await expect.poll(() => stocke(page, 3), POLL).toMatch(/Ma phrase\.$/)
    await expect(document(page)).toContainText("Ma phrase.")
  })
})

test.describe("les liens de l'éditeur riche", () => {
  test.beforeEach(async ({ page }) => ouvrir(page))

  test("fait un lien d'une adresse tapée ou collée, stylée comme un lien, l'adresse au survol", async ({ page }) => {
    await placer(page, 0)
    await page.keyboard.press("Enter")
    await page.keyboard.type("Voir google.fr et https://exemple.test/a puis ")
    await page.evaluate(() => (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor.view.pasteText("site.fr"))
    await expect.poll(() => stocke(page, 1), POLL).toBe("Voir [google.fr](https://google.fr) et https://exemple.test/a puis [site.fr](https://site.fr)")
    const lien = document(page).getByRole("link", { name: "google.fr" })
    await expect(lien).toHaveAttribute("title", "https://google.fr")
    expect(await lien.evaluate((a) => [getComputedStyle(a).textDecorationLine, getComputedStyle(a).cursor])).toEqual(["underline", "pointer"])
  })

  test("montre une adresse longue coupée au milieu, et la garde entière dans le markdown stocké", async ({ page }) => {
    const paragraphe = document(page).locator(":scope > p", { hasText: "Le guide complet" })
    // Le texte montré (`innerText`), sans le milieu caché de l'adresse.
    await expect.poll(() => paragraphe.evaluate((element) => (element as HTMLElement).innerText.trim()), POLL).toBe("Le guide complet de la première semaine : https://documentation.exemple.test/…omplete.html")
    expect(await page.evaluate(() => window.banc.blocs.find((bloc) => bloc.text?.startsWith("Le guide complet"))?.text)).toContain("?version=2026&format=long")
    // Écrire dans le texte qui la porte ne la déplie pas : la ligne ne s'allonge pas sous la frappe.
    await page.evaluate(() => {
      const editeur = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
      let fin = 0
      editeur.state.doc.forEach((noeud, position) => {
        if (noeud.textContent.startsWith("Le guide complet")) fin = position + noeud.nodeSize - 1
      })
      editeur.view.focus()
      editeur.commands.setTextSelection(fin)
    })
    await page.keyboard.type(" et la suite")
    await expect.poll(() => paragraphe.evaluate((element) => (element as HTMLElement).innerText.trim()), POLL).toBe("Le guide complet de la première semaine : https://documentation.exemple.test/…omplete.html et la suite")
    await page.keyboard.press("Home")
    await page.keyboard.type("Lire ")
    await expect.poll(() => paragraphe.evaluate((element) => (element as HTMLElement).innerText.trim()), POLL).toContain("https://documentation.exemple.test/…omplete.html et la suite")
  })

  test("ouvre un lien au clic : une adresse web dans un nouvel onglet, une page d'oto dans l'onglet", async ({ page, context }) => {
    await placer(page, 3)
    await page.keyboard.type(" Voir https://exemple.test/b ")
    await context.route("https://exemple.test/**", (route) => route.fulfill({ body: "ouvert" }))
    const [onglet] = await Promise.all([context.waitForEvent("page"), document(page).getByRole("link", { name: "https://exemple.test/b" }).click()])
    await onglet.waitForURL(/exemple\.test\/b/)
    await onglet.close()
    const point = await pointDuLien(page, "Matériel du poste")
    await page.mouse.click(point.x, point.y)
    await expect(page).toHaveURL(/#\/n\/rh\/accueil\/materiel$/)
  })

  test("montre au survol d'un lien la barre Copier et Modifier, qui reste quand le pointeur y passe", async ({ page, browserName }) => {
    const point = await pointDuLien(page, "Matériel du poste")
    await page.mouse.move(point.x, point.y)
    const barre = page.getByRole("toolbar", { name: "Lien" })
    await expect(barre).toBeVisible()
    await barre.getByRole("button", { name: "Modifier" }).hover()
    await page.waitForTimeout(500)
    await expect(barre).toBeVisible()
    if (browserName === "chromium") {
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
      await barre.getByRole("button", { name: "Copier" }).click()
      await expect(barre.getByRole("button", { name: "Copié" })).toBeVisible()
      expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/#\/n\/rh\/accueil\/materiel$/)
    }
    await page.mouse.move(5, 5)
    await expect(barre).toBeHidden()
  })

  test("modifie un lien par la barre, et par ⌘K le curseur dans le lien", async ({ page }) => {
    const ligne = () => page.evaluate(() => window.banc.blocs.find((bloc) => bloc.text?.startsWith("Dès la signature"))?.text)
    const point = await pointDuLien(page, "Matériel du poste")
    await page.mouse.move(point.x, point.y)
    await page.getByRole("toolbar", { name: "Lien" }).getByRole("button", { name: "Modifier" }).click()
    const bulle = page.getByRole("dialog", { name: "Lien" })
    await bulle.getByLabel("Texte", { exact: true }).fill("Le matériel")
    await bulle.getByRole("button", { name: "Appliquer" }).click()
    await expect.poll(ligne, POLL).toContain("[[rh/accueil/materiel|Le matériel]]")
    // Au clavier : le curseur dans un lien montre la barre ; ⌘K ouvre la bulle, qui retire le lien.
    await placer(page, 3)
    await page.keyboard.type(" Voir https://exemple.test/b ")
    await page.keyboard.press("ArrowLeft")
    await page.keyboard.press("ArrowLeft")
    await expect(page.getByRole("toolbar", { name: "Lien" })).toBeVisible()
    await page.keyboard.press("ControlOrMeta+k")
    await bulle.getByRole("button", { name: "Retirer" }).click()
    await expect.poll(ligne, POLL).toMatch(/Voir https:\/\/exemple\.test\/b ?$/)
  })

  test("crée un lien par ⌘K : sur la sélection, ou au curseur avec son texte", async ({ page }) => {
    await placer(page, 2, 0)
    await page.keyboard.press("Shift+End")
    await page.keyboard.press("ControlOrMeta+k")
    await page.getByLabel("Adresse du lien").fill("https://exemple.test/arrivee")
    await page.keyboard.press("Enter")
    await expect.poll(() => stocke(page, 2), POLL).toBe("[Avant l'arrivée](https://exemple.test/arrivee)")
    await placer(page, 3)
    await page.keyboard.press("ControlOrMeta+k")
    const bulle = page.getByRole("dialog", { name: "Lien" })
    await bulle.getByLabel("Texte", { exact: true }).fill("la doc")
    await bulle.getByLabel("Adresse du lien").fill("docs.exemple.fr")
    await bulle.getByRole("button", { name: "Appliquer" }).click()
    await expect.poll(() => stocke(page, 3), POLL).toMatch(/\[la doc\]\(https:\/\/docs\.exemple\.fr\)$/)
  })
})
