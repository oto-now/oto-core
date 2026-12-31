// Toute migration ajoutée est postérieure à la dernière déjà en place : deux branches fusionnées dans un ordre autre que
// celui de leurs horodatages laisseraient une migration rangée avant une autre, peut-être déjà appliquée chez un hôte.
//
// Usage (job `build` de `ci.yml`) :
//   node scripts/ci/migrations-posterieures.mjs --ref <fusion> --base <fusion>^1       (pull request)
//   node scripts/ci/migrations-posterieures.mjs --ref <commit poussé> --base <before>  (push)
// Pull request : `<fusion>^1` est la branche visée telle que la fusion la trouve (`version-publiable.mjs` dit pourquoi pas
// `pull_request.base.sha`) ; une branche `release/**` se compare ainsi à elle-même.
// Push : l'état de la branche avant lui. Ce second contrôle rattrape deux pull requests vertes fusionnées l'une après
// l'autre : la seconde a été contrôlée sans la migration de la première, et rien ne la rejoue. Il vient après la fusion :
// il la signale, il ne l'empêche pas.
//
// Les noms de fichiers des deux états se comparent : une migration renommée compte comme ajoutée, et la dernière migration
// de la base compte même si le changement la retire (le fichier réuni d'une version est postérieur à ses parties).
// Code 1 sur un refus ou une base introuvable (premier push d'une branche, historique tronqué), 2 sur un mauvais usage.
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { git, MIGRATIONS } from "./version-publiable.mjs"

const horodatage = (nom) => nom.slice(0, 14)

/** Les migrations d'un commit, dans l'ordre de leurs noms. */
const migrationsA = (depot, commit) =>
  git(depot, ["ls-tree", "-z", "--name-only", `${commit}:${MIGRATIONS}`]).split("\0").filter((nom) => nom.endsWith(".sql")).sort()

/**
 * Les migrations que `ref` ajoute à `base`, et celles qui ne sont pas postérieures à la dernière de `base`.
 * @param {string} depot
 * @param {{ ref: string, base: string }} options
 */
export function controler(depot, { ref, base }) {
  try {
    git(depot, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`])
  } catch (cause) {
    throw new Error(`base introuvable (${base}) : premier push de la branche ou historique tronqué, l'ordre des migrations n'est pas contrôlé`, { cause })
  }
  const enPlace = new Set(migrationsA(depot, base))
  const derniere = [...enPlace].at(-1)
  if (!derniere) throw new Error(`aucune migration dans ${MIGRATIONS} sur la base (${base}) : l'ordre des migrations n'est pas contrôlé`)
  const ajoutees = migrationsA(depot, ref).filter((nom) => !enPlace.has(nom))
  return { derniere, ajoutees, refusees: ajoutees.filter((nom) => horodatage(nom) <= horodatage(derniere)) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { ref: { type: "string" }, base: { type: "string" } } })
  if (!values.ref || !values.base) {
    console.error("usage: migrations-posterieures.mjs --ref <commit> --base <commit>")
    process.exit(2)
  }
  try {
    const { derniere, ajoutees, refusees } = controler(process.cwd(), values)
    for (const nom of refusees) {
      console.error(`${MIGRATIONS}/${nom} : pas postérieure à ${derniere}, dernière migration déjà en place ; lui donner un horodatage neuf`)
    }
    if (refusees.length) process.exit(1)
    console.log(`${ajoutees.length} migration(s) ajoutée(s), après ${derniere}`)
  } catch (erreur) {
    console.error(erreur.message)
    process.exit(1)
  }
}
