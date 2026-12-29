// Le port par lequel l'hôte branche les comptes qu'un tiers héberge (`connecteurs-et-comptes.md` § Comptes rattachés). Type seul,
// lu par la déclaration, par le branchement et par l'hôte qui l'écrit.

/**
 * Le port du branchement hébergé d'un connecteur à `accountIdentity`, que l'hôte fournit à `registerConnectors`
 * (`hostedLinks`) : le paquet n'appelle le tiers que par lui. L'hôte le construit avec sa clé ; aucun champ de l'hôte ni
 * aucun secret n'y passe par le paquet. `createLink` : l'adresse du lien d'authentification hébergée du tiers, pour
 * une demande (`requestId`), à créer ou à reconnecter (`linkedId`, contrôlé par le paquet), revenant à `returnUrl`
 * (construite par le paquet) avant `expiresAt`. `listAccounts` : les comptes de la clé chez le tiers, toutes pages, du
 * bon fournisseur seulement, `createdAt` en ISO 8601 ou `null`. `probe` : la session d'un compte, vivante (avec le nom
 * de son titulaire), morte ou indisponible. Une méthode qui lève vaut `upstream_error`.
 */
export interface HostedLinkProvider {
  createLink(input: {
    requestId: string
    kind: "create" | "reconnect"
    linkedId?: string
    returnUrl: string
    expiresAt: Date
  }): Promise<{ url: string }>
  listAccounts(): Promise<Array<{ id: string; createdAt: string | null }>>
  probe(id: string): Promise<{ state: "alive"; label: string } | { state: "dead" } | { state: "unavailable" }>
}
