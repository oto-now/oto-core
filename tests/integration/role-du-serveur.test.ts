// @vitest-environment node
// Le rôle du serveur, lu sur une vraie base (garde mécanique ; `base-et-portabilite.md` § Port de base ; migration
// `20261019130000`). Une fonction SECURITY DEFINER exécutable par `authenticated` ou `anon`, ou une colonne qui leur est
// accordée en écriture, croit ce que l'appelant lui passe : sur un hôte qui exposerait `platform` (le Data API de
// Supabase), une personne l'affirmerait avec son seul jeton. Ce qui écrit un fait venu d'un tiers ou du serveur est
// réservé à `platform_server`. Les listes fermées ci-dessous font échouer toute fonction ou colonne nouvelle : la
// réserver au rôle du serveur, ou l'ajouter à sa liste en disant pourquoi elle n'écrit aucun fait affirmé. Le droit
// DELETE suit la même garde (migration `20261019140000`) : une table où `authenticated` supprime est un service qui y
// supprime sous la session d'une personne ou du serveur, nommé dans sa liste.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { asCaller, seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData, type SeededOrg, type SeededPerson } from "../helpers/sql"
import { withServerSession } from "../../packages/plateforme/server/sql"

const VERSION = "20261019130000"
const DELETES = "20261019140000"
/** L'écran Connecteurs (`record_account_probe`, libellé et description écrits par le serveur). */
const SCREEN = "20261117220000"
/** L'écran Connecteurs, lot 2 (le code d'un test, son effacement, qui a fermé un connecteur). */
const SCREEN_LOT2 = "20261117220000"
const missing = (await pendingMigrations()).filter((version) => [VERSION, DELETES, SCREEN, SCREEN_LOT2].includes(version))
const pending = missing.length > 0

/**
 * Les fonctions SECURITY DEFINER de `platform` qu'`authenticated` ou `anon` exécutent, chacune avec la raison pour
 * laquelle elle n'écrit aucun fait que l'appelant affirmerait : une lecture, une écriture fondée sur les seuls claims
 * vérifiés, ou un geste que la personne décide elle-même.
 */
