### Hosts
- UI: the Connectors screen lets the platform team create a private connector from an OpenAPI document, import a new version of it and restore a past one. To show it, pass `personnalises: await platformPrivateConnectors(db, identity)` in the data of `EcranConnecteurs`; without it, nothing changes.
- Server: new `platformPrivateConnectors(db, identity)`: the private connectors of the organisation for the platform team, `null` for anyone else.
- API: new routes under `admin/private-connectors` (`proposal`, `check`, `save`, `<namespace>`, `<namespace>/restore-check`, `<namespace>/restore`), all reserved to the platform team.
- Schemas: new types of these routes (`PrivateConnectorProposal`, `PrivateConnectorDraft`, `PrivateConnectorVerdict`, `PrivateConnectorWritten`, `PrivateConnectorSheet`, `PrivateConnectorSummary`).
