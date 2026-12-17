// @vitest-environment node
// L'ordre de la résolution du nom d'un connecteur privé (`connecteurs-prives.md` § Espace servi et clé,
// `privateConnectorKey`), sur des cas qu'une base de test ne pose pas : un espace qui a la forme d'une clé, et un nom que
// sert l'API de l'hôte. La résolution sur une vraie base, le cloisonnement entre organisations et la collision avec un
// connecteur de l'instance sont dans `tests/integration/connecteurs-prives-exposition.test.ts`.
import { describe, expect, it } from "vitest"
import { declaredVersion, privateConnectorKey, type ServedPrivateConnector } from "../../packages/plateforme/server/private-connectors/served"
import { ERP, erpDefinition } from "../helpers/private-connectors"

const KEY = "custom_0a1b2c3d"
const OTHER_KEY = "custom_11112222"

/** La version servie de l'ERP fictif sous `key` et `namespace`, qui doit se déclarer. */
function served(key: string, namespace: string): ServedPrivateConnector {
  const declared = declaredVersion({ id: `00000000-0000-4000-8000-0000${key.slice(-8)}`, name: key, namespace, version: 1 }, erpDefinition(namespace))
  if (!declared) throw new Error("the version does not declare")
  return declared
}

describe("privateConnectorKey", () => {
  it("should keep the exact key first, and never translate a name that another source serves", () => {
    const erp = served(KEY, ERP)
    // Un autre connecteur de l'organisation dont l'espace a la forme de la clé du premier.
    const shaped = served(OTHER_KEY, KEY)
    const host = (name: string) => name === ERP
    const none = () => false
    expect([
      privateConnectorKey([shaped, erp], KEY, none),
      privateConnectorKey([shaped], KEY, none),
      privateConnectorKey([erp], ERP, host),
      privateConnectorKey([erp], KEY, host),
      privateConnectorKey([erp], ERP, none),
    ]).toEqual([KEY, OTHER_KEY, ERP, KEY, KEY])
  })
})