const CALLABLE: Record<string, string> = {
  "platform.accept_invitations()": "writes memberships from the verified email of the claims, no argument",
  "platform.account_linked_id(uuid)": "read",
  "platform.account_owner_left(uuid)": "read: whether the account is the personal account of a former member, for the policies of access_rules (20261219033238)",
  "platform.account_secret(uuid)": "read",
  "platform.account_token(uuid)": "read",
  "platform.applied_migrations()": "read",
  "platform.claim_org_admin(uuid)": "a platform team member names themselves, from the verified claims",
  "platform.consume_upload_ticket(uuid,text,boolean)": "anon: consumes the ticket whose token the caller holds, nothing affirmed",
  "platform.connector_consent_origin(text)": "read (anon): the origin a pending consent request retains, by the hash of its state",
  "platform.connector_consent_origin(text,text)": "read (anon): the same, only when the key of the return address is the private connector of the request (20261222165359)",
  "platform.create_org(text,text,text,text[])": "reserved to the platform team, whose decision the arguments are",
  "platform.second_factor_since(uuid)": "read: since when an organisation requires a second factor (20261229101500)",
  "platform.create_org(text,text,text,text[],text)": "the same, with the reason of the access it opens (20261229101500)",
  "platform.may_open_provider(uuid)": "read: may the caller open a connector whose provider the host names in this organisation",
  "platform.my_closed_connectors(uuid)": "read: the connectors closed to the caller in this organisation",
  "platform.open_platform_access(uuid,uuid,text)": "a platform team member who administers the organisation opens 7 days; staff and access read in the base",
  "platform.allow_platform_access(uuid)": "an administrator who is not of the platform team, read in the base, allows it again (20261231133000)",
  "platform.staff_among_members(uuid)": "read: which members of an organisation of the caller are of the platform team (20261229101500)",
  "platform.staff_invite_refused(uuid,text,text)": "read: whether the caller's invitation or promotion of this person is refused",
  "platform.staff_last_admin_refused(uuid,uuid)": "read: whether the caller may not remove or demote this last administrator",
  "platform.staff_seat_refused(uuid,uuid,text)": "read: whether the caller's seat for this person is refused",
  "platform.delete_departed_account(uuid)":
    "the administrator deletes the personal account of a former member (deleteAccount); membership, role and owner read in the base under lock; nothing affirmed",
  "platform.discard_draft(uuid,timestamp with time zone)": "the person's own gesture on a draft",
  "platform.duplicate_subtree(uuid,uuid[],text,text,double precision)":
    "the person's own copy; the descendants copied are those the service decided readable, checked inside the organisation only (access rules: lot 2)",
  "platform.erase_team_trash(uuid,uuid)": "the administrator erases the trashed pages of a team (eraseTrashedNodes, deleteTeam), read in the base; nothing affirmed",
  "platform.hosted_linked_elsewhere(text,text[])": "read",
  "platform.identity_for_caller()": "writes the identity of the verified claims, no argument",
  "platform.invalidate_pseudonyms(uuid)": "advances a generation counter, no value affirmed",
  "platform.hidden_citations(uuid,text)": "read: how many sources of a page the caller reads lead where she does not (20261231140000)",
  "platform.is_org_admin(uuid)": "read",
  "platform.is_staff()": "read",
  "platform.keep_copied_transit_file(uuid,uuid)": "the author keeps her transit file on a node she writes, once its object is copied (keepTransitFile, 20261229101500): the same conditions as keep_transit_file; without the copy she would only lose her own file",
  "platform.keep_transit_file(uuid,uuid)": "the author keeps her transit file on a node she writes (keepTransitFile, 20261021230000): it sets the node and lifts the expiry, nothing else; nothing affirmed",
  "platform.leads_team(uuid)": "read: whether the caller leads the team, for the policy team_members_delete_admin",
  "platform.manages_account(uuid)": "read: whether the caller manages the account, for the policies of access_rules (20261218100938)",
  "platform.may_clean_departed_account(uuid)": "read: whether the caller administers the personal account of a former member, for the policy access_rules_delete_manager (20261218100938)",
  "platform.member_directory(uuid)": "read",
  "platform.member_orgs()": "read",
  "platform.my_hosted_accounts(text)": "read",
  "platform.node_level_for(uuid,extensions.ltree,text,uuid,uuid)": "read",
  "platform.node_owner(uuid)": "read",
  "platform.node_view_counts(uuid,integer,integer)": "read: counts per page the caller reads (homeContents), never who viewed",
  "platform.oauth_pending_resource(text)": "read",
  "platform.open_draft(uuid)": "the person's own gesture on a node",
  "platform.open_entry_admits(uuid)": "read",
  "platform.org_by_host(text)": "read (anon too)",
  "platform.org_by_id(uuid)": "read (anon too)",
  "platform.org_contact(uuid)": "read",
  "platform.org_files_bytes(uuid)": "read",
  "platform.org_usage(uuid)": "read (anon)",
  "platform.platform_access_directory(uuid)": "read",
  "platform.public_file_by_token(uuid,text,uuid)": "read (anon)",
  "platform.public_node_by_token(uuid,text,text)": "read (anon)",
  "platform.publish_node(uuid,integer,jsonb)": "the person's own content",
  "platform.publish_node(uuid,integer,timestamp with time zone,jsonb)": "the person's own content",
  "platform.purge_pending_files(uuid)": "a member purges the uploads pending for more than an hour (purgePendingFiles), delay fixed in the base, ids only; nothing affirmed",
  "platform.purge_trash(uuid)": "a member purges the pages trashed for more than 30 days (purgeTrash), delay fixed in the base; nothing affirmed",
  "platform.route_candidates(uuid,text,text,integer)": "read",
  "platform.search_content(uuid,text,text[],integer)": "read",
  "platform.set_citations(uuid,jsonb,jsonb)": "the person's own gesture on a draft: its sources, among what she reads (20261231140000)",
  "platform.staff_directory()": "read",
  "platform.staff_org_accounts(uuid)": "read (platform team): accounts counted by connector and owner, never a key nor a label",
  "platform.staff_org_members(uuid)": "read (platform team)",
  "platform.staff_org_overview(timestamp with time zone)": "read (platform team): counts only",
  "platform.sweep_node_views(uuid)": "a member sweeps the views older than 90 days (recordNodeView), delay fixed in the base; nothing affirmed",
  "platform.team_from_folder(uuid,uuid,text,text,boolean,uuid[])":
    "the administrator turns a folder of the organisation into a team (teamFromFolder, 20261229133900): role, folder and contents read in the base under lock; the name and the reading kept are their decision, the contents judged only refuse a change; nothing affirmed",
  "platform.update_my_profile(uuid,jsonb)": "the person's own profile",
  "platform.usage_authorship(uuid,timestamp with time zone,uuid[],integer)": "read (administrator)",
  "platform.usage_published_weeks(uuid,timestamp with time zone,uuid[])": "read (administrator)",
  "platform.usage_written(uuid,timestamp with time zone,uuid[])": "read (administrator)",
  "platform.uses_account(uuid)": "read: whether the caller uses the account as a call resolves it, for account_secret, account_token and the policy accounts_update_admin (20261219033238)",
}

