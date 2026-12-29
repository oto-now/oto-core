import { describe, expect, it } from "vitest"
import { internationalNumber } from "../../packages/plateforme/server/connectors/phone-number"

// Le même numéro sous toutes ses écritures internationales ; rien n'est deviné de ce qui n'en est pas sûrement un.

describe("internationalNumber", () => {
  it.each(["+33612345678", "+33 6 12 34 56 78", "0033612345678", "00 33 6 12 34 56 78", "+33-6-12-34-56-78", "+33.6.12.34.56.78", "(+33) 612345678", "+33\u00a06\u202f12345678", "\u202a+33612345678\u202c", " +33‑612345678 "])(
    "should read %j as one number",
    (text) => expect(internationalNumber(text)).toBe("33612345678"),
  )

  it.each([
    ["a national number, whose country is not guessed", "06 12 34 56 78"],
    ["digits without a prefix", "33612345678"],
    ["a zero that some countries dial and others do not", "+33 (0)6 12 34 56 78"],
    ["a country code that starts with 0", "+0612345678"],
    ["too few digits", "+331234"],
    ["too many digits", "+3361234567890123"],
    ["two numbers", "+33612345678 +33612345679"],
    ["an extension", "+33612345678 x12"],
    ["an opaque id", "abc-0033612345678"],
    ["the id of a conversation", "33612345678@chat.example.net"],
    ["nothing", ""],
  ])("should leave alone %s", (_, text) => expect(internationalNumber(text)).toBeNull())
})
