// Face server : services, seule porte d'écriture vers la base.
export {
  ACCESS_LEVELS,
  ACCOUNT_LEVELS,
  accountLevel,
  describeOwner,
  isOrgAdmin,
  nodeLevel,
  nodeOwner,
  requireAccountLevel,
  requireNodeLevel,
  reservedTo,
  treeAccess,
  unknownPath,
} from "./access"
export type { AccessAction, AccessLevel, AccountLevel, NodeAction, NodeOwner, OwnRule, Owner, TreeAccess } from "./access"
export { cellStatus } from "./cell"
export type { CellStatus } from "./cell"
export { createAnonPlatformDb, createPlatformDb, PlatformConfigError, PLATFORM_SCHEMA } from "./db"
export type { PlatformDb } from "./db"
// E01-S10 : l'appelant vérifié que l'hôte passe à `createPlatformDb`, et son nom tiré de la session.
export { callerName } from "./sql"
export type { Caller } from "./sql"
export type { Database } from "./database"
export { fromDatabaseError, HTTP_STATUS, isPlatformError, PLATFORM_ERROR_CODES, PlatformError } from "./errors"
export type { PlatformErrorCode } from "./errors"
export { FLAGS, isEnabled, listFlags, setFlag } from "./flags"
// E12-S02 (ADR-022) : les capacités d'une organisation, dont l'hôte enregistre la source ; l'état pour les écrans.
export { orgLimitsView, orgUsage, registerOrgLimits } from "./limits"
export { readOpenEntry, setOpenEntry } from "./open-entry"
// Le second facteur qu'une organisation exige (`second-facteur-exige.md`) : la preuve vient de l'hôte, l'écran aussi.
export { readSecondFactor, setSecondFactor } from "./second-factor"
export type { SecondFactorView } from "./second-factor"
export { checkStaffSecondFactor, isSecondFactorRefusal } from "./second-factor-refusal"
// Les données servies aux assistants (`pseudonymisation.md` § Les quatre primitives) : le contenu des fichiers joints
// servi ou retenu, par l'hôte.
export { registerDataPolicy } from "./data-policy"
export { registerSensitiveEntities } from "./pseudonym/declaration"
export type { SensitiveEntity, SensitiveKind, SensitiveOptions, SensitiveOrg, SensitiveValues } from "./pseudonym/declaration"
export type { EntityFields } from "./pseudonym/outputs"
export { invalidateSensitiveEntities, pseudonymize } from "./pseudonym/service"
export type { DataPolicy, FileContentsPolicy } from "./data-policy"
// Les lecteurs de fichiers (`lecture-des-fichiers.md` § Le registre des lecteurs) : l'hôte inscrit les siens, qui ouvrent
// au dépôt les types qu'ils lisent ; les bornes communes, que son lecteur tient (décompression).
export { defineReader, registerReaders } from "./files/readers/registry"
export { READER_LIMITS, ReaderStatusError } from "./files/readers/types"
export type { Reader, ReaderDocument, ReaderInput, ReaderPart, ReaderStatus, ReaderStatusCode, ReaderType } from "./files/readers/types"
export type { OrgLimitsSource, OrgUsage } from "./limits"
export {
  identityInOrg,
  normalizeHost,
  orgContact,
  rawRequestHost,
  requestHost,
  servedHost,
  type ServedHost,
  servedOrg,
  type ServedOrg,
  type OrgChoice,
  type OrgKey,
  type OrgLinks,
  type OrgLinkBase,
  linkAddress,
  requestOrigin,
  resolveIdentity,
  resolveOrg,
  trustedRequestOrigin,
} from "./identity"
export type { Identity, IdentityOrg, IdentityTeam, MemberProfile, TrustedOriginOptions } from "./identity"
export { acceptInvitations, invitationOptions, inviteMember, listInvitations, revokeInvitation } from "./invitations"
export type { InvitationOptions } from "./invitations"
export { brandSettings, defaultTheme, readBrand, updateBrand } from "./brand"
export type { Brand, BrandSettings } from "./brand"
export { listPrompts } from "./prompts"
export type { ProcedurePrompt } from "./prompts"
export { CONSENT_PATH, consentDecision, consentPath, consentRequest } from "./oauth"
export { allowPlatformAccess, listMembers, listPlatformAccess, removeMember, revokePlatformAccess, updateMember } from "./members"
export { addTeamMember, createTeam, deleteTeam, listTeams, removeTeamMember, teamSlug, updateTeam } from "./teams"
export { folderTeamImpact, teamFromFolder } from "./team-from-folder"
export { offersTeamFromFolder } from "./team-from-folder-setting"
export { listNodeRules, listRuledNodes, removeRule, setNodeRule } from "./rules"
export { setNodesRules } from "./rule-sets"
export { nodeRulesImpact } from "./rule-sets-impact"
export { connectAddress, lastConnections } from "./connect"
export type { ConnectAddress, LastConnection } from "./connect"
export { closestExisting, findNode, findNodeById, parentPath, ROOT_PATH } from "./nodes/lookup"
export type { NodeRow, NodeTarget } from "./nodes/lookup"
export { loadBlocks } from "./nodes/store"
export { loadNode, readNode } from "./nodes/read"
export { writeNode } from "./nodes/write"
export type { WriteOrigin } from "./nodes/write"
export { publishNode } from "./nodes/publish"
export type { PublishResult } from "./nodes/publish"
export { visibleTree } from "./nodes/tree"
export { describeNodesForScreen } from "./nodes/node-descriptions"
export { parseMarkdown } from "./nodes/markdown-parse"
export { displayRefs, positionBetween, resolveBlockRef, sectionSizes } from "./nodes/document"
export type { DocBlock } from "./nodes/document"
export { applyOps } from "./nodes/ops"
export { diffBlocks, planDraftWrites } from "./nodes/diff"
export { extractLinks } from "./nodes/links"
export type { ExtractedLink, NotLink } from "./nodes/links"
export { cutPages, decodeCursor, encodeCursor } from "./nodes/read-format"
export { getConversation, listConversations } from "./journal-read"
// E05-S12 (lot B) : les activités de l'accueil (le journal par gestes) et ses procédures utiles.
export { listActivities } from "./activities"
export { usefulProcedures } from "./context/blocks/procedures"
// 1.4.13 : la carte « Reprendre » de l'accueil, et la vue d'une page que l'hôte enregistre.
export { homeContents } from "./home-contents"
// Le bloc « Commentaires » de l'accueil : les fils ouverts destinés à la personne.
export { homeComments } from "./comments/followed"
export { listComments } from "./comments/threads"
export { NODE_FAVORITES_MAX, setNodeFavorite } from "./node-favorites"
export { recordNodeView } from "./node-views"
export { describeTeamDeletion } from "./teams"
export type { TeamDeletion } from "./teams"
export { setTeamMemberRole } from "./teams"
export { requireStaff, resolveAdminOrg } from "./admin/context"
export type { StaffCaller } from "./admin/context"
export { createOrg, getOrg, listOrgOverviews, listOrgs, updateOrg } from "./admin/orgs"
export { addAdmin } from "./admin/first-admin"
export type { AdminNamed, AdminSeat, FirstAdminPlan } from "./admin/first-admin"
export type { AdminOrg, FirstAdminOutcome, OrgChange, OrgDraft, OrgOverview, OrgSheet } from "./admin/orgs"
// La supervision de la plateforme (N9) : toutes les organisations, à l'équipe plateforme seule, sans accès daté ;
// leurs types (`SupervisedOrg`…) sortent par `schemas`, que lit aussi l'écran.
export { listPlatformOrgs, readPlatformOrg } from "./admin/supervision"
export type { OrgCreationHook } from "./admin/org-creation"
// E12-S01 (ADR-023) : l'inscription libre, que l'hôte active par l'option `signup` de `handlePlateforme`.
export { signUp } from "./admin/signup"
// Les organisations de la personne, pour la bascule du menu de l'entreprise (décision du 2026-10-01).
export { listMyOrganisations, listOrganisationsOfPerson } from "./organisations"
export type { SignupOptions, SignupResult } from "./admin/signup"
export { addHost, removeHost } from "./admin/hosts"
export { grantAccess, revokeAccess } from "./admin/grants"
export { moveNode } from "./nodes/move"
export { movedNotice } from "./nodes/lookup"
export { resolveTargets } from "./nodes/link-resolution"
export type { LinkTarget, TargetResolution } from "./nodes/link-resolution"
export type { LinkView } from "./nodes/link-lines"
export { contextReference, resolveReferences } from "./nodes/references"
export type { ResolvedReference } from "./nodes/references"
export { checkProcedure, listProcedures } from "./procedures"
export { checkProcedureBlocks } from "./procedures-check"
export { previewContext } from "./context"
export type { BlockReport } from "./context/engine"
// E08-S09 : l'usage et les retours (`isOrgAdmin` est déjà exporté plus haut, E01-S07c).
export { usageSummary } from "./usage"
export { listFeedback } from "./feedback"
// E05-S13 (AC-9) : les retours à l'équipe plateforme seule, règle lue par la page et le layout de l'hôte.
export { handlesFeedback } from "./feedback"
// Tableau de bord (E08-S03) : services de connecteurs d'E04-S01, qui lui laissait ces exports, impact
// d'une désactivation et comptes de l'organisation ; les comptes personnels de qui regarde, pour l'écran ouvert aux membres.
export type { ActivationGesture } from "./connectors/activations"
export { activateConnector, activateConnectorGesture, deactivateConnector, deactivationImpact, deactivationImpacts, listConnectorsForOrg } from "./connectors/activations"
// L'activation demandée par `oto-platform connectors activate`, que l'hôte réexporte du module qui déclare ses connecteurs.
export { activatingConnector } from "./connectors/operator-activation"
export { disableAccount, enableAccount, updateAccount } from "./connectors/account-changes"
export { createAccount, listOrgAccounts, listOwnAccounts } from "./connectors/accounts"
export { deleteAccount, departedAccountsView, listDepartedAccounts } from "./connectors/departed-accounts"
export { listUnsharedAccounts } from "./connectors/unshared-accounts"
export { disconnectAccount, withdrawAuthorization } from "./connectors/disconnect"
// Ce qui révoque avant une suppression d'opérateur (`/operator`), hors de toute requête.
export { revokingAuthorizations } from "./connectors/doomed-grants"
export { accountOwnerChoices } from "./connectors/creation-right"
// Les sièges désignés d'un connecteur à clé de l'hôte (`host_seats_max`) : les lister, désigner une personne, retirer sa
// désignation, ce qui désactive ses comptes du connecteur et rend les identifiants à supprimer chez le tiers ; les
// ramener au plafond depuis le serveur de l'hôte, sans personne connectée (`syncHostSeats`), et en voir l'effet avant
// (`previewHostSeats`) ; les compter pour les facturer (`hostSeatsUsage`) et vider la file des identifiants libérés
// (`pendingHostedReleases`, `settleHostedRelease`), de même sans personne ; les lire pour l'écran Connecteurs, chaque
// connecteur à plafond, pour tout membre (`orgConnectorSeats`).
export {
  assignConnectorSeat,
  hostSeatsUsage,
  listConnectorSeats,
  orgConnectorSeats,
  pendingHostedReleases,
  previewHostSeats,
  removeConnectorSeat,
  settleHostedRelease,
  syncHostSeats,
} from "./connectors/seats"
// Le secret et les réglages d'un compte réel, posés par qui le gère (écran Connecteurs, outillage), jamais rendus ; le
// formulaire de chaque connecteur déclaré, que l'écran Connecteurs reçoit de sa page.
export { connectorAccountForms, orgConnectorAccountForms, setAccountSecret } from "./connectors/account-secret"
// Moteur des connecteurs décrits : l'hôte déclare les connecteurs qu'il utilise, partagés ou propres, au montage de ses
// routes ; la sonde d'un compte, pour qui le gère.
export { registerConnectors } from "./connectors/declaration"
export type { ConnectorOptions } from "./connectors/declaration"
export type { ServerOnlyOption } from "./connectors/server-only"
export type { FilePicker, FilePickersOption } from "./connectors/file-picker"
export type {
  ConnectorAccountIdentity,
  ConnectorAsyncJob,
  ConnectorCostSettle,
  ConnectorCostUnit,
  ConnectorCostUnitWorst,
  ConnectorCostWeights,
  ConnectorDefinition,
  ConnectorFunctionCost,
  ConnectorFunctionDefinition,
  ConnectorProbeBalance,
  HostCredentialContext,
  HostCredentialReader,
  OAuthApplication,
} from "./connectors/definition"
export type { HostedLinkProvider } from "./connectors/hosted-link-provider"
export type { ConnectorRunner } from "./connectors/host-runner"
// Le consentement d'une personne à un connecteur `oauth2_user` : son départ pour la personne connectée (l'adresse
// d'autorisation où l'envoyer), et l'adresse de retour à déclarer chez le tiers, servie par la porte du paquet.
export { startConnectorConsent } from "./connectors/consent"
export { CONNECTOR_CONSENT_CALLBACK_PATH, connectorConsentRedirectUri } from "./connectors/consent-return"
// L'application OAuth que l'hôte fournit à un connecteur privé (`privateOauthApplications` de `registerConnectors`).
export type { PrivateApplication } from "./catalog/connector-source"
// L'application OAuth d'un connecteur privé `oauth2_user`, qu'un administrateur de l'organisation enregistre, remplace ou
// retire à l'écran Connecteurs, et ce que cet écran en montre, jamais le secret.
export { removeConnectorApplication, setConnectorApplication } from "./private-connectors/application"
export { orgConnectorApplications } from "./private-connectors/application-view"
// Les connecteurs privés de l'organisation que l'équipe plateforme crée et versionne à l'écran Connecteurs ; `null` pour
// toute autre personne, et l'écran ne montre alors rien d'eux.
export { platformPrivateConnectors } from "./private-connectors/screen"
// L'application OAuth qu'une organisation a créée chez un tiers pour ses connecteurs partagés (`orgApplications` de
// `registerConnectors`), qu'un de ses administrateurs lit, enregistre, remplace ou retire, jamais le secret rendu.
export { unrevokedAuthorizations } from "./connectors/pending-revocations"
export { orgOauthApplications, removeOrgOauthApplication, setOrgOauthApplication } from "./connectors/org-application-admin"
export { connectionStep } from "./connectors/connect-page"
// Ce que montre la page du choix des fichiers d'un connecteur dont l'hôte a donné le sélecteur (`filePickers`) ; ses
// lectures passent par la porte (`connector-files`).
export { filePickerStep } from "./connectors/picked-files"
// Le branchement hébergé d'un compte à un connecteur à `accountIdentity` : son départ pour la personne connectée
// (l'adresse où l'envoyer), et l'adresse de retour que le paquet donne au tiers par le port `hostedLinks`.
// Le texte à accepter avant de brancher un connecteur (`agreement` de `registerConnectors`), les conditions de son service
// (`terms` d'une définition), et l'accord sans rien rebrancher.
export type { Agreement, AgreementCheck, AgreementWords } from "./connectors/agreement-declaration"
export type { ConnectorTerms } from "./connectors/connector-terms"
export type { ConnectorProvider } from "../schemas/connector-provider"
export type { SharingNotice } from "./connectors/sharing-notice"
export type { TranslatedDescription } from "./connectors/translated-description"
export type { HostSendLimits } from "./connectors/send-declaration"
export { listSends } from "./connectors/sends"
// Ce que l'export d'un opérateur lit des comptes hébergés (`/operator`), hors de toute requête.
export { exportedSends } from "./connectors/exported-sends"
export { acceptAgreement } from "./connectors/agreement-acceptance"
export { HOSTED_LINK_CALLBACK_PATH, hostedLinkReturnUrl, startHostedLink } from "./connectors/hosted-link"
// Ce que coûte un appel d'une fonction décrite, en fonctions pures : pire cas, quantité à régler (une unité, ou une
// valeur par unité), relève d'un travail asynchrone ; les unités facturées des fonctions d'un connecteur déclaré, pour
// le barème de l'hôte ; le moteur s'en sert pour le grand livre de la clé de l'hôte (`readUsage`).
export { collectionOf, connectorCostUnits, ConnectorCostError, costOf, costsOf, settledQuantities, settledQuantity } from "./connectors/cost"
export type { ConnectorCollection, ConnectorCostQuantity, ConnectorSettlement } from "./connectors/cost"
// Le grand livre de la clé de l'hôte : les quantités réglées d'un mois d'une organisation et ses réservations en cours,
// pour le serveur de l'hôte, sans personne connectée ; des quantités, jamais un prix.
export { readUsage } from "./connectors/ledger"
export type { UsageHeld, UsageReport, UsageRow } from "./connectors/ledger"
export { probeAccount, probeConnector } from "./connectors/probe"
export type { AccountHealth, ProbedBalance } from "./connectors/probe"
// Une fonction du catalogue lancée par le serveur de l'hôte, sous la personne connectée : contrôles et journal de
// `<p>_call`, `method` `api` au journal.
export { callFunction, HOST_CALL_JOURNAL } from "./function-call"
export type { FunctionCallInput, FunctionCallOptions, FunctionCallResult } from "./function-call"
export type { CallAccount, CallTeam } from "./calls"
// Les travaux en tâche de fond des fonctions longues : l'exécutant, qu'appelle le déclencheur que l'hôte déclare
// (`registerConnectors`, `backgroundRunner: "process"` : un processus à part du serveur web, qui boucle sur lui).
export { runJobs } from "./jobs/runner"
export type { RunJobsOptions, RunJobsReport } from "./jobs/runner"
export type { BackgroundRunner } from "./jobs/trigger"
export { CatalogRegistrationError, defineErpFunction, registerFunctions, registerWidgetViews } from "./catalog/erp"
export type { ErpFunction, ErpFunctionContext } from "./catalog/erp"
// Ce que l'hôte sert à un assistant, en liste fermée : fonctions du paquet, capacités MCP, adresses fournies.
export { registerHostSurface } from "./catalog/surface"
export type { HostSurface, OptionalCapability } from "./catalog/surface-source"
// E07-S03 : la grille, son résumé et la file de revue d'un tableau, la décision de la revue, les blocs
// `reference` rendus en place.
export { tableGridRows, tableGridSummary, tableReviewQueue } from "./tables/screen"
export { decideReview } from "./tables/review"
export { resolveReferencesForScreen } from "./nodes/references-screen"
// E05-S04 : la fiche que la personne écrit (« Ma fiche »).
export { updateProfile } from "./members"
// E05-S11 (lot a) : la page « Profil », la couleur effective d'une personne.
export { readProfile } from "./members"
export { preferredTextSize, preferredTheme } from "./language"
// MCP admin (E08-S06) : propriétaire d'un nœud, journal admin, références et comptes par libellé, règles d'un compte.
export { describeTransfer, transferOwner } from "./admin/nodes"
export type { Transfer, TransferPlan } from "./admin/nodes"
export { listAdminLog } from "./admin/journal"
export type { AdminLogEntry, AdminLogFilters, AdminLogPage } from "./admin/journal"
export { findAccount, resolveRef } from "./admin/context"
export type { ResolvedRef } from "./admin/context"
export { listAccountRules, removeAccountRule, setAccountRule } from "./rules"
export { listAccountShareJournal } from "./account-share-journal"
export type { AccountRulesView } from "./rules"
// E05-S10 (partie e) : ordre des frères, corbeille, duplication, aperçu d'un déplacement, accès général,
// liens d'un nœud ; (partie d, ADR-013) liens publics et leur lecture hors session.
export { placeNode } from "./nodes/order"
export { listTrash, purgeTrash, restoreNode, trashImpact, trashNode, TRASH_DAYS } from "./nodes/trash"
export { duplicateNode } from "./nodes/duplicate"
export { moveImpact } from "./nodes/move-impact"
export { changeSpace, spaceChangeImpact, type SpaceChange } from "./nodes/space-change"
export { setGeneralAccess } from "./general-access"
export { nodeLinks } from "./nodes/node-links"
export { exportNode, type ExportedFile } from "./nodes/export"
export { nodeRevision } from "./nodes/revision"
export { listShares, nodeShare, readPublicNode, revokeShare, shareNode } from "./shares"
// E11-S21 : les données de l'image de partage d'une adresse, lues sans session (organisation, lien public).
export { shareImageData } from "./share-image"
// E10-S02 (lot c) : « Voir » un fichier joint, dans l'organisation et par un lien public (visionneuse de la page de l'hôte).
export { fileView, publicFileView } from "./files/view"
// E10-S02 (lot f, ADR-018) : le formulaire de dépôt d'un ticket (page de l'hôte, AC-f15).
export { uploadForm } from "./uploads"
