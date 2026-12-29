// Les fichiers qu'une personne ouvre à l'application dans le sélecteur d'un tiers (`connecteurs-et-comptes.md` § Fichiers
// choisis par la personne) : `GET connector-files?account=&cursor=` rend ceux qu'un de ses comptes ouvre déjà ;
// `POST connector-files/check` relit au serveur ceux qu'elle vient de choisir. Adaptateur mince : `listPickedFiles` et
// `checkPickedFiles` décident. La lecture n'écrit aucune ligne de journal ; le contrôle garde le compte et le nombre
// d'identifiants, jamais les identifiants ni un nom de fichier.
import { pickedFilesCheckSchema } from "../schemas/picked-files"
import { checkPickedFiles, listPickedFiles } from "../server/connectors/picked-files"
import type { ResourceRoutes } from "./handler"

export const connectorFilesRoutes: ResourceRoutes = {
  GET: {
    params: 0,
    async handle({ db, identity, request, origin }) {
      const query = Object.fromEntries(new URL(request.url).searchParams)
      return { status: 200, data: await listPickedFiles(db, identity, query, { origin }) }
    },
  },
  POST: {
    params: 1,
    fixed: { 0: "check" },
    journalArgs({ body }) {
      const parsed = pickedFilesCheckSchema.safeParse(body)
      return parsed.success ? { account: parsed.data.account, ids: parsed.data.ids.length } : {}
    },
    target({ body }) {
      const parsed = pickedFilesCheckSchema.safeParse(body)
      return parsed.success ? parsed.data.account : null
    },
    async handle({ db, identity, body, origin }) {
      return { status: 200, data: await checkPickedFiles(db, identity, body, { origin }) }
    },
  },
}
