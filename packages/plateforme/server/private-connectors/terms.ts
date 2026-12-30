// Les conditions du service d'un connecteur privé (`connecteurs-prives.md` § Texte à accepter) : ce que l'enregistrement en
// exige quand l'hôte demande un accord avant tout branchement. Sans ce module, un connecteur neuf montrerait un texte sans
// lien alors que son service a des conditions. Un retour à une version passée n'y est pas soumis : elle a pu précéder la règle.
import { hostAgreement } from "../catalog/connector-source"
import { isJsonObject } from "../json"
import type { PrivateConnectorProblem } from "./validation"

/** Ce que l'accord de l'hôte demande à une définition neuve ; `[]` sans accord déclaré, ou pour un outil ouvert, où rien ne se branche. */
export function agreementProblems(document: unknown): PrivateConnectorProblem[] {
  if (hostAgreement() === null || !isJsonObject(document) || !isJsonObject(document.connector)) return []
  const { auth, label, terms } = document.connector
  if (isJsonObject(auth) && auth.kind === "none") return []
  const out: PrivateConnectorProblem[] = []
  if (typeof label === "string" && /[{}]/.test(label)) {
    out.push({ code: "private_connector_label_braces", path: "connector.label", message: "the label must not contain { or }: it is written in the text each person accepts" })
  }
  if (terms === undefined) {
    out.push({
      code: "private_connector_terms_missing",
      path: "connector.terms",
      message: 'each person accepts a text that links to the terms of the service before connecting: give their address, terms: { url, checked_on: "YYYY-MM-DD" }, or why there is none, terms: { none: "open_data" | "no_terms" | "not_found" }',
    })
  }
  return out
}
