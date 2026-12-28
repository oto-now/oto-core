// Le serveur du banc de l'éditeur riche (`pnpm demo:editeur`, specs Playwright de `tests/editeur-riche/`) : Vite sert la
// page du banc, qui monte le vrai éditeur du paquet sur un service simulé en mémoire. Ni base, ni Docker, ni
// authentification. `--host` l'ouvre au réseau local, pour l'essayer au téléphone. Le stockage des fichiers est simulé
// ici, en mémoire du serveur : le dépôt présigné (`PUT /stockage-simule/<id>`) et la lecture d'un fichier (`GET /f/<id>`).
import path from "path"
import tailwindcss from "@tailwindcss/postcss"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"

/** Le stockage simulé : les octets déposés, par identifiant, servis ensuite à leur adresse. */
function stockageSimule(): Plugin {
  const fichiers = new Map<string, { type: string; octets: Buffer }>()
  return {
    name: "stockage-simule",
    configureServer(serveur) {
      serveur.middlewares.use((requete, reponse, suite) => {
        const depot = /^\/stockage-simule\/([\w-]+)$/.exec(requete.url ?? "")
        if (depot && requete.method === "PUT") {
          const morceaux: Buffer[] = []
          requete.on("data", (morceau: Buffer) => morceaux.push(morceau))
          requete.on("end", () => {
            fichiers.set(depot[1], { type: String(requete.headers["content-type"] ?? "application/octet-stream"), octets: Buffer.concat(morceaux) })
            reponse.statusCode = 200
            reponse.end()
          })
          return
        }
        const lu = /^\/f\/([\w-]+)/.exec(requete.url ?? "")
        const fichier = lu ? fichiers.get(lu[1]) : undefined
        if (!fichier) return suite()
        reponse.setHeader("content-type", fichier.type)
        reponse.end(fichier.octets)
      })
    },
  }
}

export default defineConfig({
  root: path.resolve(__dirname, "banc"),
  plugins: [react(), stockageSimule()],
  css: { postcss: { plugins: [tailwindcss()] } },
  server: { port: 5199, strictPort: false },
  // Le paquet lit `process.env` à quelques endroits ; dans le navigateur du banc, il est vide.
  define: { "process.env": {} },
})
