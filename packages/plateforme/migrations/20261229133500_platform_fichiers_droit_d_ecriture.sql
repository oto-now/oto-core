-- Migration : platform_fichiers_droit_d_ecriture
-- Description : une ligne `files` jointe à un nœud s'insère avec l'écriture sur ce nœud (`fichiers-et-stockage.md`), comme
-- sa suppression la demande déjà. Le service l'exige avant chaque envoi ; la base le redit, dans la transaction qui insère.
-- Un fichier en transit (sans nœud) ne change pas.
-- Additive au sens de FR-INST-04 : une policy remplacée, dans `platform` ; le paquet précédent marche avec, ses envois
-- demandant déjà l'écriture. Portable : Supabase comme Postgres nu.

drop policy if exists files_insert_member on platform.files;
create policy files_insert_member on platform.files for insert to authenticated with check (
  created_by = (select auth.uid())
  and status = 'pending'
  and org_id in (select platform.member_orgs())
  and (
    (node_id is null and expires_at is not null)
    or exists (
      select 1 from platform.nodes n
       where n.id = files.node_id and n.org_id = files.org_id
         and platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 2
      offset 0
    )
  )
);

-- Rollback : rejouer `files_insert_member` telle que l'écrit `20261019090000_platform_fichiers_en_transit.sql`.
