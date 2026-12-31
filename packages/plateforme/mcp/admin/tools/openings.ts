// Opérations d'`admin_connector` sur l'ouverture d'un connecteur à une organisation
// (`application-oauth-d-une-organisation.md` § Conception) : ce qui s'y ouvre et par quelle application on s'y connecte,
// ouvrir, refermer. Le droit se décide dans le service (`opening-changes.ts`), réservé à l'équipe plateforme ; son refus est
// rendu tel quel. Sans ce module, l'équipe n'ouvrirait un connecteur qu'à la main en base. Des nombres de comptes, jamais
// leur nom.
import * as z from "zod/v4"
import { orgSlugSchema } from "../../../schemas"
import { checkedOpening, closeConnector, listOpenings, OPENING_FORBIDDEN, openConnector, openingImpact, requireStaff, type OpeningImpact, type OpeningView } from "../../../server/connectors/opening-changes"
import { revokeClosed, type ClosedGrants } from "../../../server/connectors/closed-grants"
import { isClosedToCaller, requireRevocable } from "../../../server/connectors/staff-closed"
import { isOnOpening, type Opening } from "../../../server/connectors/openings"
import { listLines, nothingWas, targetOf, type AdminOutput, type OpCall, type OpTable } from "../ops"

const AFTER = ["admin_connector openings"]

/** « through the OAuth application of the organisation, for acme.com ». */
const throughText = ({ application, domains }: Opening) =>
  application === "org" ? `through the organisation's own OAuth application, for ${domains.join(", ")}` : "through the OAuth application of this application"

const accountsText = ({ accounts, authorizations }: OpeningImpact) =>
  `${accounts} connected ${accounts === 1 ? "account" : "accounts"} (${authorizations} live ${authorizations === 1 ? "authorization" : "authorizations"} at the provider)`

function openingLine({ connector, label, onOpening, opening, application }: OpeningView): string {
  const state = opening ? `open, ${throughText(opening)}` : onOpening ? "closed: it does not exist for this organisation" : "open to everyone, through the OAuth application of this application"
  const said = application === null || application === "ready" ? "" : ` · its application is ${application}: an administrator of the organisation must register it`
  return `- ${connector} (${label}) · ${state}${said}`
}

async function openings(call: OpCall): Promise<AdminOutput> {
  const identity = targetOf(call)
  const views = await listOpenings(call.deps.db, identity)
  const text = views.length === 0 ? "No connector of this application opens organisation by organisation." : listLines(views, openingLine).join("\n")
  return { text, data: { openings: views }, target: "openings", nextActions: views.length === 0 ? [] : ["admin_connector open_connector"] }
}

async function open(call: OpCall): Promise<AdminOutput> {
  const { db } = call.deps
  const identity = targetOf(call)
  const org = identity.org.slug
  const { connector, application, domains } = call.input
  const input = { connector, application, ...(typeof domains === "string" ? { domains: domains.split(/[\s,]+/).filter(Boolean) } : {}) }
  const asked = checkedOpening(identity, input)
  const target = `opening:${asked.connector}`
  if (call.input.confirm !== true) {
    const impact = await openingImpact(db, identity, asked.connector)
    const through = throughText({ application: asked.application, domains: asked.domains ?? [] })
    const kept = impact.accounts === 0 ? "" : ` ${accountsText(impact)} keep the application that connected them until each person connects again.`
    const text = `About to open ${asked.connector} to ${org}, ${through}.${kept}`
    return { text: [text, nothingWas("opened")].join("\n"), data: { opening: { connector: asked.connector, application: asked.application, domains: asked.domains }, impact }, target, nextActions: [] }
  }
  const opening = await openConnector(db, identity, input)
  return { text: `${asked.connector} is open to ${org}, ${throughText(opening)}.`, data: { opening: { connector: asked.connector, ...opening } }, target, nextActions: AFTER }
}

