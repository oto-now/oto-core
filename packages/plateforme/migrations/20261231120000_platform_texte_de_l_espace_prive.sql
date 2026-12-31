-- Le résumé d'un espace privé dit ce qu'il garantit : les autres membres ne le voient pas, sauf ce que la personne partage.
-- « Visible de vous seul » promettait davantage que ce que la plateforme peut tenir.
--
-- 1. `ensure_private_space` re-versionnée (même signature, mêmes privilèges) : les deux résumés des nouveaux espaces, seuls
--    changés depuis 20260930100000.
-- 2. Les résumés déjà enregistrés, seulement ceux restés mot pour mot l'ancien texte ; un résumé réécrit par quelqu'un ne
--    bouge pas. `updated_at` ne bouge pas non plus : personne n'a rien écrit, et ces pages ne doivent pas remonter parmi
--    les récentes.
--
-- Aucun droit, table ni colonne. Le paquet d'avant et celui d'après acceptent l'un et l'autre texte.

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION platform.ensure_private_space(p_org uuid, p_user uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_private uuid;
  v_email text;
  v_handle text;
  v_n int := 1;
  v_space uuid;
  v_owner uuid;
begin
  select n.id into v_private from platform.nodes n
   where n.org_id = p_org and n.path = 'private';
  if v_private is null then
    return;
  end if;
  select m.email, m.profile ->> 'handle' into v_email, v_handle from platform.members m
   where m.org_id = p_org and m.user_id = p_user;
  if not found then
    return;
  end if;
  if v_handle is null then
    v_handle := platform.unique_handle(p_org, v_email);
    update platform.members m
       set profile = jsonb_set(coalesce(m.profile, '{}'::jsonb), '{handle}', to_jsonb(v_handle))
     where m.org_id = p_org and m.user_id = p_user;
  end if;
  -- L'ancien chemin d'un autre nœud : le premier `<handle>_<n>` libre, sauf si l'espace de la personne y est déjà.
  if exists (select 1 from platform.node_aliases a
              where a.org_id = p_org and a.old_path = 'private/' || v_handle)
     and not exists (select 1 from platform.nodes n
                      where n.org_id = p_org and n.path = 'private/' || v_handle
                        and n.owner_user_id = p_user) then
    loop
      v_n := v_n + 1;
      exit when not exists (select 1 from platform.members m
                             where m.org_id = p_org
                               and m.profile ->> 'handle' = v_handle || '_' || v_n)
            and not exists (select 1 from platform.node_aliases a
                             where a.org_id = p_org
                               and a.old_path = 'private/' || v_handle || '_' || v_n)
            and not exists (select 1 from platform.nodes n
                             where n.org_id = p_org
                               and n.path = 'private/' || v_handle || '_' || v_n
                               and n.owner_user_id is distinct from p_user);
    end loop;
    v_handle := v_handle || '_' || v_n;
    update platform.members m
       set profile = jsonb_set(m.profile, '{handle}', to_jsonb(v_handle))
     where m.org_id = p_org and m.user_id = p_user;
  end if;
  insert into platform.nodes (org_id, parent_id, path, kind, title, summary, owner_kind,
                              owner_user_id, created_by, updated_by)
  values (p_org, v_private, 'private/' || v_handle, 'page', 'Privé',
          'Votre espace privé. Les autres membres ne le voient pas, sauf ce que vous partagez.', 'user', p_user,
          p_user, p_user)
  on conflict (org_id, path) do nothing;
  select n.id, n.owner_user_id into v_space, v_owner from platform.nodes n
   where n.org_id = p_org and n.path = 'private/' || v_handle;
  -- L'espace d'une autre personne sous ce chemin : rien n'est écrit dessous.
  if v_owner is distinct from p_user then
    return;
  end if;
  insert into platform.nodes (org_id, parent_id, path, kind, title, summary, created_by, updated_by)
  values (p_org, v_space, 'private/' || v_handle || '/contexte', 'context', 'Contexte',
          'Ce que votre assistant lit à chaque conversation.',
          p_user, p_user)
  on conflict (org_id, path) do nothing;
end;
$$;

REVOKE ALL ON FUNCTION platform.ensure_private_space(p_org uuid, p_user uuid) FROM PUBLIC;

ALTER TABLE platform.nodes DISABLE TRIGGER set_updated_at;
update platform.nodes
   set summary = 'Votre espace privé. Les autres membres ne le voient pas, sauf ce que vous partagez.'
 where kind = 'page' and path ~ '^private/[^/]+$'
   and summary = 'Votre espace privé, visible de vous seul.';
update platform.nodes
   set summary = 'Ce que votre assistant lit à chaque conversation.'
 where kind = 'context' and path ~ '^private/[^/]+/contexte$'
   and summary = 'Ce que votre assistant lit à chaque conversation ; vous seul le recevez.';
ALTER TABLE platform.nodes ENABLE TRIGGER set_updated_at;

-- 3. Un brouillon ouvert garde l'en-tête de sa page : publié, il remettrait l'ancien texte. Sa date est le tampon que
--    `publish_node` compare ; elle ne bouge pas, une publication en cours d'édition passe donc sans conflit.
ALTER TABLE platform.node_drafts DISABLE TRIGGER set_updated_at;
update platform.node_drafts d set summary = n.summary
  from platform.nodes n
 where n.id = d.node_id
   and ((n.kind = 'page' and n.path ~ '^private/[^/]+$' and n.summary = 'Votre espace privé. Les autres membres ne le voient pas, sauf ce que vous partagez.'
         and d.summary = 'Votre espace privé, visible de vous seul.')
     or (n.kind = 'context' and n.path ~ '^private/[^/]+/contexte$' and n.summary = 'Ce que votre assistant lit à chaque conversation.'
         and d.summary = 'Ce que votre assistant lit à chaque conversation ; vous seul le recevez.'));
ALTER TABLE platform.node_drafts ENABLE TRIGGER set_updated_at;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   1. ensure_private_space recréée telle que l'écrit 20260930100000 ;
--   2. les résumés gardent le nouveau texte, que l'ancien paquet lit sans rien en déduire.
