// Le serveur du banc de l'éditeur riche (`pnpm demo:editeur`, specs Playwright de `tests/editeur-riche/`) : Vite sert la
// page du banc, qui monte le vrai éditeur du paquet sur un service simulé en mémoire. Ni base, ni Docker, ni
// authentification. `--host` l'ouvre au réseau local, pour l'essayer au téléphone.
import path from "path"
import tailwindcss from "@tailwindcss/postcss"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  root: path.resolve(__dirname, "banc"),
  plugins: [react()],
  css: { postcss: { plugins: [tailwindcss()] } },
  server: { port: 5199, strictPort: false },
  // Le paquet lit `process.env` à quelques endroits ; dans le navigateur du banc, il est vide.
  define: { "process.env": {} },
})
