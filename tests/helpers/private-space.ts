// Le Privé d'une personne, rangé hors de `private/` : un dossier privé dans un dossier d'équipe, une page dessous, une
// autre encore dessous, qui ne sont privées que par lui. Un mot témoin dans chaque table qui suit ces pages, et dans le
// compte personnel, dans les titres comme dans les adresses : l'export d'une organisation ne doit le montrer nulle part.
import type { SqlFixtures, SqlReferenceOrg } from "./sql"
import type { ReferencePerson } from "./plateforme"

/** `faq` : un texte de plus dans la page partagée qui porte un lien vers la page privée. */
export async function seedPrivateSpace(fx: SqlFixtures, org: SqlReferenceOrg, { who, word, faq = "" }: { who: ReferencePerson; word: string; faq?: string }) {
  const { admin } = fx
  const orgId = org.org.id
  const person = org.people[who]
  const folder = `ventes/coffre_${word.toLowerCase()}`
  const top = await fx.createNode(orgId, { parentId: org.nodes.ventes, path: folder, title: word, summary: word, ownerKind: "user", ownerUserId: person.id })
  const middle = await fx.createNode(orgId, { parentId: top, path: `${folder}/dessous`, title: word, summary: word })
  const deep = await fx.createNode(orgId, { parentId: middle, path: `${folder}/dessous/encore`, title: word, summary: word })
  // Une page de l'organisation sous le dossier privé : elle part, sans son parent.
  const shared = await fx.createNode(orgId, { parentId: middle, path: `${folder}/dessous/partagee`, title: "Page partagée", summary: "Page partagée.", ownerKind: "org" })
  await fx.createNode(orgId, { parentId: shared, path: `${folder}/dessous/partagee/suite`, title: "Suite partagée", summary: "Suite partagée." })
  await fx.publishBlocks(shared, [{ type: "paragraph", text: "Voir la suite." }], { links: [{ block: 0, path: `${folder}/dessous/partagee/suite` }] })
  // Une page née privée, puis rangée et partagée dans le dossier de l'équipe : son ancienne adresse nomme le dossier privé.
  const moved = await fx.createNode(orgId, { parentId: middle, path: `${folder}/dessous/sortie`, title: "Page sortie", summary: "Page sortie." })
  await admin`update platform.nodes set parent_id = ${org.nodes.ventes}, path = ${`ventes/sortie_${who}`}, owner_kind = 'team', owner_team_id = ${org.teams.ventes}, owner_user_id = null where id = ${moved}`
  const files: string[] = []
  for (const node of [top, middle, deep]) {
    const { blockIds } = await fx.publishBlocks(node, [{ type: "paragraph", text: word }], { links: [{ block: 0, path: "support/faq" }] })
    await admin`insert into platform.node_origins (node_id, created_by, revision) values (${node}, ${word}, 1)`
    await admin`insert into platform.row_origins (block_id, created_by, revision) values (${blockIds[0]}, ${word}, 1)`
    await fx.draftBlocks(node, [{ type: "paragraph", text: `${word} brouillon` }], { title: word })
    await admin`insert into platform.node_aliases (org_id, old_path, node_id) values (${orgId}, ${`ventes/${word.toLowerCase()}_${files.length}`}, ${node})`
    await admin`insert into platform.node_shares (org_id, node_id, created_by) values (${orgId}, ${node}, ${person.id})`
    const [thread] = await admin<{ id: string }[]>`insert into platform.comment_threads (org_id, node_id, created_by) values (${orgId}, ${node}, ${person.id}) returning id`
    await admin`insert into platform.comments (org_id, thread_id, author, text) values (${orgId}, ${thread.id}, ${person.id}, ${word})`
    await fx.addRule({ orgId, nodeId: node, userId: org.people.marc.id, level: "read" })
    const [file] = await admin<{ id: string }[]>`
      insert into platform.files (org_id, node_id, name, mime, size, status, created_by)
      values (${orgId}, ${node}, ${`${word}.txt`}, 'text/plain', ${word.length}, 'ready', ${person.id}) returning id`
    files.push(file.id)
  }
  const account = await fx.createAccount(orgId, { ownerKind: "user", ownerUserId: person.id, label: word })
  await fx.addRule({ orgId, accountId: account, userId: org.people.marc.id, level: "read" })
  await admin`
    insert into platform.sim_outbox (org_id, account_id, connector, function, payload, created_by)
    values (${orgId}, ${account}, 'mail', 'mail.create_draft', ${admin.json({ to: word })}, ${person.id})`
  // Un lien d'une page partagée vers la page privée, et les journaux qui la nomment.
  await fx.publishBlocks(org.nodes.faq, [{ type: "paragraph", text: "Voir la suite." }, { type: "paragraph", text: faq }], { links: [{ block: 0, path: `${folder}/dessous` }] })
  // Des sources, dans les deux sens : la page partagée cite la page privée et son fichier, puis une adresse ; la page privée cite la page partagée.
  await admin`
    insert into platform.citations (org_id, node_id, state, position, target_node_id, target_file_id, target_url, label)
    select ${orgId}, s.node_id, 'published', s.rank + (select count(*) from platform.citations c where c.node_id = s.node_id), s.page, s.file, s.url, s.label
      from (values (${org.nodes.faq}::uuid, 1, ${middle}::uuid, null::uuid, null, ${word}),
                   (${org.nodes.faq}, 2, null, ${files[1]}::uuid, null, ${word}),
                   (${org.nodes.faq}, 3, null, null, ${`https://sources.example.test/${who}`}, null),
                   (${middle}, 1, ${org.nodes.faq}, null, null, ${word})) s (node_id, rank, page, file, url, label)`
  await admin`
    insert into platform.journal (org_id, user_id, method, tool, target, args, error, is_error, host, user_agent)
    values (${orgId}, ${person.id}, 'tools/call', 't_read', ${`${folder}/dessous`}, ${admin.json({ path: word })}, ${word}, true, ${word}, ${word}),
           (${orgId}, ${person.id}, 'tools/call', 't_read', ${`${folder}/dessous/partagee`}, null, null, false, null, null),
           (${orgId}, ${person.id}, 'tools/call', 't_read', ${`${folder}/dessous/sortie`}, null, null, false, null, null),
           (${orgId}, ${person.id}, 'tools/call', 't_find', ${word}, null, null, false, null, null),
           (${orgId}, ${person.id}, 'tools/call', 't_find', ${`${word.toLowerCase()}.${word.toLowerCase()}`}, null, null, false, null, null)`
  await admin`
    insert into platform.admin_journal (org_id, user_id, method, tool, op, target, args, error, is_error, host, user_agent)
    values (${orgId}, ${person.id}, 'tools/call', 'admin_node', 'delete', ${`ventes/${word.toLowerCase()}`}, ${admin.json({ path: word })}, ${word}, true, ${word}, ${word})`
  return { nodes: [top, middle, deep], files, account, shared, moved }
}