/** Les fonctions qui écrivent un fait venu d'un tiers ou du serveur : exécutables par `platform_server` seul. */
const RESERVED: Record<string, string> = {
  "platform.declare_connector(text,text)": "the label the host declares",
  "platform.join_org(uuid,integer)": "the member limit read from the host",
  "platform.set_second_factor(uuid,boolean)": "the second factor of the administrator, read from the token (setSecondFactor)",
  "platform.link_hosted_account(uuid,text,timestamp with time zone,text,integer,boolean)": "the identifier and creation date given by the third party, whether it named the account at the return, and the seat ceiling read from the host",
  "platform.holds_host_seat(uuid,uuid,text,integer)": "the seat ceiling read from the host by the server (startHostedLink, enableAccount)",
  "platform.mark_account(uuid,text)": "the refusal of the third party",
  "platform.mark_files_ready(uuid,uuid[])": "the object read in the storage",
  "platform.record_account_probe(uuid,boolean,text,jsonb)": "the answer of the third party to the probe",
  "platform.record_account_probe(uuid,boolean,text,text,jsonb)": "the answer of the third party to the probe, with the code of its reason",
  "platform.forget_account_probe(uuid)": "the change of the account's key, decided by the server",
  "platform.pseudonym_org(uuid,text,text)": "the salt and the witness of the server's key",
  "platform.purge_transit_files(uuid)": "the transit files of others, which the caller cannot see",
  "platform.purge_transit_objects(uuid)": "the transit files of others, which the caller cannot see",
  "platform.org_slug(uuid)": "an organisation read by its id without a caller, for the host's server (syncHostSeats)",
  "platform.trim_host_seats(uuid,text,integer)": "the ceiling read from the host by the server, applied without a caller (syncHostSeats)",
  "platform.preview_host_seats(uuid,text,integer)": "the ceiling read from the host or projected by its server, previewed without a caller (previewHostSeats)",
  "platform.host_seats_usage(uuid,text)": "the seats of an organisation counted without a caller, for the host's server (hostSeatsUsage)",
  "platform.pending_hosted_releases(text)": "the released ids of every organisation, judged on accounts no caller can all see, for the host's server (pendingHostedReleases)",
  "platform.take_hosted_return(uuid)": "the return of a hosted connection, counted by the server before it calls the third party (linkHostedAccount)",
  "platform.settle_hosted_return(uuid,boolean)": "whether that return was refused for its account, decided by the server (linkHostedAccount)",
  "platform.keep_hosted_account(uuid)": "the reactivation of a linked account, decided by the server (enableAccount, keepConsent)",
  "platform.settle_hosted_release(text,text)": "the deletion at the third party done by the host's server, without a caller (settleHostedRelease)",
  "platform.disconnect_account(uuid)": "the declaration of the connector (accountsNeverShared), which the base does not know: the server alone says that an administrator may disable this account of another member (disableAccount)",
  "platform.release_seat_accounts(uuid,uuid,text)": "the release of ids at the third party, judged on accounts of other organisations the caller cannot see (removeConnectorSeat)",
  "platform.archive_terms_text(text,text,jsonb)": "the text declared by the host, kept as proof",
  "platform.archive_terms_text(text,text,jsonb,text)": "the text declared by the host (agreement) and the digest of its wording, kept as proof",
  "platform.terms_text_matches(text,text,text,text,jsonb)": "whether an archived text is worth the one declared by the host (agreementsDue)",
  "platform.own_terms_agreement(uuid,text,text,text,jsonb)": "the agreement of the caller alone, which the server cannot read in the table (keptAgreement)",
  "platform.attach_terms_agreement(uuid,uuid,boolean,boolean)": "whether a key, a token or a hosted id has just been written, decided by the server (attachAgreement)",
  "platform.account_connected(uuid)": "whether an account holds a secret or a token, whose ciphertexts the caller never reads",
  "platform.record_terms_agreement(uuid,text,text,text[],text,text)": "the agreement judged by the server against the text declared by the host, and the verified address of the person",
  "platform.reserve_send(uuid,uuid,text,text,text[],bigint,bigint,integer,integer)": "the limits declared by the connector and the host",
  "platform.note_send(uuid,text,text)": "the recipient and the message id, sealed by the host",
  "platform.settle_send(uuid,text)": "the outcome read in the answer of the third party",
  "platform.account_disconnection(uuid)": "the ciphertexts of an account and whether another one, in any organisation, holds the same authorization, which the caller must never learn (disconnectAccount)",
  "platform.delete_disconnected_account(uuid)": "the deletion of an account whose authorization the server has just dealt with at the third party (disconnectAccount)",
  "platform.forget_provider_grant(uuid,text)": "the revocation confirmed by the third party, on every account that held the authorization (withdrawAuthorization)",
  // L'application OAuth d'une organisation (`20261231133000`).
  "platform.application_holders(uuid)": "the number of accounts an application still connects, personal ones the administrator cannot see included (setOrgOauthApplication)",
  "platform.opened_accounts(uuid,text,boolean)": "the live authorizations of a connector in an organisation, with their ciphertexts once it is closed, for the platform team (openingImpact)",
  "platform.empty_closed_account(uuid,uuid,text)": "the revocation confirmed by the third party, on an account of a closed connector",
  "platform.due_revocations(integer)": "the authorizations to withdraw of every organisation, in a server session without a person",
  "platform.open_revocation(uuid)": "the sealed token of an authorization to withdraw and whether an account of any organisation still holds it, in a server session without a person",
  "platform.settle_revocation(uuid,boolean)": "the answer of the third party to a withdrawal, in a server session without a person",
  "platform.signup_org(text,text,text,text[])": "the addresses given by the host",
  // Le grand livre de la clé de l'hôte (`20261217105132`) : en session du serveur sans personne seule (42501 sinon).
  "platform.hold_usage(uuid,uuid,uuid,uuid,text,text,text[],numeric[],integer)": "the person, the account and the worst case of a call, decided by the server",
  // La clé du client contournée (`20261217105132`) : la marque de l'appel, décidée par la résolution du compte.
  "platform.hold_usage(uuid,uuid,uuid,uuid,text,text,text[],numeric[],integer,boolean)": "the person, the account, the worst case of a call and whether it bypassed the client's key, decided by the server",
  "platform.settle_usage(uuid,text[],numeric[],text[])": "the quantities read in the answers of the third party",
  "platform.release_usage(uuid)": "the failure of a call before any answer of the third party, seen by the server",
  "platform.sweep_usage()": "the worst case of the reservations whose process fell, settled by the server",
  "platform.read_usage(uuid,date)": "read for the host's server only: the quantities of an organisation, never readable by its members",
  // Les tâches planifiées du paquet sous le rôle du serveur (`20261229193100`) : en session du serveur sans personne seule.
  "platform.purge_retention(integer,integer,integer)": "the retention durations of the host, applied to every organisation by its scheduled task (journal purge)",
  "platform.purge_at_term()": "no parameter: the agreements and the sends whose term the database fixes, in every organisation (journal purge)",
  "platform.purge_erasures()": "no parameter: the lines of the list of erasures, stored outside the database or not, past the 120 days the database fixes (journal purge)",
  // La purge des fichiers en transit (`20270102060700`) : mêmes sessions, chaque condition jugée par la base.
  "platform.transit_purge_rows(uuid[])": "the expired transit files, unconfirmed uploads and traces of every organisation, at the delays the database fixes (transit purge)",
  "platform.transit_purge_queue(timestamp with time zone,uuid,uuid,uuid[])": "read for the scheduled task only: the stored objects left to remove, by id (transit purge)",
  "platform.transit_purge_settle(uuid,timestamp with time zone,boolean,boolean,timestamp with time zone)": "the removal the storage accepted, seen by the scheduled task (transit purge)",
  "platform.transit_purge_orgs(uuid[])": "read for the scheduled task only: the ids of the organisations, whose expired exports no row records (transit purge)",
  "platform.comment_digest_pending()": "read for the scheduled task only: the open comments of every organisation (comments notify)",
  "platform.comment_digest_members(uuid[],uuid[])": "read for the scheduled task only: the address, name and last email of members (comments notify)",
  "platform.comment_digest_readers(uuid[],uuid[])": "read for the scheduled task only: who still reads which page (comments notify)",
  "platform.comment_digest_assistant_reads(uuid[])": "read for the scheduled task only: whose assistant has read which comment (comments notify)",
  "platform.comment_digest_person_reads(uuid[])": "read for the scheduled task only: who marked which comment as read (comments notify)",
  "platform.comment_digest_orgs(uuid[])": "read for the scheduled task only: the name, logo and addresses of organisations (comments notify)",
  "platform.comment_digest_claim(uuid,uuid,timestamp with time zone,timestamp with time zone)": "the hour of the email, decided by the scheduled task",
  "platform.comment_digest_failed(uuid,uuid,timestamp with time zone,timestamp with time zone,text,integer)": "the failure of the relay, seen by the scheduled task",
  "platform.comment_digest_mark(uuid,uuid,uuid[],timestamp with time zone)": "the comments the relay accepted, seen by the scheduled task",
}

