// Le rappel de l'hôte avant un partage (`registerConnectors`, `sharingNotices`) : ce que la déclaration admet et refuse.
import { afterEach, describe, expect, it } from "vitest"
import { sharingNoticeOf } from "../../packages/plateforme/server/catalog/connector-source"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { SharingNotice } from "../../packages/plateforme/server/connectors/sharing-notice"
import { asNeverShared, describedConnector, hostedConnector } from "../factories/described-connector"

const TEXT = { fr: "{name} lira tout.", en: "{name} will read everything." }
const NOTICE: SharingNotice = { person: TEXT, group: TEXT }
const declare = (sharingNotices: Record<string, unknown>) =>
  registerConnectors([describedConnector("crm"), asNeverShared(hostedConnector("reseau"))], { sharingNotices: sharingNotices as Record<string, SharingNotice> })
afterEach(() => registerConnectors([]))

describe("registerConnectors, sharingNotices", () => {
  it("should keep the notice of a connector, and none for the others", () => {
    declare({ crm: NOTICE })
    expect([sharingNoticeOf("crm"), sharingNoticeOf("reseau"), sharingNoticeOf("absent")]).toEqual([NOTICE, null, null])
  })

  it.each([
    ["an unknown connector", { absent: NOTICE }, "no connector of this name is declared"],
    ["a connector whose accounts are never shared", { reseau: NOTICE }, "its accounts are never shared"],
    ["a missing group", { crm: { person: TEXT } }, "needs person and group"],
    ["a missing language", { crm: { person: TEXT, group: { fr: TEXT.fr } } }, "each in fr and en"],
    ["a text that does not name who receives the share", { crm: { person: TEXT, group: { ...TEXT, en: "They will read everything." } } }, "{name}"],
    ["a text too long", { crm: { person: { ...TEXT, fr: `{name}${"a".repeat(1_000)}` }, group: TEXT } }, "1 to 1000 characters"],
  ])("should refuse %s, and declare nothing", (_, notices, message) => {
    expect(() => declare(notices)).toThrow(message)
    expect(sharingNoticeOf("crm")).toBeNull()
  })
})
