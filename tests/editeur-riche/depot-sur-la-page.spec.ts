// Un fichier lâché hors d'un bloc (`depot-sur-la-page.ts`), dans les deux éditeurs : la marge, l'espace entre deux blocs,
// le titre, le bas du texte. L'événement est construit dans la page, sous un vrai pointeur (`elementFromPoint`).
import { expect, test, type Page } from "@playwright/test"

const EDITEURS = [
  { nom: "actuel", adresse: "/?editeur=actuel", blocs: "[data-cle]", lieux: ["marge", "entre", "titre", "bas"] },
  // Entre deux blocs, l'éditeur riche reçoit lui-même le fichier (`presse-papiers.ts`).
  { nom: "riche", adresse: "/", blocs: ".oto-editeur-riche-texte > *", lieux: ["marge", "titre", "bas"] },
] as const

type Lieu = "marge" | "entre" | "titre" | "bas"

/** Survole puis lâche un PDF à `lieu` ; rend ce que le navigateur en a vu, et l'`id` du bloc attendu juste avant. */
const lacher = (page: Page, blocs: string, lieu: Lieu) =>
  page.evaluate(
    ([blocs, lieu]) => {
      const montres = Array.from(document.querySelectorAll(blocs)).filter((bloc) => bloc.getBoundingClientRect().height > 0)
      const [deuxieme, troisieme, dernier] = [montres[1], montres[2], montres[montres.length - 1]]
      if (lieu === "bas") dernier.scrollIntoView({ block: "center" })
      const [b, c, d] = [deuxieme, troisieme, dernier].map((bloc) => bloc.getBoundingClientRect())
      const page = (document.querySelector("main") as HTMLElement).getBoundingClientRect()
      const titre = (document.querySelector("h1") as HTMLElement).getBoundingClientRect()
      const [x, y] = {
        marge: [page.left + 6, b.top + 10],
        entre: [b.left + 200, (b.bottom + c.top) / 2],
        titre: [titre.left + 20, titre.top + 10],
        bas: [page.left + 6, d.bottom - 2],
      }[lieu]
      const cible = document.elementFromPoint(x, y) as Element
      const transfert = new DataTransfer()
      transfert.items.add(new File(["%PDF-1.4 essai"], "depose-ici.pdf", { type: "application/pdf" }))
      const envoyer = (nom: string) => {
        const evenement = new DragEvent(nom, { bubbles: true, cancelable: true, clientX: x, clientY: y })
        Object.defineProperty(evenement, "dataTransfer", { value: transfert })
        cible.dispatchEvent(evenement)
        return evenement.defaultPrevented
      }
      const survol = envoyer("dragover")
      const montre = document.querySelector("[data-depot]") !== null
      return { survol, montre, lache: envoyer("drop"), reste: document.querySelector("[data-depot]") !== null }
    },
    [blocs, lieu] as const,
  )

const rangDuFichier = (page: Page) => page.evaluate(() => window.banc.blocs.findIndex((bloc) => bloc.data.name === "depose-ici.pdf"))

for (const { nom, adresse, blocs, lieux } of EDITEURS) {
  for (const lieu of lieux) {
    test(`éditeur ${nom} : un fichier lâché hors d'un bloc se joint (${lieu})`, async ({ page }) => {
      await page.goto(adresse)
      await expect(page.locator(blocs).nth(3)).toBeVisible({ timeout: 30_000 })
      const nombre = await page.evaluate(() => window.banc.blocs.length)
      expect(await lacher(page, blocs, lieu)).toEqual({ survol: true, montre: true, lache: true, reste: false })
      const attendu = { marge: 2, entre: 2, titre: 1, bas: nombre }[lieu]
      await expect.poll(() => rangDuFichier(page), { timeout: 10_000 }).toBe(attendu)
    })
  }
}