/** Les colonnes de `platform` qu'`authenticated` peut modifier, par table (aucune pour `anon`) : des gestes de la personne. */
const UPDATED_BY_AUTHENTICATED: Record<string, string[]> = {
  access_rules: ["level"],
  blocks: ["position", "type", "text", "data", "key", "provenance", "revision", "claimed_by", "claimed_by_user", "lease_until", "last_claimed_at", "unwritten_claims", "updated_by"],
  // Les commentaires d'une page (`20261112090000`) : l'état d'un fil, le texte d'un commentaire par son auteur.
  comment_threads: ["status", "resolved_by", "resolved_at"],
  // Ce que l'assistant de l'appelant a lu d'un fil : sa seule ligne (`20261229193100`).
  comment_assistant_reads: ["last_comment_at", "read_at"],
  comment_reads: ["read_through", "screen_through", "marked_at"],
  comments: ["text", "mentions", "edited_at", "to_assistant"],
  connector_activations: ["org_id", "connector", "state", "activated_by", "closed_by", "created_at", "updated_at"],
  ctx: ["contexts"],
  // L'API de l'hôte (`20261123150000`) : réglée et rafraîchie par l'équipe plateforme (`refreshHostApi`), sa ligne entière.
  host_apis: ["org_id", "address", "document", "version", "etag", "served_at", "refreshed_at", "refused_address", "refused_at", "problems", "created_at", "updated_at"],
  feedback: ["state", "resolution", "handled_by", "handled_at"],
  invitations: ["revoked_at"],
  members: ["org_id", "user_id", "role", "profile", "created_at"],
  node_drafts: ["title", "summary", "kind", "meta", "updated_by"],
  node_views: ["views", "last_at"],
  node_shares: ["include_children", "created_by", "revoked_at"],
  // Depuis `20261021110000`, les seules colonnes que les services écrivent sous une session (`role-dans-la-creation.test.ts`).
  nodes: ["parent_id", "path", "owner_kind", "owner_team_id", "owner_user_id", "updated_by", "position", "deleted_at"],
  orgs: ["id", "slug", "name", "prefix", "brand", "settings", "flags", "rules_version", "created_at", "updated_at"],
  platform_grants: ["revoked_at", "revoked_by"],
  sim_outbox: ["status", "sent_by", "sent_at"],
  team_members: ["team_id", "user_id", "role", "created_at"],
  teams: ["name", "lead_user_id"],
}

