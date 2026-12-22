// @vitest-environment node
// La liaison d'un secret d'un connecteur privé (`binding.ts`) et l'état d'un compte sous la version servie
// (`account-outdated.ts`), en fonctions pures : une clé et un consentement ne se confondent jamais, une bascule périme les
// comptes de l'autre mode dans les deux sens, et un retour à la version d'avant les rend bons sans rien écrire.
import { describe, expect, it } from "vitest"
import { effectiveStatus, outdatedOf } from "../../packages/plateforme/server/connectors/account-outdated"
import { boundAddresses, consentBinding, isConsentBinding } from "../../packages/plateforme/server/private-connectors/binding"

const KEY = "https://erp.exemple.test"
const OTHER_KEY = "https://erp2.exemple.test"
const CONSENT = consentBinding({ token: "https://auth.exemple.test", authorize: "https://login.exemple.test", api: KEY })
const OTHER_CONSENT = consentBinding({ token: "https://auth.exemple.test", authorize: "https://autre.exemple.test", api: KEY })

describe("the binding of a secret", () => {
  it("should read back each address with its role, and those of a key without one", () => {
    expect(CONSENT).toBe("oauth2_user token=https://auth.exemple.test authorize=https://login.exemple.test api=https://erp.exemple.test")
    expect(boundAddresses(CONSENT)).toEqual([
      { role: "token", origin: "https://auth.exemple.test" },
      { role: "authorize", origin: "https://login.exemple.test" },
      { role: "api", origin: KEY },
    ])
    expect(boundAddresses(`${KEY} ${OTHER_KEY}`)).toEqual([
      { role: null, origin: KEY },
      { role: null, origin: OTHER_KEY },
    ])
    expect([isConsentBinding(CONSENT), isConsentBinding(KEY), isConsentBinding("")]).toEqual([true, false, false])
  })
})

describe("outdatedOf and effectiveStatus", () => {
  it("should tell a change of mode from a change of address, in both directions, and never outdate an account of the instance", () => {
    const of = (kept: string | null, served: string | null) => outdatedOf({ secret_origin: kept }, served)
    expect([of(KEY, null), of(null, null)]).toEqual([null, null])
    expect([of(KEY, KEY), of(CONSENT, CONSENT)]).toEqual([null, null])
    expect([of(KEY, CONSENT), of(CONSENT, KEY)]).toEqual(["mode", "mode"])
    expect([of(OTHER_KEY, KEY), of(OTHER_CONSENT, CONSENT)]).toEqual(["origin", "origin"])
    // Jamais rempli : périmé sous un consentement, qui seul écrit la liaison ; en attente de sa clé sinon.
    expect([of(null, CONSENT), of(null, KEY)]).toEqual(["mode", null])
  })

  it("should put aside an account of the other mode or a consent given elsewhere, keep a key of another address and a disabled account as they are", () => {
    const status = (kept: string | null, served: string, own = "active") => {
      const { status: effective, statusReason } = effectiveStatus({ secret_origin: kept, status: own, status_reason: null }, served)
      return [effective, statusReason]
    }
    expect(status(KEY, CONSENT)).toEqual(["error", "the connector now connects by each person's own sign-in, no longer by a key"])
    expect(status(CONSENT, KEY)).toEqual(["error", "the connector now takes a key, no longer a person's sign-in"])
    expect(status(OTHER_CONSENT, CONSENT)).toEqual(["error", "the addresses of the connector changed since"])
    expect(status(OTHER_KEY, KEY)).toEqual(["active", null])
    expect(status(KEY, CONSENT, "disabled")).toEqual(["disabled", null])
    expect(status(KEY, KEY)).toEqual(["active", null])
  })
})
