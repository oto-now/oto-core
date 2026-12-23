// La définition d'un connecteur privé des tests (`connecteurs-prives.md`) : l'ERP fictif d'une organisation, joint par
// une clé d'API en en-tête, une lecture et une écriture sensible. Une copie neuve à chaque appel : un test la change à
// son gré. Adresse dans un domaine réservé aux tests ; sa résolution est remplacée par la suite qui l'emploie.

/** L'espace servi de l'ERP fictif. */
export const ERP = "custom_erp"

/** La définition de l'ERP fictif ; `namespace` : la même sous un autre espace, pour un test qui pose son propre état. */
export function erpDefinition(namespace: string = ERP) {
  return {
    connector: {
      name: namespace,
      label: "ERP",
      namespace,
      version: "1.0.0",
      api_version: "v1",
      base_url: "https://erp.exemple.test/api",
      auth: { kind: "api_key", in: "header", name: "X-Erp-Key", key: "token" },
      credential: [{ name: "token", label: "API key", secret: true }],
      modes: ["byo_user", "byo_org"],
      errors: [
        {
          status: 401,
          code: "unauthorized",
          retryable: false,
          marks_account: "credential_rejected",
          message: "The ERP refuses the key of this account: it must be set again.",
        },
      ],
    },
    functions: [
      {
        name: "search_produits",
        class: "read",
        description: "Products of the catalogue whose name contains the text searched.",
        input: { type: "object", additionalProperties: false, required: ["q"], properties: { q: { type: "string", minLength: 1 } } },
        examples: [{ title: "Chairs", input: { q: "chaise" } }],
        call: { method: "GET", path: "/produits", query: { q: "q" } },
        output: { items: "data" },
      },
      {
        name: "create_commande",
        class: "sensitive",
        effect: "send",
        description: "Create an order of a customer, with its lines.",
        input: {
          type: "object",
          additionalProperties: false,
          required: ["client", "lignes"],
          properties: {
            client: { type: "string", minLength: 1 },
            lignes: {
              type: "array",
              minItems: 1,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["produit", "quantite"],
                properties: { produit: { type: "string", minLength: 1 }, quantite: { type: "integer", minimum: 1 } },
              },
            },
          },
        },
        examples: [{ title: "Two chairs", input: { client: "cl_1", lignes: [{ produit: "pr_1", quantite: 2 }] } }],
        confirm: { summary: "Create an order for {client}." },
        call: { method: "POST", path: "/commandes", body: { client: "client", lignes: "lignes" } },
      },
    ],
  }
}

/** Les adresses de l'ERP fictif quand chacun y connecte son compte, une par rôle (`binding.ts`). */
export const ERP_OAUTH = {
  authorize: "https://login.exemple.test/authorize",
  token: "https://auth.exemple.test/token",
  api: "https://erp.exemple.test/api",
  identity: "https://id.exemple.test/me",
} as const

/** La liaison de `erpConsentDefinition()`. */
export const ERP_BINDING = "oauth2_user token=https://auth.exemple.test authorize=https://login.exemple.test api=https://erp.exemple.test identity=https://id.exemple.test"

/**
 * Le même ERP, où chacun connecte son compte (`oauth2_user`) : un jeton de rafraîchissement qui tourne, une ressource en
 * forme d'adresse, et qui a consenti lu à une adresse. `auth`, `connector` : ce qu'un test y change.
 */
export function erpConsentDefinition(changed: { auth?: Record<string, unknown>; connector?: Record<string, unknown> } = {}, namespace: string = ERP) {
  const erp = erpDefinition(namespace)
  // Sans champ : le schéma de la lib refuse `credential` à un consentement.
  const connector: Partial<typeof erp.connector> = { ...erp.connector }
  delete connector.credential
  return {
    ...erp,
    connector: {
      ...connector,
      auth: {
        kind: "oauth2_user",
        authorize_url: ERP_OAUTH.authorize,
        token_url: ERP_OAUTH.token,
        client_auth: "body",
        scopes: ["openid", "produits.read"],
        pkce: "S256",
        refresh: "refresh_token",
        rotates: true,
        resource: ERP_OAUTH.api,
        identity: { url: ERP_OAUTH.identity, path: "email", scopes: ["openid"] },
        ...changed.auth,
      } as Record<string, unknown>,
      modes: ["byo_user"],
      ...changed.connector,
    },
  }
}