/**
 * Les colonnes que `platform_server` modifie en plus d'`authenticated` : l'état, le secret et les jetons d'un compte, et
 * son libellé et sa description, que le service écrit une fois décidé qui gère le compte (`updateAccount`).
 */
const UPDATED_BY_SERVER_ONLY: Record<string, string[]> = {
  accounts: [
    "secret_ciphertext",
    "status",
    "settings",
    "secret_fields",
    "secret_updated_at",
    // L'origine pour laquelle le secret d'un compte de connecteur privé a été posé (`20261129180000`), écrite avec lui.
    "secret_origin",
    "token_ciphertext",
    "token_expires_at",
    // La date d'obtention du jeton (`20261217105132`), écrite avec lui.
    "token_obtained_at",
    "status_reason",
    "granted_scopes",
    // Le texte accepté avant un branchement hébergé (`20261229170900`), repris de la demande à la liaison.
    "terms_version",
    "terms_accepted_at",
    // Les accords sous lesquels le compte est branché (`20261229170900`), écrits avec lui.
    "terms_agreements",
    // L'empreinte de l'autorisation chez le tiers (`20261229170900`), écrite avec les jetons du consentement.
    "provider_grant",
    "provider_org_id",
    // L'application de l'organisation qui a connecté le compte (`20261231133000`), écrite avec ses jetons.
    "application_id",
    // Le niveau d'accès choisi au consentement (`20270102100000`), écrit avec ses jetons.
    "access_level",
    "label",
    "description",
  ],
  // Les connecteurs privés (`20261127170000`) : la version servie et le retrait, écrits par le service une fois décidé que
  // l'appelant est de l'équipe plateforme (`savePrivateConnector`, `removePrivateConnector`).
  private_connectors: ["version", "removed_at"],
  // L'application OAuth d'un connecteur privé (`20261222165359`), écrite une fois décidé que l'appelant administre
  // l'organisation (`setConnectorApplication`) : son client et son secret chiffré viennent de sa saisie, sa liaison du service.
  private_connector_applications: ["client_id", "client_secret_ciphertext", "secret_origin"],
  // L'application OAuth de l'organisation chez un tiers (`20261231133000`) : écrite pour un administrateur
  // (`setOrgOauthApplication`), son groupe et ses adresses viennent de la déclaration de l'hôte.
  org_oauth_applications: ["client_id", "client_secret_ciphertext", "revocation_group", "bound_to", "address", "provider_org_id"],
  // L'ouverture d'un connecteur (`20261231133000`), écrite pour l'équipe plateforme (`openConnector`).
  connector_openings: ["application", "domains"],
}

