// Le rendu d'un écran en Server Component, comme Next le fait pour la page d'un hôte : le code est construit sous la
// condition `react-server` (React serveur, sans état ni gestionnaire), chaque module `"use client"` devient une
// référence client dont seules les props sont sérialisées, puis le moteur Flight de Next (`react-server-dom-webpack`)
// rend l'arbre. Le rendu de Testing Library, au navigateur, ne voit pas ce qu'il refuse : une fonction posée sur un
// élément du DOM ou passée à un îlot client, un hook appelé hors d'un îlot. Outillage de test : jamais importé par le paquet.
import { execFile } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { promisify } from "node:util"

const RACINE = path.resolve(__dirname, "../..")
const SPAWN_TIMEOUT = 60_000

// esbuild n'est pas une dépendance du dépôt : c'est celui de Vite, que la racine déclare ; ses types, réduits à ce qui sert.
type Charge = { contents: string; loader: "js" | "tsx"; resolveDir?: string } | undefined
type Plugin = {
  name: string
  setup: (build: {
    onLoad: (filtre: { filter: RegExp; namespace?: string }, charger: (args: { path: string }) => Charge) => void
    onResolve: (filtre: { filter: RegExp }, resoudre: () => { path: string; namespace: string }) => void
  }) => void
}
const requireDeVite = createRequire(createRequire(path.join(RACINE, "package.json")).resolve("vite/package.json"))
const esbuild = requireDeVite("esbuild") as { build: (options: Record<string, unknown> & { plugins: Plugin[] }) => Promise<unknown> }

/** Un module `"use client"` du dépôt, réduit à ses exports, chacun une référence client comme Next les pose. */
const referencesClient: Plugin = {
  name: "references-client",
  setup(build) {
    build.onLoad({ filter: /\.[jt]sx?$/ }, (args) => {
      if (args.path.includes("node_modules")) return undefined
      const source = readFileSync(args.path, "utf8")
      if (!/^\s*["']use client["']/.test(source)) return undefined
      const noms = [...source.matchAll(/^export\s+(?:async\s+)?(?:function|const|class)\s+(\w+)/gm)].map((trouve) => trouve[1])
      const references = noms.map(
        (nom) => `export const ${nom} = registerClientReference(() => { throw new Error("client") }, ${JSON.stringify(args.path)}, ${JSON.stringify(nom)})`,
      )
      return { contents: [`import { registerClientReference } from "react-server-dom-webpack/server"`, ...references].join("\n"), loader: "js" }
    })
  },
}

// Le programme rendu dans un processus à part : l'arbre (`export default` du module de l'appelant), rendu par Flight ;
// chaque erreur que React lève est relevée, et le flux servi en entier.
const PROGRAMME = `
import { Writable } from "node:stream"
import { renderToPipeableStream } from "react-server-dom-webpack/server"
import arbre from "@@arbre"
const manifeste = new Proxy({}, { get: (_, id) => ({ id: String(id), chunks: [], name: "*" }) })
const erreurs = []
let flux = ""
await new Promise((fini) => {
  const { pipe } = renderToPipeableStream(arbre, manifeste, { onError: (erreur) => { erreurs.push(String(erreur?.message ?? erreur).split("\\n")[0]) } })
  pipe(new Writable({ write(morceau, _, suite) { flux += morceau; suite() }, final(suite) { fini(); suite() } }))
})
process.stdout.write(JSON.stringify({ erreurs, flux }))
`

export type RenduServeur = {
  /** Les erreurs levées pendant le rendu : en production, Next les remplace par « An error occurred in the Server Components render ». */
  erreurs: string[]
  /** Le flux Flight servi au navigateur. */
  flux: string
}

/**
 * Rend en Server Component l'élément exporté par défaut de `module` (source TSX, chemins relatifs à `tests/helpers/`).
 * Un module par appel : la construction et le processus coûtent une à deux secondes.
 */
export async function rendreEnServerComponent(module: string): Promise<RenduServeur> {
  const dossier = mkdtempSync(path.join(tmpdir(), "rendu-rsc-"))
  try {
    const sortie = path.join(dossier, "rendu.mjs")
    await esbuild.build({
      stdin: { contents: PROGRAMME, resolveDir: __dirname, loader: "js" },
      bundle: true,
      platform: "node",
      format: "esm",
      outfile: sortie,
      conditions: ["react-server"],
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"development"' },
      // Le moteur Flight de Next, celui qui rend la page d'un hôte ; l'arbre, le module de l'appelant.
      alias: { "react-server-dom-webpack/server": "next/dist/compiled/react-server-dom-webpack/server.node.js" },
      plugins: [
        referencesClient,
        {
          name: "arbre",
          setup(build) {
            build.onResolve({ filter: /^@@arbre$/ }, () => ({ path: "arbre", namespace: "arbre" }))
            build.onLoad({ filter: /.*/, namespace: "arbre" }, () => ({ contents: module, loader: "tsx", resolveDir: __dirname }))
          },
        },
      ],
      // Le module CommonJS de Next appelle `require` : le module ES construit le lui rend.
      banner: { js: 'import { createRequire as __creerRequire } from "node:module"; const require = __creerRequire(import.meta.url);' },
      logLevel: "silent",
    })
    writeFileSync(path.join(dossier, "package.json"), '{ "type": "module" }')
    const { stdout } = await promisify(execFile)(process.execPath, [sortie], { cwd: RACINE, encoding: "utf8", timeout: SPAWN_TIMEOUT, maxBuffer: 16 * 1024 * 1024 })
    return JSON.parse(stdout) as RenduServeur
  } finally {
    rmSync(dossier, { recursive: true, force: true })
  }
}
