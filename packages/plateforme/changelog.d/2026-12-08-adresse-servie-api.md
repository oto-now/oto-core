### Hosts
- API: the `host` option of `createPlatformHandler` (a `ServedHost`) now also applies to `/api/platform/*` and `GET /f/<id>`, as it did to the MCP and the OAuth discovery: the organisation is read at the served address, membership still checked; `null` answers 404 `unknown_org`. Mutations still require an `Origin` equal to the called address; links sent outside the request (the invitation email) start from the served address.
- API: `handlePlateforme` accepts `servedHost` (a `ServedHost`), the same function a Next host passes to `handleMcpPost`; without it, nothing changes.