/** « 2 authorizations withdrawn at the provider », ce qui reste compris. */
function revokedText({ revoked, kept, left }: ClosedGrants): string {
  const others = kept === 0 ? "" : ` ${kept} disconnected here, their authorization kept by another account.`
  const remaining = left === 0 ? "" : ` ${left} not confirmed by the provider: they keep their tokens, run close_connector with revoke again.`
  return ` ${revoked} ${revoked === 1 ? "authorization" : "authorizations"} withdrawn at the provider.${others}${remaining}`
}

/** Ce qu'une fermeture change : un connecteur ouvert à tous ne se ferme pas, il revient à l'application de l'hôte. */
const closingText = (connector: string, org: string) =>
  isOnOpening(connector) ? `close ${connector} to ${org}: it stops at once for everyone there` : `end the opening of ${connector} to ${org}: people connect again through the OAuth application of this application`

async function close(call: OpCall): Promise<AdminOutput> {
  const { db } = call.deps
  const identity = targetOf(call)
  const org = identity.org.slug
  const connector = String(call.input.connector)
  const revoke = call.input.revoke === true
  const target = `opening:${connector}`
  requireStaff(identity)
  // Avant de refermer : un geste refusé ne se fait pas à moitié.
  if (revoke) requireRevocable(identity, connector)
  if (call.input.confirm !== true) {
    const impact = await openingImpact(db, identity, connector, { closing: true })
    const fate = revoke ? "are withdrawn at the provider and must be connected again" : `keep their tokens; opening it again gives them back. ${isClosedToCaller(identity, connector) ? "Withdrawing them at the provider is not open to the platform team: each person disconnects their own account" : "To withdraw them at the provider too, add revoke: true"}`
    const text = `About to ${closingText(connector, org)}. ${accountsText(impact)} ${fate}.`
    return { text: [text, nothingWas("closed")].join("\n"), data: { connector, impact }, target, nextActions: [] }
  }
  const closed = await closeConnector(db, identity, { connector })
  const said = closed ? `${connector} is closed to ${org}; its accounts are kept.` : `${connector} was not open to ${org}; nothing changed.`
  if (!revoke) return { text: said, target, nextActions: AFTER }
  // Déjà refermé : le geste se relance pour ce que le tiers n'a pas confirmé.
  const authorizations = await revokeClosed(db, identity, connector)
  return { text: said + revokedText(authorizations), data: { connector, authorizations }, target, nextActions: AFTER }
}

const connector = z.string().trim().min(1).max(40)
const forbidden = `forbidden: ${OPENING_FORBIDDEN}`
const notOpenable = "not_found: <connector> is not a connector that opens organisation by organisation in this application."

export const OPENING_OPS: OpTable = {
  openings: {
    schema: z.object({ org: orgSlugSchema }),
    org: "target",
    twoStep: false,
    summary: "Lists the connectors that open organisation by organisation: open or closed, through whose OAuth application, for which domains, and whether the organisation's own application is registered.",
    example: { org: "acme" },
    refusals: [forbidden],
    run: openings,
  },
  open_connector: {
    schema: z.object({ org: orgSlugSchema, connector, application: z.enum(["host", "org"]), domains: z.string().max(5_000).optional(), confirm: z.boolean().optional() }),
    org: "target",
    twoStep: true,
    summary:
      "Opens a connector to the organisation, or changes the OAuth application people connect through: host (this application's) or org (the organisation's own, registered by its administrator, with the domains of its people). Accounts already connected keep the application that connected them.",
    example: { org: "acme", connector: "gmail", application: "org", domains: "acme.com" },
    refusals: [forbidden, notOpenable],
    run: open,
  },
  close_connector: {
    schema: z.object({ org: orgSlugSchema, connector, revoke: z.boolean().optional(), confirm: z.boolean().optional() }),
    org: "target",
    twoStep: true,
    summary: "Closes a connector to the organisation: it no longer exists there. Its accounts and tokens are kept, and opening it again gives them back; with revoke, their authorizations are withdrawn at the provider, except for a connector whose accounts are closed to the platform team.",
    example: { org: "acme", connector: "gmail" },
    refusals: [forbidden, notOpenable, "forbidden: with revoke, the accounts of <connector> are closed to the platform team."],
    run: close,
  },
}
