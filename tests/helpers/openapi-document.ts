// Un document OpenAPI 3 fictif, celui d'un outil de commandes, pour l'écran « Connecteur personnalisé » : deux lectures,
// une écriture sans exemple, une suppression, un formulaire que le format ne sait pas dire. Une copie neuve à chaque appel.
export function ordersDocument() {
  return {
    openapi: "3.0.3",
    info: { title: "Orders", version: "2.1" },
    servers: [{ url: "https://orders.exemple.test/api" }],
    security: [{ key: [] }],
    components: {
      securitySchemes: { key: { type: "apiKey", in: "header", name: "X-Orders-Key" } },
      schemas: {
        Line: { type: "object", required: ["product", "quantity"], properties: { product: { type: "string" }, quantity: { type: "integer", minimum: 0, exclusiveMinimum: true } } },
      },
    },
    paths: {
      "/orders": {
        get: { operationId: "listOrders", summary: "Lists the orders.", parameters: [{ name: "page", in: "query", schema: { type: "integer" } }] },
        post: {
          operationId: "createOrder",
          summary: "Creates an order.",
          requestBody: {
            content: { "application/json": { schema: { type: "object", required: ["customer", "lines"], properties: { customer: { type: "string" }, lines: { type: "array", minItems: 1, items: { $ref: "#/components/schemas/Line" } } } } } },
          },
        },
      },
      "/orders/{id}": {
        get: { operationId: "getOrder", summary: "Shows an order.", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }] },
        delete: { operationId: "deleteOrder", summary: "Deletes an order.", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }] },
      },
      "/files": { post: { operationId: "sendFile", requestBody: { content: { "multipart/form-data": { schema: { type: "object" } } } } } },
    },
  }
}
