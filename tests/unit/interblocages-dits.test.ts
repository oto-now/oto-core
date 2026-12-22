// Un interblocage (`40P01`) traduit en `conflict` avec `details.reason: "deadlock"` : une course à rejouer, jamais un
// nom ni une adresse pris. Les lecteurs de `conflict` qui y lisaient « déjà pris » s'en gardent : le retour d'un
// consentement ou d'un branchement hébergé (`reason=deadlock`, dit à l'écran Connecteurs), l'import d'une page (aucune
// adresse suivante essayée). Le formulaire d'inscription et la création dans le rail : leurs tests de composant.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PlatformError, type Identity } from "@otomata_tech/oto_platform/server"
import { connectorConsentRoutes } from "../../packages/plateforme/api/connector-consent"
import type { ResourceRoutes } from "../../packages/plateforme/api/handler"
import { hostedLinkRoutes } from "../../packages/plateforme/api/hosted-link"
import { completeConnectorConsent } from "../../packages/plateforme/server/connectors/consent"
import { linkHostedAccount } from "../../packages/plateforme/server/connectors/hosted-link"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { echecDuConsentement } from "../../packages/plateforme/ui/admin/connecteurs/ecran-connecteurs"
import { importerUnePage } from "../../packages/plateforme/ui/coque/envoi-d-import"

vi.mock("../../packages/plateforme/server/connectors/consent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/connectors/consent")>()),
  completeConnectorConsent: vi.fn(),
}))

vi.mock("../../packages/plateforme/server/connectors/hosted-link", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/connectors/hosted-link")>()),
  linkHostedAccount: vi.fn(),
}))

const ORIGIN = "https://acme.test"
const deadlock = () => new PlatformError("conflict", "Another change ran at the same time. Nothing was saved: retry.", { reason: "deadlock" })

/** Le retour du navigateur sur `GET <ressource>/callback` : la query de l'adresse où la route le renvoie. */
async function retour(routes: ResourceRoutes, ressource: string): Promise<Record<string, string>> {
  // La première : l'adresse de retour sans clé, celle des connecteurs de l'instance.
  const route = [routes.GET].flat()[0]
  if (!route) throw new Error(`${ressource}: a GET route expected`)
  const request = new Request(`${ORIGIN}/api/platform/${ressource}/callback?request=r`)
  const context = { db: {} as PlatformDb, identity: {} as Identity, request, params: ["callback"], body: undefined, origin: ORIGIN, linkOrigin: ORIGIN }
  const result = await (route as { handle: (context: unknown) => Promise<{ redirect?: string }> }).handle(context)
  return Object.fromEntries(new URL(result.redirect ?? "").searchParams)
}

describe("the return of a consent or a hosted link on a deadlock", () => {
  beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => undefined))
  afterEach(() => vi.restoreAllMocks())

  it("should send reason=deadlock, never the code a taken name is told by", async () => {
    vi.mocked(completeConnectorConsent).mockRejectedValueOnce(deadlock()).mockRejectedValueOnce(new PlatformError("conflict", "Label taken."))
    expect(await retour(connectorConsentRoutes, "connector-consent")).toEqual({ consent: "failed", reason: "deadlock" })
    expect(await retour(connectorConsentRoutes, "connector-consent")).toEqual({ consent: "failed", reason: "conflict" })
    // Un connecteur privé ou son application changés entre le départ et le retour : leur raison, jamais « nom pris ».
    for (const reason of ["application_missing", "application_stale", "application_changed", "definition_changed"]) {
      vi.mocked(completeConnectorConsent).mockRejectedValueOnce(new PlatformError("conflict", "Changed.", { reason }))
      expect(await retour(connectorConsentRoutes, "connector-consent")).toEqual({ consent: "failed", reason })
    }
    vi.mocked(completeConnectorConsent).mockRejectedValueOnce(new PlatformError("forbidden", "Limit.", { reason: "limit" }))
    expect(await retour(connectorConsentRoutes, "connector-consent")).toEqual({ consent: "failed", reason: "forbidden" })

    vi.mocked(linkHostedAccount)
      .mockRejectedValueOnce(deadlock())
      .mockRejectedValueOnce(new PlatformError("conflict", "Ambiguous.", { refusal: "ambiguous_candidates" }))
    expect(await retour(hostedLinkRoutes, "hosted-link")).toEqual({ hosted: "failed", reason: "deadlock" })
    expect(await retour(hostedLinkRoutes, "hosted-link")).toEqual({ hosted: "failed", reason: "ambiguous_candidates" })
  })

  it("should say it on the Connectors screen as a retry, never as a taken name", () => {
    expect(echecDuConsentement("deadlock")).toBe("Une autre modification a eu lieu au même moment ; rien n'a été rangé. Recommencez.")
    expect(echecDuConsentement("conflict")).toBe("Un autre connecteur de l'organisation porte déjà ce nom.")
  })
})

describe("the import of a page on a deadlock", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("should give the refusal back at the first address, without trying the next one", async () => {
    const chemins: string[] = []
    const interblocage = { code: "conflict", message: "Another change ran at the same time. Nothing was saved: retry.", details: { reason: "deadlock" } }
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        chemins.push((JSON.parse(String(init?.body)) as { path: string }).path)
        return new Response(JSON.stringify({ error: interblocage }), { status: 409, headers: { "content-type": "application/json" } })
      }),
    )
    const issue = await importerUnePage({ nom: "note.md", texte: "# Note\n\nUn paragraphe." }, ["ventes/note", "ventes/note_2"])
    expect(issue).toEqual({ refus: { code: "conflict", raison: "deadlock", statut: 409, details: { reason: "deadlock" } } })
    expect(chemins).toEqual(["ventes/note"])
  })
})