/**
 * Les tables de `platform` où `authenticated` supprime (aucune pour `anon`), chacune avec le service qui y supprime sous
 * la session d'une personne, ou sous `platform_server` qui hérite de ce droit. Une suppression que seul l'outillage fait
 * (organisation, compte : `oto-platform org delete`, `forget_user`) passe par la connexion d'administration ou une
 * fonction `security definer`, jamais par ce droit.
 */
const DELETED_BY_AUTHENTICATED: Record<string, string> = {
  access_rules: "removeRule, removeAccountRule, setGeneralAccess (server/rules.ts, server/general-access.ts): the person who manages the node or the account; the policy requires the management of the node (node_level_for >= 3, 20261020190000), an account rule membership only",
  blocks: "draft blocks dropped on a save (server/nodes/store.ts), table rows by delete_rows (server/tables/delete-rows.ts)",
  comment_threads: "deleteComment (server/comments/comments.ts): the author of a thread deletes its first comment, the thread and its replies leave; the policy requires its author (20261112090000)",
  comments: "deleteComment (server/comments/comments.ts): the author of a comment; the policy requires its author (20261112090000)",
  connector_consents: "the person consumes her own consent request; expired ones swept, under platform_server (server/connectors/consent.ts)",
  files: "undone upload, size mismatch (server/uploads-write.ts, server/files/service.ts): the policy requires the write level of the node (node_level_for >= 2, 20261021170000); the caller's transit file (server/files/transit.ts), its author; the abandoned uploads go through purge_pending_files (20261021170000), the trash purge through purge_trash and erase_team_trash (20261021140000)",
  hosted_link_requests: "expired requests swept, a request left without a link withdrawn (server/connectors/hosted-link.ts)",
  invitation_teams: "changeInvitationTeams (server/pending-members.ts): an administrator, or the lead of the team removed from a pending person; the policy requires the same on an open invitation (20261202185231)",
  members: "an administrator removes a member (removeMember, server/members.ts); the policy requires is_org_admin (20261019150000)",
  node_favorites: "setNodeFavorite (server/node-favorites.ts): a person takes a content out of her favorites; the policy requires her own row (20261229193100)",
  nodes: "an undone upload creation (server/uploads-write.ts), its author, never published; the trash purge goes through purge_trash and erase_team_trash (20261021140000, 20261021150000)",
  org_domains: "a platform team member who administers the organisation removes an address (removeHost, server/admin/hosts.ts); the policy requires is_staff and is_org_admin (20261019150000)",
  team_members: "removeTeamMember (server/teams.ts): an administrator, or a lead removing a member; the policy requires the same (20261019150000)",
  teams: "deleteTeam (server/teams.ts): an administrator; the policy requires is_org_admin (20261019150000)",
  upload_tickets: "expired tickets swept when a ticket is issued (server/uploads.ts)",
}

/** Les tables où `platform_server` supprime en plus d'`authenticated` : une désignation se retire par `release_seat_accounts`, hors d'ici. */
const DELETED_BY_SERVER_ONLY: Record<string, string> = {
  connector_openings: "closeConnector (server/connectors/opening-changes.ts): the platform team; the policy requires is_staff (20261231133000)",
  org_oauth_applications: "removeOrgOauthApplication (server/connectors/org-application-admin.ts): an administrator, once no account depends on it; the policy requires may_open_provider (20261231133000)",
  private_connector_applications:
    "removeConnectorApplication (server/private-connectors/application.ts): an administrator; removePrivateConnector (server/private-connectors/service.ts): the platform team removes the connector and its application; the policy requires the same (20261222165359)",
}

const suite = !sqlConfigured
  ? `the server role (${SQL_SKIP_REASON})`
  : pending
    ? `the server role (${pendingReason(missing)})`
    : "the server role platform_server: who takes it, and what only it writes"

type Callable = { fn: string; authenticated: boolean; anon: boolean; server: boolean }
type ColumnRight = { role: string; table_name: string; column_name: string }

