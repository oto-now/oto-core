// Les specs de l'éditeur riche (`testing-strategy.md § Pas de spec de bout en bout`, l'exception de l'éditeur riche) :
// ses gestes en navigateur réel, sur Chromium, Firefox et WebKit, contre le banc (`banc/`), servi par Vite avec le
// service simulé en mémoire. Aucune autre spec : cette configuration ne lit que ce dossier.
import { defineConfig, devices } from "@playwright/test"

const PORT = Number(process.env.PORT_DU_BANC ?? 5198)

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  fullyParallel: true,
  // Trois moteurs sur un même serveur Vite : WebKit, le plus lent, tient sous cette charge avec un délai de 10 s.
  workers: 3,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    // Firefox sans écran sous Linux (la CI) ne voit pas de souris : `(hover: none)` y est vrai, et l'éditeur passe au
    // doigt (gouttière cachée, gestes montrés). Les préférences de Firefox lui donnent le pointeur fin à survol du
    // bureau (fin 2 + survol 4), comme sous Windows et macOS.
    {
      name: "firefox",
      use: { ...devices["Desktop Firefox"], launchOptions: { firefoxUserPrefs: { "ui.primaryPointerCapabilities": 6, "ui.allPointerCapabilities": 6 } } },
    },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: {
    command: `pnpm exec vite --config tests/editeur-riche/vite.config.ts --port ${PORT} --strictPort`,
    cwd: "../..",
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
})
