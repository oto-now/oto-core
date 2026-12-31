// Une organisation qui a au moins une ligne dans chaque table de la carte (`packages/plateforme/cli/org-map.mjs`), posée par
// la connexion d'administration : ce que partagent les suites de la suppression, de l'export et de l'import d'une
// organisation. Une table ajoutée à `platform` y entre avec sa ligne ; ces suites échouent tant qu'elle manque.
import { randomBytes } from "crypto"
import { hex } from "./plateforme"
import { ERP_BINDING } from "./private-connectors"
import type { SqlFixtures, SqlReferenceOrg, SqlUser } from "./sql"

const sha = () => randomBytes(32).toString("hex")
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000)

/**
 * Une ligne dans chaque table de la carte pour l'organisation. `mark` : un mot témoin ajouté aux textes qu'une personne
 * écrit, pour le chercher ensuite là où il ne doit pas être.
 */
export async function seedEveryTable(fx: SqlFixtures, org: SqlReferenceOrg, staff: SqlUser, mark = ""): Promise<{ page: string; file: string; account: string }> {
  const marked = (text: string) => (mark ? `${text} ${mark}` : text)
  const { admin } = fx
  const { claire, lea } = org.people
  const page = await fx.createNode(org.org.id, { parentId: org.nodes.ventes, path: "ventes/offre", title: marked("Offre tarifaire") })
  const { blockIds } = await fx.publishBlocks(page, [{ type: "paragraph", text: marked("Premier paragraphe publié.") }, { type: "paragraph", text: "Second." }], { links: [{ block: 0, path: "support/faq" }] })
  await admin`insert into platform.node_origins (node_id, created_by, revision) values (${page}, ${marked("Une personne")}, 1)`
  await admin`insert into platform.row_origins (block_id, created_by, revision) values (${blockIds[0]}, ${marked("Une personne")}, 1)`
  await admin`select * from platform.open_draft(${page})`
  await admin`insert into platform.node_aliases (org_id, old_path, node_id) values (${org.org.id}, 'support/offre', ${page})`
  await admin`insert into platform.second_factor_orgs (org_id) values (${org.org.id})`
  await admin`insert into platform.platform_orgs (org_id) values (${org.org.id})`
  await admin`insert into platform.platform_access_blocks (org_id, blocked_by, origin, lifted_at) values (${org.org.id}, ${claire.id}, 'access', now())`
  await admin`insert into platform.node_shares (org_id, node_id, created_by) values (${org.org.id}, ${page}, ${claire.id})`
  await admin`insert into platform.node_views (org_id, node_id, user_id) values (${org.org.id}, ${page}, ${claire.id})`
  await admin`insert into platform.node_favorites (org_id, user_id, node_id) values (${org.org.id}, ${claire.id}, ${page})`
  const [thread] = await admin<{ id: string }[]>`insert into platform.comment_threads (org_id, node_id, created_by) values (${org.org.id}, ${page}, ${claire.id}) returning id`
  const [comment] = await admin<{ id: string }[]>`insert into platform.comments (org_id, thread_id, author, text) values (${org.org.id}, ${thread.id}, ${lea.id}, ${marked("Le tarif est-il à jour ?")}) returning id`
  await admin`insert into platform.comment_assistant_reads (thread_id, user_id, org_id, last_comment_at) values (${thread.id}, ${claire.id}, ${org.org.id}, now())`
  await admin`insert into platform.comment_reads (thread_id, user_id, org_id, read_through) values (${thread.id}, ${claire.id}, ${org.org.id}, now())`
  await admin`insert into platform.comment_mails (org_id, user_id, sent_at) values (${org.org.id}, ${claire.id}, now())`
  await admin`insert into platform.comment_mail_items (comment_id, user_id, org_id, sent_at) values (${comment.id}, ${claire.id}, ${org.org.id}, now())`
  const [file] = await admin<{ id: string }[]>`
    insert into platform.files (org_id, node_id, name, mime, size, status, created_by)
    values (${org.org.id}, ${page}, ${marked("offre.pdf")}, 'application/pdf', 3, 'ready', ${claire.id}) returning id`
  // Ses sources : une page, son fichier et une adresse ; une autre dans son brouillon.
  await admin`
    insert into platform.citations (org_id, node_id, state, position, target_node_id, target_file_id, target_url, label, dated_on)
    values (${org.org.id}, ${page}, 'published', 1, ${org.nodes.faq}, null, null, null, null),
           (${org.org.id}, ${page}, 'published', 2, null, ${file.id}, null, ${marked("La grille signée")}, '2026-03-04'),
           (${org.org.id}, ${page}, 'published', 3, null, null, 'https://sources.example.test/tarifs', null, null),
           (${org.org.id}, ${page}, 'draft', 1, null, null, 'https://sources.example.test/brouillon', null, null)`
  await admin`
    insert into platform.files (org_id, node_id, name, mime, size, status, created_by, expires_at)
    values (${org.org.id}, null, 'transit.csv', 'text/csv', 3, 'ready', ${claire.id}, ${inMinutes(60)})`
  // Un fichier en transit consommé : sa ligne supprimée laisse sa trace (`files_erased_trace`), que la suppression emporte.
  const [consumed] = await admin<{ id: string }[]>`
    insert into platform.files (org_id, node_id, name, mime, size, status, created_by, expires_at)
    values (${org.org.id}, null, 'envoye.csv', 'text/csv', 3, 'ready', ${claire.id}, ${inMinutes(60)}) returning id`
  // Son objet entre en file (`file_removals`), daté de demain : la purge d'une autre suite, sur la même base, l'y laisse.
  await admin.begin(async (tx) => {
    await tx`delete from platform.files where id = ${consumed.id}`
    await tx`update platform.file_removals set queued_at = now() + interval '1 day' where file_id = ${consumed.id}`
  })
  await admin`
    insert into platform.upload_tickets (org_id, user_id, token_hash, form_token_hash, kind, mode, target_path, expires_at)
    values (${org.org.id}, ${claire.id}, ${sha()}, ${sha()}, 'file', 'attach', 'ventes/offre', ${inMinutes(15)})`
  const account = await fx.createAccount(org.org.id, { ownerKind: "team", ownerTeamId: org.teams.ventes, label: marked("Mail Ventes") })
  await fx.addRule({ orgId: org.org.id, accountId: account, teamId: org.teams.support, level: "read" })
  await fx.addRule({ orgId: org.org.id, nodeId: page, teamId: org.teams.support, level: "read" })
  await fx.addActivation(org.org.id, "mail")
  await admin`
    insert into platform.provider_authorizations (org_id, connector, gesture, digest, content)
    values (${org.org.id}, 'mail', 'adopted', ${sha()}, '{"title": {"fr": "Un prestataire", "en": "A provider"}}')`
  await admin`insert into platform.connector_seats (org_id, connector, user_id, assigned_by) values (${org.org.id}, 'mail', ${claire.id}, ${org.people.ada.id})`
  await admin`
    insert into platform.connector_consents (state_hash, org_id, user_id, connector, expires_at)
    values (${sha()}, ${org.org.id}, ${claire.id}, 'mail', ${inMinutes(10)})`
  await admin`
    insert into platform.hosted_link_requests (org_id, user_id, connector, kind, expires_at)
    values (${org.org.id}, ${claire.id}, 'mail', 'create', ${inMinutes(30)})`
  await admin`
    insert into platform.connector_sends (id, org_id, user_id, account_id, connector, linked_id, function, kind, target_digest, reserved_at)
    values (gen_random_uuid(), ${org.org.id}, ${claire.id}, ${account}, 'mail', 'linked', 'mail.send', 'reply', 'x', now())`
  // Un accord donné avant un branchement : il survit à l'organisation, la suite l'efface (`forgetAgreementsOf`).
  const version = `t${hex(4)}`
  await admin`insert into platform.terms_texts (connector, version, content) values ('mail', ${version}, '{}'::jsonb)`
  await admin`
    insert into platform.terms_agreements (user_id, user_email, org_id, connector, version, checks, locale)
    values (${claire.id}, ${claire.email}, ${org.org.id}, 'mail', ${version}, '{read}', 'fr')`
  // La trace d'un partage d'un compte supprimé : elle lui survit aussi, aussi longtemps que cet accord.
  await admin`
    insert into platform.account_share_proofs (org_id, owner_user_id, connector, account_id, action, subject_kind, level, at)
    values (${org.org.id}, ${claire.id}, 'mail', gen_random_uuid(), 'set', 'org', 'read', now())`
  await admin`
    insert into platform.sim_outbox (org_id, account_id, connector, function, payload, created_by)
    values (${org.org.id}, ${account}, 'mail', 'mail.create_draft', ${admin.json({ to: "x@example.invalid" })}, ${claire.id})`
  // Un travail en tâche de fond (fonctions longues) : écrit par le serveur seul, son résultat chiffré (factice ici).
  // Fini, jamais en file : `runJobs` d'un autre test le réclamerait, la base est partagée.
  await admin`
    insert into platform.jobs (org_id, user_id, function, origin, timeout_ms, digest, state, finished_at, outcome_ciphertext)
    values (${org.org.id}, ${claire.id}, 'crm.transcribe', 'https://acme.example.invalid', 120000, ${sha()}, 'done', now(), 'v2:sealed')`
  // Une ligne réglée du grand livre de la clé de l'hôte : écrite par le serveur seul.
  await admin`
    insert into platform.usage_ledger (call_id, org_id, user_id, account_id, connector, function, unit, worst, quantity, state, settled_from, expires_at, settled_at)
    values (gen_random_uuid(), ${org.org.id}, ${claire.id}, ${account}, 'mail', 'mail.create_draft', 'requests', 1, 1, 'settled', 'requests', now(), now())`
  const code = await fx.seedCtxJournal(org.org, claire, [{ tool: "t_read", target: "ventes/offre" }])
  await admin`insert into platform.feedback (org_id, user_id, type, text, number) values (${org.org.id}, ${lea.id}, 'gap', ${marked("Il manque la grille.")}, 0)`
  await admin`insert into platform.host_apis (org_id, refused_address, refused_at, problems) values (${org.org.id}, 'https://hote.example.test', now(), '[]'::jsonb)`
  // Un connecteur privé et sa version (connecteurs privés), en une instruction : sa version servie existe en fin de
  // transaction. La clé interne est unique dans l'instance.
  await admin`
    with c as (insert into platform.private_connectors (org_id, name, namespace, version) values (${org.org.id}, ${`custom_${hex(4)}`}, 'custom_erp', 1) returning id, org_id)
    insert into platform.private_connector_versions (private_connector_id, org_id, version, document) select id, org_id, 1, '{}'::jsonb from c`
  // Son application OAuth : écrite par le serveur seul, son secret chiffré (factice ici).
  await admin`
    insert into platform.private_connector_applications (private_connector_id, org_id, client_id, client_secret_ciphertext, secret_origin)
    select id, org_id, 'client', 'v2:sealed', ${ERP_BINDING} from platform.private_connectors where org_id = ${org.org.id}`
  // L'application OAuth de l'organisation, l'ouverture d'un connecteur, et une autorisation dont la révocation a échoué.
  await admin`
    insert into platform.org_oauth_applications (org_id, provider, client_id, client_secret_ciphertext, revocation_group, bound_to)
    values (${org.org.id}, 'tiers', 'client', 'v2:sealed', 'groupe', 'token=https://tiers.example.test/token')`
  await admin`insert into platform.connector_openings (org_id, connector, application, domains) values (${org.org.id}, 'mail', 'org', array['acme.example.test'])`
  await admin`
    insert into platform.pending_revocations (id, org_id, user_id, connector, provider_grant, failed_at)
    values (gen_random_uuid(), ${org.org.id}, ${claire.id}, 'mail', ${sha()}, now())`
  await admin`insert into platform.pseudonym_orgs (org_id, salt, witness) values (${org.org.id}, ${randomBytes(12).toString("hex")}, 'abcd')`
  await admin`insert into platform.member_exclusions (org_id, user_id) values (${org.org.id}, ${(await fx.createUser()).id})`
  // À une équipe : le déclencheur de `20261202185231` en écrit la ligne de `invitation_teams`.
  await admin`insert into platform.invitations (org_id, email, team_id, invited_by) values (${org.org.id}, ${`test-${hex(6)}@example.invalid`}, ${org.teams.ventes}, ${org.people.ada.id})`
  await fx.grantPlatformAccess(org.org.id, staff.id, staff.id)
  await admin`
    insert into platform.admin_journal (org_id, user_id, ctx, method, tool, op, target, args, error, is_error, duration_ms)
    values (${org.org.id}, ${staff.id}, ${code}, 'tools/call', 'admin_node', 'transfer_owner', 'ventes/offre', ${admin.json({ path: "ventes/offre" })}, null, false, 12),
           (${org.org.id}, ${staff.id}, ${code}, 'tools/call', 'admin_org', 'update', ${`org:${org.org.slug}`}, ${admin.json({ name: "Acme" })}, 'forbidden: reserved', true, 7)`
  return { page, file: file.id, account }
}