/** Les écarts entre ce que la base accorde et une liste fermée de colonnes, avec le geste à faire. */
function columnDrift(granted: ColumnRight[], role: string, closed: Record<string, string[]>): string[] {
  const held = new Set(granted.filter((right) => right.role === role).map((right) => `${right.table_name}.${right.column_name}`))
  const listed = new Set(Object.entries(closed).flatMap(([table, columns]) => columns.map((column) => `${table}.${column}`)))
  return [
    ...[...held].filter((column) => !listed.has(column)).map((column) => `platform.${column}: ${role} can UPDATE it, outside the closed list. If its value comes from a third party or the server, grant it to platform_server only; otherwise add it to the list of this test with the reason.`),
    ...[...listed].filter((column) => !held.has(column)).map((column) => `platform.${column}: in the closed list of ${role}, but no longer granted: remove it from the list.`),
  ].sort()
}

/** Les écarts entre les tables où un rôle supprime et une liste fermée, avec le geste à faire. */
function deleteDrift(held: string[], role: string, closed: Record<string, string>): string[] {
  return [
    ...held.filter((table) => !(table in closed)).map((table) => `platform.${table}: ${role} can DELETE from it, outside the closed list. If no service deletes from it under a person's or the server's session, revoke DELETE (and neutralise its DELETE policy); otherwise add it to the list of this test, naming the service.`),
    ...Object.keys(closed).filter((table) => !held.includes(table)).map((table) => `platform.${table}: in the closed list of ${role}, but DELETE is no longer granted: remove it from the list.`),
  ].sort()
}

/** Le SQLSTATE et le message d'une promesse rejetée ; `null` si elle aboutit. */
async function failureOf(promise: Promise<unknown>): Promise<{ code: string | undefined; message: string } | null> {
  try {
    await promise
    return null
  } catch (error) {
    return { code: (error as { code?: string }).code, message: (error as Error).message }
  }
}

