// La parité de l'éditeur riche avec l'éditeur actuel, pour les blocs, la sélection et l'accessibilité (#112), en navigateur
// réel, sur le banc : la marque écrite d'un sous-élément de liste, les gestes de chaque bloc au doigt, la gouttière sous
// 826 px, « Convertir en tableau de données », la poignée d'un bloc en conflit, Tab sur la poignée, le menu ouvert par tout
// le texte d'un bloc, les gestes refusés (conflit, `BLOCKS_MAX`), la région vivante et l'anneau d'une sélection de blocs,
// une section repliée glissée d'un tenant. Chaque fois, ce que fait l'éditeur actuel.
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

/** Les premiers mots des blocs stockés, de `de` à `a` (exclu). */
const stockes = (page: Page, de: number, a: number) => page.evaluate(([de, a]) => window.banc.blocs.slice(de, a).map((bloc) => (bloc.text ?? bloc.type).slice(0, 20)), [de, a] as const)

/** Le curseur au début du bloc de rang `rang` (`fin` : à sa fin), ou tout son texte sélectionné (`tout`). */
async function placer(page: Page, rang: number, ou: "debut" | "fin" | "tout" = "debut") {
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

/** Le rang du bloc du curseur, et si le document a le focus. */
const curseur = (page: Page) =>
  page.evaluate(() => {
    const editeur = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
    return { rang: editeur.state.selection.$from.index(0), focus: editeur.view.hasFocus() }
  })

/** Glisse la poignée visible jusqu'à la hauteur `y` de la fenêtre. */
async function glisser(page: Page, nom: RegExp, y: number) {
  const poignee = await page.getByRole("button", { name: nom }).boundingBox()
  if (!poignee) throw new Error("poignée introuvable")
  await page.mouse.move(poignee.x + poignee.width / 2, poignee.y + poignee.height / 2)
  await page.mouse.down()
  await page.mouse.move(poignee.x + 4, y, { steps: 12 })
  await page.mouse.up()
}

/** Un bloc en conflit : du texte tapé à la fin du bloc de rang 3, changé ailleurs pendant ce temps. */
async function ouvrirUnConflit(page: Page) {
  await placer(page, 3, "fin")
  // D'une seule tâche : sur une machine lente, le texte partait (1 200 ms) avant l'écriture venue d'ailleurs, et rien n'était en conflit.
  await page.evaluate(() => {
    const { view } = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
    view.dispatch(view.state.tr.insertText(" Ma version."))
    const geste = [...globalThis.document.querySelectorAll("button")].find((bouton) => bouton.textContent === "… sur le bloc du curseur")
    if (!geste) throw new Error("geste du banc introuvable")
    geste.click()
  })
  await expect(page.getByText("Ce bloc a changé pendant que vous écriviez.", { exact: false })).toBeVisible(POLL)
}

test.describe("l'éditeur riche", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/")
    await expect(documentDe(page)).toBeVisible({ timeout: 30_000 })
  })

  test("un sous-élément de liste porte sa marque écrite, comme dans l'éditeur actuel", async ({ page }) => {
    // L'écart entre le texte d'un élément et celui de ses sous-éléments, aux niveaux 2 et 3, dans chacun des deux éditeurs.
    const ecarts = (racine: string) =>
      page.evaluate((racine) => {
        const x = (texte: string) => {
          const marcheur = document.createTreeWalker(document.querySelector(racine) ?? document.body, NodeFilter.SHOW_TEXT)
          for (let noeud = marcheur.nextNode(); noeud; noeud = marcheur.nextNode()) {
            const ou = noeud.textContent?.indexOf(texte) ?? -1
            if (ou < 0) continue
            const plage = document.createRange()
            plage.setStart(noeud, ou)
            plage.setEnd(noeud, ou + 1)
            return plage.getBoundingClientRect().left
          }
          return Number.NaN
        }
        const base = x("Un ordinateur portable")
        return { niveau2: x("Messagerie et agenda") - base, niveau3: x("Accès en lecture") - base }
      }, racine)
    const riche = await ecarts(".oto-editeur-riche-texte")
    const sousElement = documentDe(page).locator("li li p", { hasText: "Messagerie et agenda" })
    expect(await sousElement.evaluate((p) => [getComputedStyle(p, "::before").content, getComputedStyle(p.closest("li")!).listStyleType])).toEqual(['"  - "', "none"])
    await page.goto("/?editeur=actuel")
    await expect(page.locator(".oto-block-copie[data-kind=list]").first()).toBeAttached({ timeout: 30_000 })
    const actuel = await ecarts(".oto-block-copie[data-kind=list]")
    expect(Number.isFinite(actuel.niveau2) && Number.isFinite(riche.niveau2)).toBe(true)
    expect(Math.abs(riche.niveau2 - actuel.niveau2)).toBeLessThanOrEqual(2)
    expect(Math.abs(riche.niveau3 - actuel.niveau3)).toBeLessThanOrEqual(2)
  })

  test("un sous-élément d'une liste numérotée porte son numéro écrit, à partir du début de sa sous-liste", async ({ page }) => {
    // Une liste numérotée dont la sous-liste, numérotée, commence à 3 (« 1. Premier », puis « 3. Sous-élément »).
    await page.evaluate(() => {
      const editeur = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
      const element = (texte: string, sousListe?: object) => ({ type: "elementDeListe", content: [{ type: "paragraph", content: [{ type: "text", text: texte }] }, ...(sousListe ? [sousListe] : [])] })
      const sousListe = { type: "list", attrs: { donnees: { ordered: true, start: 3 } }, content: [element("Sous-élément numéroté")] }
      editeur.commands.insertContentAt(0, { type: "list", attrs: { donnees: { ordered: true } }, content: [element("Premier élément", sousListe)] })
    })
    const sousElement = documentDe(page).locator("ol li ol li p", { hasText: "Sous-élément numéroté" })
    await expect(sousElement).toBeVisible()
    expect(await sousElement.evaluate((p) => [getComputedStyle(p, "::before").content, getComputedStyle(p.closest("ol")!).counterReset])).toEqual(['"  " counter(oto-sous-element) ". "', "oto-sous-element 2"])
  })

  test("Tab dans une liste numérotée ouvre une sous-liste numérotée ; dans une liste à puces, une sous-liste à puces", async ({ page }) => {
    /** Le curseur au début de l'élément qui commence par `texte`, puis Tab. */
    const descendre = async (texte: string) => {
      await page.evaluate((texte) => {
        const editeur = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
        let ici = -1
        editeur.state.doc.descendants((noeud, position) => {
          if (ici < 0 && noeud.isTextblock && noeud.textContent.startsWith(texte)) ici = position + 1
          return ici < 0
        })
        editeur.view.focus()
        editeur.commands.setTextSelection(ici)
      }, texte)
      await page.keyboard.press("Tab")
    }
    await descendre("Un binôme")
    await expect(documentDe(page).locator("ol li ol li p", { hasText: "binôme" })).toBeVisible()
    // Enregistrée comme l'écrirait l'éditeur actuel (`1. Un **binôme**…` sous le premier élément).
    const sousListe = { ordered: true, items: ["Un **binôme** pour les premiers jours"] }
    await expect.poll(() => page.evaluate(() => window.banc.blocs[7].data), POLL).toMatchObject({ ordered: true, items: [{ text: "Le planning de la première semaine", children: sousListe }, "Les premiers dossiers à lire, rangés dans une page dédiée"] })
    await descendre("L'équipe finance")
    await expect(documentDe(page).locator("ul li ul li p", { hasText: "L'équipe finance" })).toBeVisible()
  })

  test("sous 826 px de colonne, la gouttière ne se montre que pendant un glissé", async ({ page }) => {
    const gouttiere = page.locator(".oto-editeur-gouttiere")
    await blocs(page).nth(3).hover()
    await expect(gouttiere).toBeVisible()
    // Le glissé commencé large, puis la fenêtre rétrécie : la gouttière du bloc tenu reste.
    const poignee = await page.getByRole("button", { name: /^Actions sur ce bloc — Dès la signature/ }).boundingBox()
    if (!poignee) throw new Error("poignée introuvable")
    await page.mouse.move(poignee.x + poignee.width / 2, poignee.y + poignee.height / 2)
    await page.mouse.down()
    await page.mouse.move(poignee.x + 4, poignee.y + 30, { steps: 6 })
    await page.setViewportSize({ width: 700, height: 720 })
    await page.mouse.move(poignee.x + 4, poignee.y + 34, { steps: 2 })
    await expect(gouttiere).toBeVisible()
    await page.mouse.up()
    await blocs(page).nth(0).hover()
    await expect(gouttiere).toBeAttached()
    await expect(gouttiere).toBeHidden()
  })

  test("« Convertir en tableau de données » crée le tableau sous la page, puis met sa référence à la place du tableau simple", async ({ page }) => {
    await blocs(page).nth(3).hover()
    await page.getByRole("button", { name: /^Actions sur ce bloc — Dès la signature/ }).click()
    await expect(page.getByRole("menuitem", { name: "Dupliquer" })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: "Convertir en tableau de données" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    const tableau = documentDe(page).locator("[data-bloc=simple_table]").first()
    await tableau.scrollIntoViewIfNeeded()
    await tableau.hover({ position: { x: 4, y: 4 } })
    await page.getByRole("button", { name: /^Actions sur ce bloc/ }).click()
    await page.getByRole("menuitem", { name: "Convertir en tableau de données" }).click()
    await expect.poll(() => page.evaluate(() => window.banc.blocs[14]), POLL).toMatchObject({ type: "reference", data: { path: "rh/accueil/deroule" } })
    const lots = await page.evaluate(() => window.banc.tableaux)
    expect(lots).toHaveLength(1)
    expect(lots[0]).toMatchObject({ table: "rh/accueil/deroule", converted_from: "rh/accueil", create: { title: "Déroulé" } })
    expect(lots[0].rows).toHaveLength(5)
  })

  test("pendant un conflit, la poignée du bloc n'ouvre pas de menu, et un geste de groupe est refusé, et le dit", async ({ page }) => {
    await ouvrirUnConflit(page)
    await blocs(page).nth(3).hover()
    await page.getByRole("button", { name: /^Actions sur ce bloc — Dès la signature/ }).click()
    await page.waitForTimeout(300)
    await expect(page.getByRole("menu")).toHaveCount(0)
    // Deux blocs pris au clavier, puis Suppr : rien ne part, la phrase de l'éditeur actuel le dit.
    const avant = await blocs(page).count()
    await placer(page, 0)
    await page.keyboard.press("Escape")
    await page.keyboard.press("Shift+ArrowDown")
    await page.keyboard.press("Delete")
    await expect(page.getByText("Réglez d'abord le bloc en conflit.")).toBeVisible()
    await expect(blocs(page)).toHaveCount(avant)
    await expect(page.locator(".oto-editeur-bloc-selectionne")).toHaveCount(2)
  })

  test("un bloc en conflit effacé par Retour arrière laisse reparaître la version enregistrée, le dit, et le reste s'enregistre", async ({ page }) => {
    await ouvrirUnConflit(page)
    const avant = await blocs(page).count()
    await placer(page, 3)
    await page.keyboard.press("Backspace")
    await expect(page.getByLabel("Votre texte, non enregistré")).toHaveCount(0)
    await expect(page.getByText("Ce bloc a été modifié pendant que vous le supprimiez : il est gardé.")).toBeVisible()
    await expect(blocs(page)).toHaveCount(avant)
    await expect(blocs(page).nth(2)).toContainText("Ma version.")
    await expect(blocs(page).nth(3)).toContainText("relu par l'assistant")
    // La page s'enregistre de nouveau : le bloc fusionné, puis une frappe ailleurs.
    await expect.poll(() => page.evaluate(() => window.banc.blocs[2].text), POLL).toContain("Ma version.")
    await placer(page, 0, "fin")
    await page.keyboard.insertText(" Et la suite.")
    await expect.poll(() => page.evaluate(() => window.banc.blocs[0].text), POLL).toContain("Et la suite.")
  })

  test("la phrase d'un bloc gardé s'efface après dix secondes", async ({ page }) => {
    // Dix secondes d'attente voulue : la limite de 30 s ne laisse pas assez au chargement sur une machine lente.
    test.slow()
    await ouvrirUnConflit(page)
    await placer(page, 3)
    await page.keyboard.press("Backspace")
    const phrase = page.getByText("Ce bloc a été modifié pendant que vous le supprimiez : il est gardé.")
    await expect(phrase).toBeVisible()
    await expect(phrase).toHaveCount(0, { timeout: 15_000 })
  })

  test("« Annuler » après une suppression enregistrée : le bloc revenu n'est écrit qu'une fois, même quand on écrit ailleurs", async ({ page }) => {
    const nombre = await page.evaluate(() => window.banc.blocs.length)
    await placer(page, 3)
    await page.keyboard.press("Escape")
    await page.keyboard.press("Delete")
    await expect.poll(() => page.evaluate(() => window.banc.blocs.length), POLL).toBe(nombre - 1)
    await page.keyboard.press("ControlOrMeta+z")
    await expect.poll(() => page.evaluate(() => window.banc.blocs.length), POLL).toBe(nombre)
    const revenu = await page.evaluate(() => window.banc.blocs[3].id)
    for (const texte of [" Une suite.", " Et la fin."]) {
      await placer(page, 0, "fin")
      await page.keyboard.insertText(texte)
      await expect.poll(() => page.evaluate(() => window.banc.blocs[0].text), POLL).toContain(texte.trim())
    }
    expect(await page.evaluate(() => window.banc.blocs[3].id)).toBe(revenu)
    expect(await page.evaluate(() => window.banc.journal.flatMap((une) => une.ops.map((op) => op.op)).filter((op) => op === "insert_after" || op === "delete_block"))).toEqual(["insert_after", "delete_block"])
  })

  test("le panneau d'un conflit montre le texte du document pendant la frappe, sans attendre la pause", async ({ page }) => {
    await ouvrirUnConflit(page)
    await placer(page, 3, "fin")
    // D'une seule tâche : le texte du panneau est lu avant que l'attente de 1 200 ms ne le rattrape.
    const lu = await page.evaluate(async () => {
      const editeur = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
      const image = () => new Promise((suite) => requestAnimationFrame(suite))
      // La première frappe dit l'attente à l'éditeur, qui se redessine ; la seconde ne change que le texte.
      editeur.commands.insertContent(" Une")
      await image()
      editeur.commands.insertContent(" suite.")
      await image()
      return [...globalThis.document.querySelectorAll("textarea")].map((champ) => champ.value)
    })
    expect(lu[0]).toMatch(/Ma version\. Une suite\.$/)
  })

  test("Tab sur la poignée d'une liste sort du bloc ; d'un autre bloc, entre dans son texte ; Maj+Tab du texte revient à la poignée", async ({ page, browserName }) => {
    await blocs(page).nth(5).hover()
    await page.mouse.move(0, 0)
    const poignee = page.getByRole("button", { name: /^Actions sur ce bloc — Un ordinateur portable/ })
    await poignee.focus()
    await page.keyboard.press("Tab")
    // Le bloc suivant, nommé par ses premiers mots (`premiersMots`) : « Ce que prépare le manager ».
    await expect(page.getByRole("button", { name: "Ajouter un bloc après — Ce que prépare le", exact: true })).toBeFocused()
    await page.keyboard.press("Tab")
    await expect(page.getByRole("button", { name: "Actions sur ce bloc — Ce que prépare le", exact: true })).toBeFocused()
    await page.keyboard.press("Tab")
    await expect.poll(() => curseur(page)).toEqual({ rang: 6, focus: true })
    // WebKit ne met pas un bouton dans la tabulation par défaut : Maj+Tab y saute la gouttière.
    if (browserName === "webkit") return
    await placer(page, 3)
    await page.keyboard.press("Shift+Tab")
    await expect(page.getByRole("button", { name: /^Actions sur ce bloc — Dès la signature/ })).toBeFocused()
  })

  test("tout le texte d'un bloc sélectionné ouvre le menu de sa poignée, le focus laissé au texte", async ({ page }) => {
    await placer(page, 3, "tout")
    const menu = page.getByRole("menu")
    await expect(menu).toBeVisible()
    await expect(menu.getByRole("menuitem", { name: "Monter" })).toBeVisible()
    expect(await curseur(page)).toEqual({ rang: 3, focus: true })
    // Une autre sélection le referme ; une partie du texte ne l'ouvre pas.
    await page.keyboard.press("ArrowRight")
    await expect(menu).toHaveCount(0)
    await page.keyboard.press("Shift+ArrowLeft")
    await page.waitForTimeout(300)
    await expect(menu).toHaveCount(0)
  })

  test("un geste sur plus de 1 000 blocs est refusé, et le dit", async ({ page }) => {
    await page.evaluate(() => {
      const editeur = (globalThis.document.querySelector(".oto-editeur-riche-texte") as HTMLElement & { editor: Editor }).editor
      editeur.commands.insertContentAt(editeur.state.doc.content.size, Array.from({ length: 1_001 }, () => ({ type: "paragraph" })))
    })
    const avant = await blocs(page).count()
    expect(avant).toBeGreaterThan(1_000)
    await placer(page, 0)
    await page.keyboard.press("Escape")
    await page.keyboard.press("ControlOrMeta+a")
    await expect(page.locator(".oto-editeur-bloc-selectionne")).toHaveCount(avant)
    await page.keyboard.press("Delete")
    await expect(page.getByText(/^Un geste prend 1\s000 blocs au plus : sélectionnez-en moins\.$/)).toBeVisible()
    await expect(blocs(page)).toHaveCount(avant)
    expect(await page.evaluate(() => window.banc.journal.some((une) => une.ops.some((op) => op.op === "delete_block")))).toBe(false)
  })

  test("une sélection de blocs se dit dans une région vivante et sur la poignée, et la zone des blocs, nommée, porte un anneau", async ({ page }) => {
    const zone = page.getByRole("group", { name: "Blocs de la page" })
    await expect(zone).toBeVisible()
    expect(await zone.evaluate((element) => getComputedStyle(element).boxShadow)).toBe("none")
    await placer(page, 0)
    await page.keyboard.press("Escape")
    await page.keyboard.press("Shift+ArrowDown")
    await expect(page.getByRole("status").filter({ hasText: "2 blocs sélectionnés" })).toBeAttached()
    const nommee = page.getByRole("group", { name: "2 blocs sélectionnés" })
    await expect(nommee).toBeVisible()
    expect(await nommee.evaluate((element) => getComputedStyle(element).boxShadow)).toMatch(/2px/)
    await blocs(page).nth(0).hover()
    await expect(page.getByRole("button", { name: /^Actions sur ce bloc — Cette page décrit/ })).toHaveAccessibleDescription("Bloc sélectionné")
    await blocs(page).nth(3).hover()
    await expect(page.getByRole("button", { name: /^Actions sur ce bloc — Dès la signature/ })).toHaveAccessibleDescription("")
  })

  test("un titre replié se glisse d'un tenant avec sa section, qui reste repliée", async ({ page }) => {
    await page.getByRole("button", { name: "Replier la section — Ce que prépare l'IT" }).click()
    await expect(blocs(page).nth(5)).toBeHidden()
    await blocs(page).nth(4).hover()
    const cible = await blocs(page).nth(2).boundingBox()
    if (!cible) throw new Error("bloc introuvable")
    await glisser(page, /^Actions sur ce bloc — Ce que prépare l'IT/, cible.y + 3)
    await expect.poll(() => stockes(page, 2, 5), POLL).toEqual(["Ce que prépare l'IT", "list", "Avant l'arrivée"])
    await expect(blocs(page).nth(2)).toHaveAttribute("data-replie", "")
    await expect(blocs(page).nth(3)).toBeHidden()
  })

  test("un bloc lâché sous un titre replié se pose après sa section, pas entre le titre et elle", async ({ page }) => {
    await page.getByRole("button", { name: "Replier la section — Ce que prépare l'IT" }).click()
    await expect(blocs(page).nth(5)).toBeHidden()
    const titre = await blocs(page).nth(4).boundingBox()
    if (!titre) throw new Error("titre introuvable")
    await blocs(page).nth(3).hover()
    await glisser(page, /^Actions sur ce bloc — Dès la signature/, titre.y + titre.height * 0.8)
    // Avant le bloc montré suivant, comme dans l'éditeur actuel (`cibleSous`) : le bloc entre à la fin de la section repliée.
    await expect.poll(() => stockes(page, 2, 6), POLL).toEqual(["Avant l'arrivée", "Ce que prépare l'IT", "list", "Dès la signature, le"])
  })
})

test.describe("au doigt", () => {
  // Firefox n'émule pas un appareil sans survol (`isMobile`) : la condition se lit avant la création du contexte.
  test.skip(({ browserName }) => browserName === "firefox", "Firefox n'émule pas un appareil sans survol.")
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 412, height: 860 } })

  // Recette de JB (19/12/2026) : les gestes de chaque bloc tiennent dans un seul bouton, qui ouvre leur menu ; les deux
  // boutons côte à côte sortaient de l'écran (`recette.spec.ts` mesure qu'ils ne recouvrent rien).
  test("les gestes de chaque bloc restent montrés, sans survol, comme dans l'éditeur actuel", async ({ page }) => {
    await page.goto("/")
    await expect(documentDe(page)).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole("button", { name: /^Actions du bloc — Cette page décrit/ })).toBeVisible()
    await expect(page.getByRole("button", { name: /^Actions du bloc — Toute question/ })).toBeVisible()
    await expect(page.getByRole("button", { name: /^Actions du bloc — Dès la signature/ })).toBeVisible()
    expect(await page.getByRole("button", { name: /^Actions du bloc/ }).count()).toBeGreaterThan(20)
  })
})