describe.skipIf(!sqlConfigured || pending)(suite, () => {
  let seed: SeededData
  let org: SeededOrg
  let lea: SeededPerson

  beforeAll(async () => {
    seed = seedWithAdmin()
    org = await seed.createOrg()
    lea = seed.person()
    await seed.addMember(org.id, lea)
  })

  afterAll(async () => {
    await seed?.cleanup()
  })

  it("should be nologin, inherit authenticated, be taken by platform_app only, never by PostgREST's authenticator", async () => {
    const [role] = await seed.admin<{ login: boolean; bypass: boolean; createrole: boolean; inherits: boolean; app: boolean; anon: boolean; authenticated: boolean }[]>`
      select r.rolcanlogin as login, r.rolbypassrls as bypass, r.rolcreaterole as createrole,
             pg_catalog.pg_has_role('platform_server', 'authenticated', 'USAGE') as inherits,
             pg_catalog.pg_has_role('platform_app', 'platform_server', 'MEMBER') as app,
             pg_catalog.pg_has_role('anon', 'platform_server', 'MEMBER') as anon,
             pg_catalog.pg_has_role('authenticated', 'platform_server', 'MEMBER') as authenticated
        from pg_catalog.pg_roles r where r.rolname = 'platform_server'`
    expect(role).toEqual({ login: false, bypass: false, createrole: false, inherits: true, app: true, anon: false, authenticated: false })
    const [postgrest] = await seed.admin<{ member: boolean | null }[]>`
      select case when exists (select 1 from pg_catalog.pg_roles where rolname = 'authenticator')
                  then pg_catalog.pg_has_role('authenticator', 'platform_server', 'MEMBER') end as member`
    expect(postgrest.member ?? false).toBe(false)
  })

  describe("SECURITY DEFINER functions", () => {
    let callable: Callable[]

    beforeAll(async () => {
      callable = await seed.admin<Callable[]>`
        select p.oid::regprocedure::text as fn,
               pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated,
               pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
               pg_catalog.has_function_privilege('platform_server', p.oid, 'EXECUTE') as server
          from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'platform' and p.prosecdef`
    })

    it("should let authenticated and anon execute only the closed list: none writes a fact from a third party or the server", () => {
      const open = callable.filter((fn) => fn.authenticated || fn.anon).map((fn) => fn.fn)
      expect([
        ...open.filter((fn) => !(fn in CALLABLE)).map((fn) => `${fn}: SECURITY DEFINER, executable by authenticated or anon, outside the closed list. If it writes a value that comes from a third party or the server, revoke it from PUBLIC, anon and authenticated and grant it to platform_server; otherwise add it to CALLABLE in this test, saying why it writes no affirmed fact.`),
        ...Object.keys(CALLABLE).filter((fn) => !open.includes(fn)).map((fn) => `${fn}: in CALLABLE, but no longer a SECURITY DEFINER function executable by authenticated or anon: remove it from the list.`),
      ].sort()).toEqual([])
    })

    it("should reserve the functions that write a fact to platform_server", () => {
      const byName = new Map(callable.map((fn) => [fn.fn, fn]))
      expect(
        Object.keys(RESERVED).flatMap((name) => {
          const fn = byName.get(name)
          if (!fn) return [`${name}: reserved to platform_server in this test, but no such SECURITY DEFINER function.`]
          return [
            ...(fn.server ? [] : [`${name}: platform_server cannot execute it.`]),
            ...(fn.authenticated || fn.anon ? [`${name}: authenticated or anon can execute it, though it writes ${RESERVED[name]}.`] : []),
          ]
        }),
      ).toEqual([])
    })
  })

  it("should grant UPDATE to authenticated and anon on the closed list of columns only, and to platform_server only the state, secret and tokens of an account beyond it", async () => {
    const granted = await seed.admin<ColumnRight[]>`
      select r.role, c.relname as table_name, a.attname as column_name
        from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
       cross join (values ('authenticated'), ('anon'), ('platform_server')) as r(role)
       where n.nspname = 'platform' and c.relkind in ('r', 'p', 'v')
         and pg_catalog.has_column_privilege(r.role, c.oid, a.attnum, 'UPDATE')`
    const beyond = granted.filter((right) => right.role === "platform_server" && !granted.some((other) => other.role === "authenticated" && other.table_name === right.table_name && other.column_name === right.column_name))
    expect([
      ...columnDrift(granted, "authenticated", UPDATED_BY_AUTHENTICATED),
      ...columnDrift(granted, "anon", {}),
      ...columnDrift(beyond.map((right) => ({ ...right, role: "server only" })), "server only", UPDATED_BY_SERVER_ONLY),
    ]).toEqual([])
  })

  it("should grant DELETE to authenticated on the closed list of tables only, to anon on none, and to platform_server nothing beyond", async () => {
    const granted = await seed.admin<{ role: string; table_name: string }[]>`
      select r.role, c.relname as table_name
        from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
       cross join (values ('authenticated'), ('anon'), ('platform_server')) as r(role)
       where n.nspname = 'platform' and c.relkind in ('r', 'p', 'v')
         and pg_catalog.has_table_privilege(r.role, c.oid, 'DELETE')`
    const held = (role: string) => granted.filter((right) => right.role === role).map((right) => right.table_name)
    const authenticated = held("authenticated")
    expect([
      ...deleteDrift(authenticated, "authenticated", DELETED_BY_AUTHENTICATED),
      ...deleteDrift(held("anon"), "anon", {}),
      ...deleteDrift(held("platform_server").filter((table) => !authenticated.includes(table)), "platform_server only", DELETED_BY_SERVER_ONLY),
    ]).toEqual([])
  })

  it("should refuse a member deleting her organisation, an account or an activation, under her session as under the server's (42501)", async () => {
    const db = asCaller(lea.id, lea.email)
    const tries = (session?: "server") => [
      failureOf(db.tx((sql) => sql`delete from platform.orgs where id = ${org.id}`, session)),
      failureOf(db.tx((sql) => sql`delete from platform.accounts where org_id = ${org.id}`, session)),
      failureOf(db.tx((sql) => sql`delete from platform.connector_activations where org_id = ${org.id}`, session)),
    ]
    const codes = (await Promise.all([...tries(), ...tries("server")])).map((failure) => failure?.code)
    expect(codes).toEqual(Array(6).fill("42501"))
    expect(await seed.admin`select id from platform.orgs where id = ${org.id}`).toHaveLength(1)
  })

  it("should refuse a reserved function under the caller's session and run it under the server's, same caller", async () => {
    const db = asCaller(lea.id, lea.email)
    expect(await failureOf(db.tx((sql) => sql`select * from platform.purge_transit_files(${org.id})`))).toMatchObject({ code: "42501" })
    expect(await failureOf(db.tx((sql) => sql`select * from platform.purge_transit_files(${org.id})`, "server"))).toBeNull()
    const [seen] = await withServerSession({ userId: lea.id, email: lea.email }, (sql) => sql<{ uid: string; role: string }[]>`select auth.uid()::text as uid, current_user::text as role`)
    expect(seen).toEqual({ uid: lea.id, role: "platform_server" })
  })

  it("should refuse an expiry affirmed by the caller: the database clock sets it", async () => {
    const db = asCaller(lea.id, lea.email)
    const hash = (n: string) => n.repeat(64)
    const failure = await failureOf(db.tx((sql) => sql`
      insert into platform.upload_tickets (org_id, user_id, token_hash, form_token_hash, kind, mode, target_path, expires_at)
      values (${org.id}, ${lea.id}, ${hash("a")}, ${hash("b")}, 'md', 'create', 'notes', now() + interval '2 days')`))
    expect(failure).toEqual({ code: "42501", message: "platform.upload_tickets.expires_at is set by the database clock: now() + 15 minutes" })
  })
})
