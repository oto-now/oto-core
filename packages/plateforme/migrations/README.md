# migrations/

Le SQL de ce dossier ne touche que le schéma `platform` et ne fait qu'ajouter (ADR-006).

L'application hôte copie ces fichiers dans `supabase/migrations/` et les applique par son
propre workflow (`supabase db push`, sur Supabase comme sur un Postgres sans Supabase), ou les
applique sans copie ni CLI Supabase par `oto-platform migrations apply`, dans le même historique.

## Fichiers

Une note par migration : `notes/<nom du fichier SQL sans .sql>.md`, ajoutée avec elle ; `pnpm check:migrations` refuse
l'une sans l'autre.

## Installer sur un hôte neuf

1. Sur un Postgres sans Supabase (Postgres managé de Scaleway, Postgres nu), une fois, par un rôle
   d'administration (`CREATEROLE`, droit de créer un schéma dans la base) :

   ```bash
   # PLATFORM_ADMIN_DATABASE_URL='<url>?sslmode=require' dans l'environnement, chargée d'un fichier non commité
   PLATFORM_APP_PASSWORD='<mot de passe du rôle platform_app>' pnpm exec oto-platform db prepare
   ```

   L'URL se lit dans `PLATFORM_ADMIN_DATABASE_URL` ; `--db-url` n'admet qu'une URL sans mot de passe,
   celui-ci dans `PGPASSWORD`. Une `--db-url` à mot de passe, les deux à la fois ou aucune : refusé (code 2).

   Elle pose ce que les migrations supposent sans le créer (elles ne touchent que `platform`) : les
   rôles `anon` et `authenticated`, le schéma `auth` avec `uid()`, `jwt()` et `role()` (ils lisent
   `request.jwt.claims`), le schéma `extensions` avec `pg_trgm`, `unaccent` et `ltree`, et le rôle
   `platform_app` (`login`, `noinherit`, membre d'`anon`, d'`authenticated` et de `platform_server`, ni
   `bypassrls` ni `createrole`), la connexion du serveur, et `platform_server` (`nologin`, `inherit`, membre
   d'`authenticated`), le rôle sous lequel le serveur écrit ce qu'il affirme seul. Un second passage ne change rien ; une extension que
   l'hôte refuse arrête la commande en la nommant (code 1), comme une des trois déjà installée
   hors du schéma `extensions`. Sur Supabase, qui porte tout le reste, la commande ne crée que
   `platform_app` et `platform_server`. La connexion passe en TLS, sauf `sslmode` écrit dans l'URL
   (`?sslmode=disable` pour un Postgres local sans TLS).
2. `pnpm exec oto-platform migrations sync --to supabase/migrations`, puis le workflow de
   migrations de l'hôte, ou `supabase db push --db-url '<url>?sslmode=require'`.

   La connexion est directe ou en mode session, jamais un pooler en mode transaction : la première
   migration (`20260928090000`) charge la bibliothèque de `pg_trgm` pour les fichiers suivants, ce qui
   ne vaut que sur une même session.

## Hôtes déjà installés : la migration préalable de la 1.3.0

`20260928090000_platform_pg_trgm.sql` est datée avant la ligne de base. Sur un hôte qui porte déjà des
migrations du paquet, `supabase db push` la refuse (« Found local migration files to be inserted before
the last migration on remote database ») : la pousser une fois avec `--include-all`.

```bash
npx supabase db push --db-url "$DB_URL" --include-all --dry-run   # la migration préalable, et celles de la version
npx supabase db push --db-url "$DB_URL" --include-all
```

Elle n'y change rien (l'extension existe déjà). Les migrations écrites après elle qui posent un paramètre
de `pg_trgm` chargent la bibliothèque elles-mêmes (`pnpm check:migrations` le contrôle) : un hôte déjà
installé n'en dépend pas.

## Hôtes déjà installés : marquer la ligne de base V1 appliquée

Un hôte qui a appliqué la chaîne jusqu'à `20260927200000_platform_retraits_v1.sql` porte déjà le schéma
de la ligne de base V1 : elle ne se rejoue pas (son `create schema platform` échouerait), elle se
**marque appliquée**, et les versions repliées sortent de son historique. Rien ne s'exécute sur le
schéma : seul l'historique change. Concerne notre projet Supabase et l'ERP du premier client ; une
installation neuve n'a rien à faire. La procédure se lance à la main par qui exploite l'hôte, jamais
par la CI : **avant** la poussée qui apporte la ligne de base dans `supabase/migrations/`, sinon
`supabase db push` (workflow oto-saas : `supabase-migrations.yml` pour notre projet) refuse, l'historique nommant
des versions que le dossier n'a plus (`Remote migration versions not found in local migrations
directory`), sans rien appliquer.

Préalable : la dernière migration de la chaîne est appliquée (`supabase migration list` la montre
côté base). Depuis un terminal Git Bash, à la racine d'un dépôt dont `supabase/migrations/` ne porte
que la ligne de base V1, `DB_URL` posée à la connexion directe de l'hôte, rôle propriétaire du schéma
(`postgres` sur Supabase ; `?sslmode=require` sauf réseau local) :

```bash
# 1. Sauvegarde de l'historique, hors du dépôt
npx supabase db query --db-url "$DB_URL" -o json "select version, name from supabase_migrations.schema_migrations order by version" > ../historique-migrations-avant-v1.json

# 2. Vérification du schéma : le schéma platform de l'hôte, contre celui d'un Postgres jetable de la
#    même version majeure (PG_MAJOR, lue sur l'hôte) où la ligne de base V1 est seule appliquée. Le
#    même client lit les deux bases, deux fois : pg_dump sans les privilèges (il les écrit dans l'ordre
#    de l'ACL de chaque objet, qui diffère d'une base à l'autre), puis la liste triée des privilèges,
#    où une ACL absente se lit à son défaut (acldefault). Sur Supabase, le Postgres jetable reçoit aussi
#    le rôle supabase_auth_admin, qui porte le hook d'inscription.
PG_MAJOR="$(docker run --rm postgres:16 psql "$DB_URL" -Atc "select current_setting('server_version_num')::int / 10000")"
docker run -d --name v1-ref -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55499:5432 "postgres:$PG_MAJOR"
until docker exec v1-ref pg_isready -q -h 127.0.0.1 -U postgres; do sleep 1; done   # le serveur a fini de démarrer
REF_URL='postgresql://postgres@localhost:55499/postgres?sslmode=disable'
docker exec v1-ref psql -U postgres -c 'create role supabase_auth_admin nologin noinherit'   # Supabase seulement
PLATFORM_APP_PASSWORD="$(openssl rand -hex 16)" pnpm exec oto-platform db prepare --db-url "$REF_URL"
docker exec -i v1-ref psql -U postgres -v ON_ERROR_STOP=1 -1 < supabase/migrations/20260928100000_platform_base_v1.sql
cat > ../privileges-platform.sql <<'SQL'
select kind, object, grantee, privilege from (
  select 'schema' as kind, n.nspname::text as object, coalesce(r.rolname, 'PUBLIC') as grantee, a.privilege_type as privilege
    from pg_namespace n cross join lateral aclexplode(n.nspacl) a left join pg_roles r on r.oid = a.grantee
   where n.nspname = 'platform'
  union all
  select case c.relkind when 'S' then 'sequence' else 'table' end, c.relname::text, coalesce(r.rolname, 'PUBLIC'), a.privilege_type
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(coalesce(c.relacl, acldefault((case c.relkind when 'S' then 's' else 'r' end)::"char", c.relowner))) a
    left join pg_roles r on r.oid = a.grantee
   where n.nspname = 'platform' and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
  union all
  select 'column', c.relname || '.' || t.attname, coalesce(r.rolname, 'PUBLIC'), a.privilege_type
    from pg_attribute t join pg_class c on c.oid = t.attrelid join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(t.attacl) a left join pg_roles r on r.oid = a.grantee
   where n.nspname = 'platform'
  union all
  select 'function', p.oid::regprocedure::text, coalesce(r.rolname, 'PUBLIC'), a.privilege_type
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    left join pg_roles r on r.oid = a.grantee
   where n.nspname = 'platform'
) x
order by 1, 2, 3, 4;
SQL
docker exec v1-ref pg_dump --schema-only --schema=platform --no-owner --no-privileges "$DB_URL" | grep -v -e '^--' -e '^[\]' -e '^$' > ../platform-hote.sql
docker exec v1-ref pg_dump -U postgres --schema-only --schema=platform --no-owner --no-privileges postgres | grep -v -e '^--' -e '^[\]' -e '^$' > ../platform-v1.sql
docker exec -i v1-ref psql -At -v ON_ERROR_STOP=1 -f - "$DB_URL" < ../privileges-platform.sql > ../privileges-hote.txt
docker exec -i v1-ref psql -U postgres -At -v ON_ERROR_STOP=1 -f - postgres < ../privileges-platform.sql > ../privileges-v1.txt
diff ../platform-hote.sql ../platform-v1.sql && echo 'schéma : identique'
diff ../privileges-hote.txt ../privileges-v1.txt && echo "privilèges : identiques ($(wc -l < ../privileges-v1.txt))"
docker rm -f v1-ref

# 3. Les versions repliées marquées annulées (celles que l'historique nomme : la ligne de base
#    d'E01-S09 et les six d'après ; aussi les vingt d'avant E01-S09, si l'historique les nomme encore)
npx supabase migration repair --db-url "$DB_URL" --status reverted 20260925230100 20260926084500 20260926110000 20260927090000 20260927150000 20260927190000 20260927200000

# 4. La ligne de base V1 marquée appliquée
npx supabase migration repair --db-url "$DB_URL" --status applied 20260928100000

# 5. Vérification de l'historique : une seule ligne, 20260928100000, en local comme côté base ;
#    puis db push ne trouve rien à appliquer (« Remote database is up to date »)
npx supabase migration list --db-url "$DB_URL"
npx supabase db push --db-url "$DB_URL" --dry-run
```

Les deux `diff` de l'étape 2 ne rendent rien : même schéma, mêmes privilèges. Un écart arrête la procédure avant l'étape 3 : l'hôte n'a pas toute la chaîne, ou son schéma a dérivé.
`supabase migration repair --db-url` vaut pour tout Postgres dont l'historique est tenu par la CLI
Supabase (un hôte installé par `supabase db push --db-url`, ci-dessus). Un hôte qui tient son
historique autrement fait l'équivalent dans son outil ; avec la table de la CLI, en SQL, dans une
transaction :

```sql
begin;
delete from supabase_migrations.schema_migrations
 where version in ('20260925230100', '20260926084500', '20260926110000', '20260927090000',
                   '20260927150000', '20260927190000', '20260927200000');
insert into supabase_migrations.schema_migrations (version, name) values ('20260928100000', 'platform_base_v1');
commit;
```

Revenir en arrière avant la poussée : `repair --status reverted 20260928100000`, puis
`repair --status applied` des versions repliées, depuis un arbre dont `supabase/migrations/` porte
encore leurs fichiers (le commit d'avant la ligne de base V1) ; la sauvegarde de l'étape 1 dit
lesquelles.

## Hôtes qui avaient appliqué une migration de la 1.1.0

Les six fichiers d'origine de `20260930100000_v1_1_0.sql` (`20260929140000`, `20260929160000`,
`20260929170000`, `20260929180000`, `20260929190000`, `20260929200000`) n'ont été publiés par aucune
version : seule une base de développement, ou le projet de test de ce dépôt, a pu en appliquer. Le
fichier de version ne se rejoue pas sur une telle base (ses `create` échoueraient) et `supabase db push`
refuse un historique qui nomme des versions absentes du dossier. Par qui exploite la base, jamais par la
CI, avant la poussée qui apporte le fichier de version, à la racine d'un dépôt dont `supabase/migrations/`
porte `20260930100000_v1_1_0.sql` et plus aucun des six fichiers, `DB_URL` posée comme au § précédent :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les six appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20260929140000 20260929160000 20260929170000 20260929180000 20260929190000 20260929200000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20260930100000
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de
  version qui suivent la dernière appliquée (chaque bannière nomme son fichier d'origine), puis le cas
  précédent ; une base qui en a sauté une se recrée.

Les copies des six dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il
ne retire rien.

## Hôtes qui avaient appliqué une migration de la 1.6.0

Les sept fichiers d'origine de `20261023120000_v1_6_0.sql` (`20261021160000`, `20261021170000`, `20261021180000`,
`20261021190000`, `20261021230000`, `20261021233000`, `20261022230000`) n'ont été publiés par aucune version : seule
une base de développement, ou le projet de test de ce dépôt, a pu en appliquer. Comme pour la 1.1.0 (§ précédent), par
qui exploite la base, jamais par la CI, à la racine d'un dépôt dont `supabase/migrations/` porte
`20261023120000_v1_6_0.sql` et plus aucun des sept fichiers, `DB_URL` posée comme au § « marquer la ligne de base V1
appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les sept appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261021160000 20261021170000 20261021180000 20261021190000 20261021230000 20261021233000 20261022230000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261023120000
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version qui
  suivent la dernière appliquée (chaque bannière nomme son fichier d'origine), puis le cas précédent ; une base qui en a
  sauté une se recrée.

Les copies des sept dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 1.7.0

Les deux fichiers d'origine de `20261113180000_v1_7_0.sql` (`20261112090000`, `20261113090000`) n'ont été publiés par
aucune version : seule une base de développement, une base d'essai d'un hôte, ou le projet de test de ce dépôt, a pu en
appliquer. Comme pour la 1.6.0 (§ précédent), par qui exploite la base, jamais par la CI, à la racine d'un dépôt dont
`supabase/migrations/` porte `20261113180000_v1_7_0.sql` et plus aucun des deux fichiers, `DB_URL` posée comme au
§ « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les deux appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261112090000 20261113090000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261113180000
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **La première seulement** : appliquer d'abord, à la main, la partie 2 du fichier de version (sa bannière nomme son
  fichier d'origine), puis le cas précédent.

Les copies des deux dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 1.8.0

Les deux fichiers d'origine de `20261117220000_v1_8_0.sql` (`20261114120000`, `20261116161500`) n'ont été publiés par
aucune version : seule une base de développement, une base d'essai d'un hôte, ou le projet de test de ce dépôt, a pu en
appliquer. Comme pour la 1.7.0 (§ précédent), par qui exploite la base, jamais par la CI, à la racine d'un dépôt dont
`supabase/migrations/` porte `20261117220000_v1_8_0.sql` et plus aucun des deux fichiers, `DB_URL` posée comme au
§ « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les deux appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261114120000 20261116161500
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261117220000
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **La première seulement** : appliquer d'abord, à la main, la partie 2 du fichier de version (sa bannière nomme son
  fichier d'origine), puis le cas précédent.

Les copies des deux dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 1.9.0

Les deux fichiers d'origine de `20261119210949_v1_9_0.sql` (`20261119083000`, `20261119104631`) n'ont été publiés par
aucune version : seule une base de développement, une base d'essai d'un hôte, ou le projet de test de ce dépôt, a pu en
appliquer. Comme pour la 1.8.0 (§ précédent), par qui exploite la base, jamais par la CI, à la racine d'un dépôt dont
`supabase/migrations/` porte `20261119210949_v1_9_0.sql` et plus aucun des deux fichiers, `DB_URL` posée comme au
§ « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les deux appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261119083000 20261119104631
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261119210949
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **La première seulement** : appliquer d'abord, à la main, la partie 2 du fichier de version (sa bannière nomme son
  fichier d'origine), puis le cas précédent.

Les copies des deux dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 2.3.0

Les quatre fichiers d'origine de `20261202185231_v2_3_0.sql` (`20261130150000`, `20261201100000`, `20261201120000`,
`20261201150000`) n'ont été publiés par aucune version : seule une base de développement, une base d'essai d'un hôte,
ou le projet de test de ce dépôt, a pu en appliquer. Comme pour la 1.9.0 (§ précédent), par qui exploite la base,
jamais par la CI, à la racine d'un dépôt dont `supabase/migrations/` porte `20261202185231_v2_3_0.sql` et plus aucun
des quatre fichiers, `DB_URL` posée comme au § « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les quatre appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261130150000 20261201100000 20261201120000 20261201150000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261202185231
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des quatre dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 3.0.0

Les douze fichiers d'origine de `20261217105132_v3_0_0.sql` (`20261211141649`, `20261215004835`, `20261215154439`, `20261215171049`, `20261215171246`, `20261215171311`, `20261215230016`, `20261216090923`, `20261216091000`, `20261216151041`, `20261217062640`, `20261217065217`) n'ont été publiés par aucune version : seule une base de
développement, une base d'essai d'un hôte qui épinglait un commit de `main`, ou une base de test, a pu en appliquer.
Comme pour la 2.3.0 (§ précédent), par qui exploite la base, jamais par la CI, à la racine d'un dépôt dont
`supabase/migrations/` porte `20261217105132_v3_0_0.sql` et plus aucun des douze fichiers, `DB_URL` posée comme au
§ « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les douze appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261211141649 20261215004835 20261215154439 20261215171049 20261215171246 20261215171311 20261215230016 20261216090923 20261216091000 20261216151041 20261217062640 20261217065217
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261217105132
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des douze dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 3.2.0

Les quatre fichiers d'origine de `20261218100938_v3_2_0.sql` (`20261218010758`, `20261218013706`, `20261218091116`,
`20261218094438`) n'ont été publiés par aucune version : seule une base de développement, une base d'essai d'un hôte
qui épinglait un commit de `main`, ou une base de test, a pu en appliquer. Comme pour la 3.0.0 (§ précédent), par qui
exploite la base, jamais par la CI, à la racine d'un dépôt dont `supabase/migrations/` porte `20261218100938_v3_2_0.sql`
et plus aucun des quatre fichiers, `DB_URL` posée comme au § « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les quatre appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261218010758 20261218013706 20261218091116 20261218094438
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261218100938
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des quatre dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 3.3.0

Les quatre fichiers d'origine de `20261219033238_v3_3_0.sql` (`20261218125549`, `20261218132840`, `20261218145420`,
`20261219002105`) n'ont été publiés par aucune version : seule une base de développement, une base d'essai d'un hôte
qui épinglait un commit de `main`, ou une base de test, a pu en appliquer. Comme pour la 3.2.0 (§ précédent), par qui
exploite la base, jamais par la CI, à la racine d'un dépôt dont `supabase/migrations/` porte `20261219033238_v3_3_0.sql`
et plus aucun des quatre fichiers, `DB_URL` posée comme au § « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les quatre appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261218125549 20261218132840 20261218145420 20261219002105
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261219033238
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des quatre dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 3.4.0

Les deux fichiers d'origine de `20261222080758_v3_4_0.sql` (`20261219133627`, `20261219173721`) n'ont été publiés par aucune
version : seule une base de développement, une base d'essai d'un hôte qui épinglait un commit de `main`, ou une base de
test, a pu en appliquer. Comme pour la 3.3.0 (§ précédent), par qui exploite la base, jamais par la CI, à la racine d'un
dépôt dont `supabase/migrations/` porte `20261222080758_v3_4_0.sql` et plus aucun des deux fichiers, `DB_URL` posée comme
au § « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les deux appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261219133627 20261219173721
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261222080758
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des deux dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 3.5.0

Les trois fichiers d'origine de `20261222165359_v3_5_0.sql` (`20261222142041`, `20261222144556`, `20261222150000`) n'ont été
publiés par aucune version : seule une base de développement, une base d'essai d'un hôte qui épinglait un commit de
`main`, ou une base de test, a pu en appliquer. Comme pour la 3.4.0 (§ précédent), par qui exploite la base, jamais par la
CI, à la racine d'un dépôt dont `supabase/migrations/` porte `20261222165359_v3_5_0.sql` et plus aucun des trois fichiers, `DB_URL`
posée comme au § « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les trois appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261222142041 20261222144556 20261222150000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261222165359
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des trois dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Avant la 3.6.0 : une équipe sans dossier

La partie 9 de `20261229101500_v3_6_0.sql` s'arrête, et le fichier entier avec elle, si une équipe n'a pas son propre dossier à l'adresse
de son slug (« team(s) without their own folder at the path of their slug »). Rien n'est alors écrit, mais la version ne se
monte pas. À compter avant, en lecture seule, sur la connexion d'administration (la RLS cacherait des lignes à une autre) :

```sql
select count(*) from platform.teams t
 where not exists (select 1 from platform.nodes n
                    where n.org_id = t.org_id and n.path = t.slug and n.owner_kind = 'team' and n.owner_team_id = t.id);
```

Zéro : la migration passe. Sinon, réparer chaque équipe d'abord (un dossier à elle à cette adresse, et son Contexte).

## Hôtes qui avaient appliqué une migration de la 3.6.0

Les neuf fichiers d'origine de `20261229101500_v3_6_0.sql` (`20261224113000`, `20261225084500`, `20261228043000`, `20261228165000`, `20261228180000`,
`20261228203000`, `20261229100000`, `20261229100500`, `20261229101000`) n'ont été publiés par aucune version : seule une
base de développement, une base d'essai d'un hôte qui épinglait un commit de `main`, ou une base de test, a pu en
appliquer. Comme pour la 3.5.0 (§ « Hôtes qui avaient appliqué une migration de la 3.5.0 »), par qui exploite la base,
jamais par la CI, à la racine d'un dépôt dont `supabase/migrations/` porte `20261229101500_v3_6_0.sql` et plus aucun des neuf
fichiers, `DB_URL` posée comme au § « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les neuf appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261224113000 20261225084500 20261228043000 20261228165000 20261228180000 20261228203000 20261229100000 20261229100500 20261229101000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261229101500
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des neuf dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 3.7.0

Les trois fichiers d'origine de `20261229133900_v3_7_0.sql` (`20261229130000`, `20261229133000`, `20261229133500`) n'ont été publiés par
aucune version : seule une base de développement, une base d'essai d'un hôte qui épinglait un commit de `main`, ou une base
de test, a pu en appliquer. Comme pour la 3.6.0 (§ « Hôtes qui avaient appliqué une migration de la 3.6.0 »), par qui exploite la
base, jamais par la CI, à la racine d'un dépôt dont `supabase/migrations/` porte `20261229133900_v3_7_0.sql` et plus aucun des
trois fichiers, `DB_URL` posée comme au § « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les trois appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261229130000 20261229133000 20261229133500
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261229133900
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des trois dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 4.0.0

Les onze fichiers d'origine de `20261229170900_v4_0_0.sql` (`20261229134000`, `20261229134500`, `20261229135000`, `20261229135500`, `20261229143000`, `20261229150000`, `20261229153000`, `20261229161500`, `20261229170000`, `20261229170300` et `20261229170500`) n'ont été publiés par aucune version : seule une base de
développement, une base d'essai d'un hôte qui épinglait un commit de `main`, ou une base de test, a pu en appliquer. Comme
pour la 3.7.0 (§ « Hôtes qui avaient appliqué une migration de la 3.7.0 »), par qui exploite la base, jamais par la CI, à la
racine d'un dépôt dont `supabase/migrations/` porte `20261229170900_v4_0_0.sql` et plus aucun des onze fichiers :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les onze appliquées** : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261229134000 20261229134500 20261229135000 20261229135500 20261229143000 20261229150000 20261229153000 20261229161500 20261229170000 20261229170300 20261229170500
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261229170900
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des onze dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 5.0.0

Les quatre fichiers d'origine de `20261229193100_v5_0_0.sql` (`20261229190000`, `20261229191000`, `20261229191500` et `20261229193000`) n'ont été publiés par
aucune version : seule une base de développement, une base d'essai d'un hôte qui épinglait un commit de `main`, ou une base de
test, a pu en appliquer. Comme pour la 4.0.0 (§ « Hôtes qui avaient appliqué une migration de la 4.0.0 »), par qui exploite la
base, jamais par la CI, à la racine d'un dépôt dont `supabase/migrations/` porte `20261229193100_v5_0_0.sql` et plus aucun des
quatre fichiers :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les quatre appliquées** : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261229190000 20261229191000 20261229191500 20261229193000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261229193100
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des quatre dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 6.0.0

Les trois fichiers d'origine de `20261230233100_v6_0_0.sql` (`20261230200500`, `20261230220000` et `20261230233000`) n'ont été publiés par aucune
version : seule une base de développement, une base d'essai d'un hôte qui épinglait un commit de `main`, ou une base de test, a
pu en appliquer. Comme pour la 5.0.0 (§ « Hôtes qui avaient appliqué une migration de la 5.0.0 »), par qui exploite la base,
jamais par la CI, à la racine d'un dépôt dont `supabase/migrations/` porte `20261230233100_v6_0_0.sql` et plus aucun des trois
fichiers :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les trois appliquées** : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261230200500 20261230220000 20261230233000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261230233100
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **La première forme de `20261230233000`** : ce fichier a changé avant d'être publié ; sa première forme donnait à
  `provider_authorizations` les colonnes `user_id` et `user_email`. **Avant la mise en service**, constater qu'aucune base qui
  dure ne l'a jouée, par cette lecture seule, qui ne rend aucune ligne sur une base saine :

  ```sql
  select a.attname from pg_catalog.pg_attribute a
    join pg_catalog.pg_class c on c.oid = a.attrelid join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'platform' and c.relname = 'provider_authorizations' and a.attname in ('user_id', 'user_email');
  ```

  Lue au catalogue, elle dit vrai sous tout rôle (`information_schema` cache les colonnes sans droit).

  Elle en rend une ou deux : ne rien réparer dans l'historique et ne pas mettre en service. Une base de test se recrée ; pour
  toute autre, qui l'exploite décide du sort des lignes, puis remplace la table par celle de la partie 3 du fichier de version.
- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des trois dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 7.0.0

Les six fichiers d'origine de `20261231133000_v7_0_0.sql` (`20261231090000`, `20261231100000`, `20261231110000`,
`20261231120000`, `20261231125000` et `20261231130000`) n'ont été publiés par aucune version : seule une base de développement,
une base d'essai d'un hôte qui épinglait un commit de `main`, ou une base de test, a pu en appliquer. Comme pour la 6.0.0
(§ « Hôtes qui avaient appliqué une migration de la 6.0.0 »), par qui exploite la base, jamais par la CI, à la racine d'un dépôt
dont `supabase/migrations/` porte `20261231133000_v7_0_0.sql` et plus aucun des six fichiers :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les six appliquées** : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261231090000 20261231100000 20261231110000 20261231120000 20261231125000 20261231130000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261231133000
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), chacune dans sa transaction, puis le cas précédent.

Les copies des six dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 7.1.0

Les sept fichiers d'origine de `20270102083000_v7_1_0.sql` (`20261231140000`, `20261231190000`, `20261231200000`,
`20261231201500`, `20270101120000`, `20270102060700` et `20270102080000`) n'ont été publiés par aucune version : seule une base
de développement, une base d'essai d'un hôte qui épinglait un commit de `main`, ou une base de test, a pu en appliquer. Comme pour
la 6.0.0 (§ « Hôtes qui avaient appliqué une migration de la 6.0.0 »), par qui exploite la base, jamais par la CI, à la racine d'un
dépôt dont `supabase/migrations/` porte `20270102083000_v7_1_0.sql` et plus aucun des sept fichiers :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les sept appliquées** : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261231140000 20261231190000 20261231200000 20261231201500 20270101120000 20270102060700 20270102080000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20270102083000
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), chacune dans sa transaction, puis le cas précédent.

Les copies des sept dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Revenir de la 7.1.0 au paquet 7.0.1

La base reste migrée et rien n'est à défaire, sauf une application OAuth à région. *Geste, dans la même livraison que le
retour* : remettre la version de `@otomata_tech/connectors` que l'application épinglait avant la 7.1.0 si elle a été montée, et
retirer de `registerConnectors` ce que la 7.0.1 ne connaît pas : `runners` et les connecteurs `host_session`, un `output.keep` sous un
autre, un tiers à régions. Le paquet 7.0.1 marche alors, à ces réserves près, chacune avec son geste :

- **Une application OAuth à région** (le choix de la région saisi avec le client) n'y est pas lue. *Geste, avant le retour* : faire
  déconnecter ses comptes, puis retirer l'application, jusqu'à ce que cette lecture rende zéro :

  ```sql
  select count(*) from platform.org_oauth_applications where address in ('com', 'eu');
  ```

- **Un compte connecté pendant le retour** par une application à adresse de connexion sera à reconnecter une fois revenu à la
  7.1.0. *Geste* : aucun, sinon prévenir ces personnes.
- **`transit purge` y exige de nouveau `PLATFORM_ADMIN_DATABASE_URL`.** *Geste* : la garder dans l'environnement de cette tâche
  tant qu'un retour reste possible.
- **Une ligne mise de côté** (réservée trois fois sans écriture) y est de nouveau servie, et la file reprend son ordre d'avant.
  Une écriture de la 7.0.1 ne remet pas le compte à 0 : la ligne se retrouve de côté une fois revenu à la 7.1.0. *Geste* : aucun,
  une écriture la remet en file.
- **Les sources d'une page** ne s'y voient plus et restent en base ; publier ou dupliquer une page les garde. Un export
  d'arborescence qui en porte (version 3 du format) n'y est pas importé. *Geste* : aucun.
- **La liste des effacements** continue de s'écrire en base, mais `erasures send`, `erasures replay` et la purge de la liste n'y
  existent pas. *Geste* : arrêter la tâche d'`erasures send`, et la reprendre au retour à la 7.1.0, sous 120 jours.
- **`org export` y refuse la base**, sans rien lire, et `grants check` sort en code 3, base plus récente. *Geste* : exporter depuis
  une installation du paquet 7.1.0 ; retirer `grants check` des étapes qui bloquent une livraison le temps du retour, et ne
  jouer aucun SQL qu'il propose.

## Revenir de la 7.0.0 au paquet 6.0.0

La base reste migrée, rien n'est à défaire, et aucun compte n'est débranché. *Geste, dans la même livraison que le retour* :
remettre la version de `@otomata_tech/connectors` que l'application épinglait avant la 7.0.0, et retirer de
`registerConnectors` un `agreementDetails` qui porte `note`. Avec la bibliothèque montée, la 6.0.0 refuse de démarrer si l'hôte
déclare Gmail (transfert) ou Nextmotion (`output.keep`) ; elle ne refuse pas PayFit, mais fait saisir à la main un réglage que la
7.0.0 lit chez le service. Salesforce, qu'elle refuse avec toute bibliothèque, se retire de la déclaration. Le paquet 6.0.0 marche alors, à ces réserves près, chacune avec son geste :

- **Le blocage posé par le client tient toujours, la base le garde**, mais la 6.0.0 ne le connaît pas : ouvrir ou reprendre un
  accès y est refusé sans dire pourquoi (`forbidden`, « You are not allowed to do this. » ; en ligne de commande, l'erreur de la
  base, `access_blocked`), et ni un écran ni une commande n'y permet de nouveau l'accès. `access own-org` y range l'organisation
  parmi celles de l'équipe sans signaler le blocage. *Geste* : attendre le retour à la 7.0.0 pour lever un blocage ; ne pas
  l'effacer en base.
- **Les connecteurs « sur ouverture » s'y montrent à tous.** La 6.0.0 ignore `onOpening` et `orgApplications` sans le dire.
  *Geste* : retirer ces connecteurs de la déclaration le temps du retour.
- **Les comptes connectés par l'application OAuth d'une organisation** y seraient renouvelés avec l'application de l'hôte, donc
  mis en erreur, et l'écran n'a plus la saisie de l'application. *Geste, avant le retour* : refermer et révoquer
  (`close_connector` avec `revoke`), ou faire déconnecter chaque personne, jusqu'à ce que cette lecture rende deux zéros :

  ```sql
  select (select count(*) from platform.accounts where application_id is not null) as comptes,
         (select count(*) from platform.pending_revocations) as revocations;
  ```

  Une autorisation encore à révoquer n'est plus redemandée au tiers par la 6.0.0.
- **Les commentaires marqués lus** y redeviennent non lus, à l'accueil comme dans l'email groupé ; les marques restent en base et
  servent de nouveau en 7.0.0. *Geste* : aucun.
- **Le contenu d'une écriture au journal** s'y montre de nouveau à qui a le niveau lecture sur la page. *Geste* : aucun, sinon
  abréger le retour.
- **Le connecteur simulé `mail`** y revient, avec les comptes qui restaient. *Geste* : aucun.
- **`org export` y refuse la base**, sans rien lire (« la base n'est pas celle que ce paquet connaît »), et `grants check` sort en
  code 3, base plus récente. *Geste* : exporter depuis une installation du paquet 7.0.0 ; retirer `grants check` des étapes qui
  bloquent une livraison le temps du retour, et ne jouer aucun SQL qu'il propose.

Les fichiers en transit écrits sous `transit/` s'y lisent, comme par tout paquet depuis la 3.6.0 ; ne pas revenir plus bas. Les
résumés d'espace privé réécrits par la migration gardent leur texte neuf.

## Revenir de la 6.0.0 au paquet 5.0.0

La base reste migrée, rien n'est à défaire, et aucun compte n'est débranché. *Geste, dans la même livraison que le retour* :
remettre `hostedTerms` et `consentNotices` dans `registerConnectors`, à la place d'`agreement`, en retirer `providers`, et la
version des connecteurs que l'application épinglait avant la 6.0.0. Le paquet 5.0.0 marche alors, à cinq réserves près, chacune avec son geste :

- **Les accords.** Celui donné avant la 6.0.0, à la même version, reste valable. Celui donné sous la 6.0.0 porte une empreinte
  que la 5.0.0 ne reconnaît pas. Pour un compte rattaché : il sert toujours à sa personne, et ses partages restent ; elle voit de
  nouveau le rappel du texte ; un partage neuf et une réactivation sont refusés (`terms_required`) ; qui l'emprunte n'a que les
  fonctions de `sharesKeep`, si l'hôte en nomme. *Geste* : elle accepte de nouveau, sur la page de connexion, sans rien
  rebrancher ; les deux accords restent au journal. Pour une clé ou un consentement, la 5.0.0 ne demande plus rien : l'accord donné
  reste sur le compte, même si une autre personne change la clé, et un consentement parti sous la 6.0.0 et revenu sous la
  5.0.0 se branche sans que le sien y soit rangé. *Geste, une fois revenu à la 6.0.0* : faire accepter le texte aux personnes que l'écran
  Connecteurs signale, et faire reposer les clés changées pendant le retour par qui les a changées.
- **Le prestataire d'un connecteur payé par la clé de l'hôte.** La 5.0.0 ne connaît pas `providers` : elle ne montre aucun texte,
  laisse ouvrir le connecteur à tout administrateur, à l'équipe plateforme sous accès en cours et à l'assistant de l'un d'eux, et
  ne garde pas le texte en vigueur ; le geste et son auteur sont au journal d'activité, douze mois. Les traces déjà gardées (`provider_authorizations`) restent. Un connecteur ouvert pendant le retour l'est
  encore sous la 6.0.0, qui ne redemande rien. *Geste, le temps du retour* : `hostCredentials` de ce connecteur rend `null` pour
  toute organisation qui ne l'avait pas ouvert ; l'appel y est refusé (`not_enabled`, `host_closed`). *Une fois revenu à la
  6.0.0* : bloquer puis débloquer ceux ouverts entre-temps, le texte se montre et la trace s'écrit.
- **Les connecteurs personnalisés.** Ceux enregistrés avec leurs conditions (`connector.terms`) restent servis ; la 5.0.0 refuse
  d'en enregistrer une version qui porte cette clé, et ses écrans n'ont ni la création ni les versions de la 6.0.0. Celui dont la clé
  part dans un en-tête dont le nom porte un tiret bas n'est plus servi : ses fonctions disparaissent, ses comptes et sa définition
  restent. *Geste* : attendre le retour à la 6.0.0, qui le sert de nouveau.
- **`org export` y refuse la base**, sans rien lire (« la base n'est pas celle que ce paquet connaît »), et `grants check` sort en
  code 3, base plus récente. *Geste* : exporter depuis une installation du paquet 6.0.0 ; retirer `grants check` des étapes qui
  bloquent une livraison le temps du retour, et ne jouer aucun SQL qu'il propose.
- **`transit purge` n'y efface plus les envois jamais confirmés**, et ceux déjà effacés ne reviennent pas. *Geste* : aucun ; ils
  partent de nouveau au premier passage de la 6.0.0.

## Revenir de la 5.0.0 au paquet 4.0.0

La base reste migrée, rien n'est à défaire. Le paquet 4.0.0 y marche, à trois réserves près, chacune avec son geste :

- **`journal purge` et `comments notify` y exigent la connexion d'administration.** *Geste, dans la même livraison que le
  retour* : remettre `PLATFORM_ADMIN_DATABASE_URL` dans l'environnement des deux tâches si elle en a été retirée, et ne l'en
  retirer qu'une fois le retour exclu.
- **`org export` y refuse la base**, sans rien lire (« la base n'est pas celle que ce paquet connaît »), `org import` y refuse
  une archive écrite par la 5.0.0, et `grants check` sort en code 3, base plus récente. *Geste* : exporter et importer depuis une
  installation du paquet 5.0.0 ; retirer `grants check` des étapes qui bloquent une livraison le temps du retour, et ne jouer
  aucun SQL qu'il propose.
- **Il ne montre ni les favoris, ni ce que l'assistant a lu**, que son email groupé cite de nouveau, et les descriptions de connecteurs qui portent
  `request.inlineFiles` ou `output.file.within` y sont refusées au démarrage. *Geste* : remettre la version des connecteurs que l'application
  épinglait avant la 5.0.0, et retirer `filePickers` de `registerConnectors`. Les favoris gardés reviennent avec la 5.0.0.

## Revenir de la 4.0.0 au paquet 3.7.0

La base reste migrée, rien n'est à défaire. Le paquet 3.7.0 y marche, à quatre réserves près, chacune avec son geste :

- **Il ignore ce que la 4.0.0 ajoute aux comptes hébergés** : ni texte à accepter, ni plafond d'envoi, ni liste des envois, ni
  texte avant un partage, ni compte jamais partagé, ni siège exigé à chaque appel. *Geste, dans la même livraison que le retour* : remettre la version
  des connecteurs que l'application épinglait avant la 4.0.0 (une description qui porte une clé neuve est refusée au
  démarrage, ou la clé ignorée), et fermer chaque connecteur hébergé qui envoie : son `hostCredentials` rend `null` pour toute
  organisation, l'appel est alors refusé (`not_enabled`, `host_closed`).
- **Il n'écrit pas l'empreinte des autorisations données chez un tiers**, et supprimer un compte n'y révoque rien. *Geste, une
  fois revenu à la 4.0.0* : faire reconnecter les comptes à consentement connectés pendant le retour (`provider_grant` nul,
  compte plus récent que le retour).
- **`journal purge` n'y efface plus** les accords ni les envois à leur terme. *Geste* : la passer une fois revenu à la 4.0.0,
  `oto-platform journal purge` avec les options de la tâche planifiée ; elle rattrape tout ce qui est échu.
- **`org export` y refuse la base**, sans rien lire (« la base n'est pas celle que ce paquet connaît »), et `grants check` sort
  en code 3, base plus récente. *Geste* : lancer `org export` depuis une installation du paquet 4.0.0 ; retirer `grants check`
  des étapes qui bloquent une livraison le temps du retour, et ne jouer aucun SQL qu'il propose.

## Hôtes dont la base porte une migration plus récente que celles d'une version

Une migration du paquet est datée du jour où elle est écrite, ou réunie dans le fichier de sa version, et non de sa
publication. Une base qui porte déjà une migration de l'hôte plus récente la voit refusée par `supabase db push`
(« Found local migration files to be inserted before the last migration on remote database ») : la pousser avec
`--include-all`, qui applique toute migration absente de l'historique, quelle que soit sa date. Avant, `--dry-run`
liste ce qui partira : rien d'autre que les migrations de la version, aucune migration de l'hôte laissée de côté exprès.

```bash
npx supabase db push --db-url "$DB_URL" --include-all --dry-run   # vérifier la liste à appliquer
npx supabase db push --db-url "$DB_URL" --include-all
```

Le SQL du paquet ne touche que `platform` : appliqué après les migrations de l'hôte, il ne change rien aux siennes.
`oto-platform migrations apply` ne bute pas sur la date : il applique déjà toute migration du paquet absente de
l'historique.

## Supprimer une personne

Aucune clé ne lie plus `platform` aux comptes de Supabase Auth : supprimer un compte depuis le
tableau de bord de Supabase laisse ses lignes. L'hôte l'oublie d'abord par `forgetPerson` (`/operator`, README du
paquet), sur la connexion d'administration de la base, puis supprime le compte. `forgetPerson` appelle
`platform.forget_user`, **jamais lancée à la main** : elle effacerait les comptes personnels sans révoquer leurs
autorisations chez les tiers, ni laisser de trace. Elle supprime ce que les clés supprimaient en cascade
(appartenances, équipes, règles nominatives, comptes personnels, `ctx`, accès et équipe plateforme),
met à nul ce qu'elles mettaient à nul (auteurs, responsable, journal), et supprime tout nœud dont la
personne est propriétaire, avec ce qui est dessous (fiche D19, option A). Un nœud d'un autre
propriétaire, une équipe ou une autre personne, rangé sous l'un des siens arrête tout (`23503`, les
chemins nommés) : la personne, ou un administrateur, le déplace d'abord. Rangé pendant l'oubli, il
l'arrête aussi : la suppression l'épargne et la clé `nodes_parent_id_fkey` refuse (`23503`) ; les
nœuds que la personne possède sont verrouillés le temps de l'oubli. Les tests (`createFixtures`) et
`pnpm test:cleanup` l'appellent directement, sur des personnes d'essai.

Ce qui reste après l'oubli : ses accords donnés avant de brancher un compte (`terms_agreements`), avec
son identifiant et son adresse, jusqu'à cinq ans après le débranchement, que l'oubli date ; trente jours
pour un accord qui n'a rien branché. `journal purge` les efface à leur terme ; `oto-platform agreements
read --by <email> --person <id>` les liste. Reste aussi l'adresse de la personne là où elle est une donnée et non une
référence : dans `invitations.email` (ses invitations, acceptées ou non), dans les cibles du
journal (`journal.target` : une invitation, un changement de membre, d'équipe ou de profil nomme la
personne par son email) et dans le journal admin. Un effacement complet au titre du droit à
l'effacement les traite à la main, ou par une story à venir. Le lexique (`lexicon`, depuis
`20260926110000`) ne garde pas les mots de ce que l'oubli supprime : `forget_user` reconstruit celui
de chaque organisation où partent des nœuds de la personne (fiche D19 A). Une suppression ordinaire
laisse ses mots, jamais affichés ; `select platform.lexicon_rebuild('<org>');`, par le rôle
d'administration, les retire.

## Commandes

- `pnpm migrations:sync` : copie chaque `.sql` d'ici vers `supabase/migrations/`. Le paquet fait
  foi : une copie qui diffère n'est pas écrasée, le script s'arrête en nommant le fichier et
  n'écrit rien.
- `pnpm check:migrations` : refuse tout objet créé ou modifié hors de `platform` et tout retrait
  (`drop`, `alter … drop column`, `rename`, `set not null`, `alter … type`), avec `fichier:ligne
  règle`. Seuls `drop policy|trigger|function if exists` juste avant la recréation du même objet
  passent, et une contrainte CHECK remplacée par une autre du même nom dans la même instruction
  (`alter table … drop constraint x, add constraint x check (…)`, sans `if exists`) : la revue
  vérifie que la nouvelle admet tout ce qu'admettait l'ancienne, sauf quand la migration contrôle
  d'abord, dans le même fichier, qu'aucune ligne ne contrevient à la nouvelle et s'arrête sinon
  (`20260928120000`, fiche D107 : `teams_slug_reserved` refuse désormais `private`) ; de même une clé étrangère
  remplacée par une clé du même nom (`add constraint x foreign key …`, M26) : la revue vérifie la
  décision qui change son action ; et un `drop index` d'un index unique connu des fichiers lus, quand le même fichier
  crée un index unique de la même table dont les clés couvrent toutes les siennes et en ajoutent (plus large, il admet
  toute ligne qu'admettait l'ancien : `20261114120000`, le libellé d'un compte unique par propriétaire). Refuse aussi une fonction de
  `platform` sans `revoke execute … from public` dans le même
  fichier (`function-execute-not-revoked`, fonctions de déclencheur exceptées), et ce qui
  attacherait de nouveau le schéma à Supabase ou à une extension que l'hôte refuse (E01-S09) : une
  clé vers `auth.users` (`auth-users-foreign-key`), une lecture de `auth.users` hors des trois
  fonctions propres à Supabase, `hook_before_user_created`, `oauth_pending_resource` et
  `oauth_clients_activity` (`auth-users-read`), une extension hors de `pg_trgm`, `unaccent` et
  `ltree` (`extension-not-allowed`). Tourne dans la CI avant le build ; `--file <chemin>` contrôle un
  fichier seul.
- Dans une application hôte, les mêmes commandes passent par la CLI du paquet :
  `pnpm exec oto-platform migrations sync --to supabase/migrations`, puis
  `pnpm exec oto-platform migrations check`. Les deux scripts ci-dessus l'appellent aussi.
- `pnpm exec oto-platform db prepare` (URL dans `PLATFORM_ADMIN_DATABASE_URL`, ou `--db-url <url>` sans mot de
  passe) : la préparation d'un hôte neuf (ci-dessus).

## Règles

Les règles datées d'une migration de la chaîne (« depuis `2026…` ») citent le fichier que l'archive
garde ; la ligne de base V1 les porte toutes.

- **`accounts` : grants de colonnes.** `secret_ciphertext` n'est jamais accordée en lecture à
  `authenticated` ; `select *` est refusé, les services listent leurs colonnes. Toute colonne
  ajoutée à `accounts` doit être ajoutée au `grant select (…)` dans sa migration, et, depuis
  `20261017090000` (insertion colonne par colonne, `linked_id` et `linked_at` exclus), au
  `grant insert (…)` ; vérifié sur base par `tests/integration/droits-colonnes-comptes.test.ts`, qui nomme
  la colonne fautive. Depuis `20261017150000`, `health` ne s'insère ni ne se met à jour par `authenticated` : la
  marque d'un compte s'écrit par `mark_account` seule.
- **Une migration régénère `droits/platform.json`.** La table des droits du paquet
  (`packages/plateforme/droits/platform.json`, publiée) liste ce que les migrations accordent sur `platform` à
  `anon`, `authenticated`, `platform_server` et `PUBLIC`, chaque objet du schéma, et la dernière migration
  qu'elle couvre. Une migration qui change un droit, crée ou retire un objet, ou s'ajoute simplement, la régénère
  dans sa pull request : `pnpm droits:generer` (une base neuve sur le Postgres du poste), diff relu. Vérifié par
  `tests/integration/droits-du-paquet.test.ts` (la base de test contre le fichier, chaque droit manquant ou en trop
  nommé) et `tests/unit/droits-du-paquet.test.ts` (`derniere_migration`) ; `scripts/reunir-migrations.mjs` met
  `derniere_migration` à jour à la réunion d'une version. Un droit de `supabase_auth_admin` se régénère sur une base
  où ce rôle existe (en-tête de `scripts/droits-generer.mjs`).
- **Rollback en commentaire** en fin de fichier (`-- ROLLBACK:`), dans l'ordre inverse de
  création ; il ne s'exécute jamais depuis le paquet.
- **`anon` a l'usage du schéma** (depuis E02-S01, pour atteindre `org_by_host`) : toute fonction
  créée révoque `EXECUTE` à `public` (et à `anon`) puis l'accorde au rôle voulu. Une fonction qui
  garderait le défaut de Postgres (`EXECUTE` à `public`) deviendrait appelable sans session.
  Appliquée par `pnpm check:migrations` (`function-execute-not-revoked`) ; une fonction de
  déclencheur, inappelable seule, en est exemptée.
- **Une redéfinition n'élargit pas le droit d'exécuter** : `check:migrations` suit, de fichier en
  fichier, qui a `EXECUTE` sur chaque fonction (par sa signature), comme Postgres l'applique
  (`create or replace` garde le droit ; recréée après `drop`, elle s'exécute par `public`), et refuse
  le fichier qui redéfinit une fonction existante et la laisse exécutable par un rôle de plus
  (`function-execute-widened`). Un élargissement voulu : un `grant` seul, dans une migration qui ne
  redéfinit pas la fonction.
- **La garde de l'arbre ne contrôle que la structure** (`nodes_guard`, depuis `20260927200000` ;
  ADR-012 § 3) : chemin, cycle, dossier `private` (`perso` jusqu'à `20260928120000`) et nœud Contexte immobiles, espace personnel et son
  propriétaire, pour tout écrivain ; les droits sont décidés par le service avant sa requête. Une
  fonction `security definer` qui écrit dans `nodes` porte donc elle-même l'isolation de son appelant.
- **La garde de l'arbre contrôle le chemin avant tout** (depuis `20260924120300`) : `lpath` est
  une colonne générée (`text2ltree`), calculée après les déclencheurs `BEFORE` et avant les
  contraintes `CHECK`. Une règle nouvelle sur le chemin s'écrit dans `nodes_guard`, en tête, pas
  seulement dans la contrainte de `path` (`database-patterns.md § Migrations`).
- **RLS d'isolation : l'appartenance à l'organisation et les invariants ; les droits sont décidés
  par les services (E01-S07)** (depuis `20260924150000`). Une policy n'appelle ni `node_level`,
  `node_level_for`, `account_level`, `account_level_for`, ni `is_org_admin`, ne lit pas le responsable
  d'une équipe (`team_members.role` depuis `20260929090000`), et n'appelle `is_staff()` que pour une portée plateforme
  (`platform_staff`, lecture de `platform_grants` et d'`admin_journal`, écriture du journal admin) ;
  elle garde l'attribution à `auth.uid()`, l'état d'une ligne, la cohérence d'organisation entre
  colonnes et la structure de l'arbre. Depuis `20261019150000` (suppressions), `20261020190000` (ajouts et
  modifications) et `20261021090000` (nœuds), sauf les policies qui reprennent le rôle ou le niveau exigé par leur
  service (liste fermée `ROLE_REQUIRED`) ; la mise à jour d'un nœud, dont une policy ne distingue pas les gestes, est
  jugée par le déclencheur `nodes_gesture_guard`. Les fonctions `security definer` qu'une session exécute et qui écrivent
  un nœud, ses blocs ou son brouillon exigent de même le niveau de leur service (`20261021100000`, liste fermée
  `LEVEL_REQUIRED_FUNCTIONS`). Vérifié sans base par `tests/unit/rls-policies.test.ts`.
- **Une sous-requête de policy ne revient jamais sur une table dont Postgres développe déjà les
  policies**, directement ou par une autre table (depuis `20260924150100`) : sous l'isolation, les
  policies de lecture portent une sous-requête (`(select platform.member_orgs())`), et Postgres
  refuse alors la commande entière (`42P17`). Vérifié sans base par
  `tests/unit/rls-policies.test.ts` (`supabase-patterns.md § RLS Patterns`).
- **Une policy de lecture, et le `with check` d'une mise à jour, portent sur les colonnes de la
  ligne, pas sur son id** (`nodes_select_level`, `accounts_select_member`,
  `accounts_update_admin`) : un `insert … returning` évalue la policy de lecture sur la ligne à
  écrire, avant qu'elle n'existe, et le `with check` d'une mise à jour, relu par l'id, verrait la
  ligne d'avant (`supabase-patterns.md § RLS Patterns`).
- **`nodes` : insertion et mise à jour colonne par colonne** (depuis `20261021110000`). L'ajout n'accorde que les
  colonnes d'`insertNode`, la mise à jour que celles des services qui écrivent sous une session (déplacement,
  restauration, propriétaire, position, corbeille) ; une colonne ajoutée qu'un service doit écrire s'ajoute au
  `grant insert (…)` ou au `grant update (…)` dans sa migration ; vérifié sur base par
  `tests/integration/role-dans-la-creation.test.ts` et `tests/integration/role-du-serveur.test.ts`.
- **`accounts` : mise à jour colonne par colonne** (depuis `20260924120200`). `id`, `org_id`,
  `created_at` et `updated_at` ne sont pas accordées ; une colonne ajoutée qu'un service doit
  modifier s'ajoute au `grant update (…)` dans sa migration.
- **`teams` : mise à jour de `name` et `lead_user_id` seulement** (depuis `20260924120400`). Le
  slug est le chemin du dossier de l'équipe (P39) et ne change pas, l'organisation non plus ; une
  colonne ajoutée qu'un service doit modifier s'ajoute au `grant update (…)` dans sa migration. Depuis
  `20260929090000`, le service n'écrit plus `lead_user_id` : une écriture héritée devient un rôle `lead`
  (`teams_lead_sync`), la colonne revient à `null` (retrait en 1.1).
- **Un niveau calculé dans un espace personnel ne compte que les règles de l'espace**
  (`node_level_for`, depuis `20260924120400`) : une fonction qui calcule un droit en remontant
  l'arbre s'arrête au nœud qui porte le propriétaire personnel (D5, H61).
- **Blocs** (depuis `20260924130000`, ADR-011) : par l'API, l'état publié d'un document ne s'écrit
  que par `publish_node` ; l'outillage à la clé de service (import, E09-S04) écrit en confiance,
  ADR-006 § 3 ; une ligne de tableau s'écrit publiée (pas de brouillon de lignes) ;
  `blocks.org_id` est posé par `blocks_guard` depuis le nœud, `blocks.id` n'est jamais fourni par
  l'API (privilèges de colonnes).
- **Un numéro de ticket se lit dans `feedback.number`**, posé par organisation sous verrou (classe
  7201), jamais dans `id`.
- **Index GIN en `fastupdate = off`** : sans liste d'attente, le planificateur garde l'index après
  une insertion en masse (`database-patterns.md § Indexes`).
- **Une recherche sur une table sous RLS passe par une fonction `security definer` qui applique la
  visibilité** (`search_content`, par `node_level_for`) : sous une policy, `@@` et `%>` s'évaluent
  sans index (`supabase-patterns.md § RLS Patterns`). `route_candidates` aussi, depuis
  `20260926110000`.
- **Le lexique ne s'écrit que par le paquet** (depuis `20260926110000`) : les mots d'un nœud ou d'un
  bloc publié y entrent par ses déclencheurs pour tout écrivain, outillage et import compris, dans
  l'ordre des mots ; `lexicon_rebuild(org)` le reconstruit, appelée par la migration et par
  `forget_user` ; aucune écriture accordée, une lecture qui ne rend aucune ligne à `authenticated` ;
  seule `lexicon_fix` le lit (depuis `20260930100000`, partie E11-S04), pour `search_content` et `route_candidates`.
  Jamais exporté (`NEVER_EXPORTED`), il se reconstruit à l'import.
- **Aucune fonction ne lève `40001`** (depuis `20260924130100`) : PostgREST rejoue sans fin une
  transaction en échec de sérialisation ; un conflit de révision lève `PT409`.
- **Un bloc `draft` ne s'écrit sous un jeton qu'avec son brouillon** (depuis `20260924140000`) :
  `blocks_lock_draft` exige la ligne `node_drafts`, verrouillée, et avance `node_drafts.updated_at`,
  le tampon que `publish_node` compare ; une écriture pendant une publication, ou après, rend `PT409`.
  L'outillage à la clé de service écrit en confiance.
- **`platform_grants`, `admin_journal` : insertion colonne par colonne** (depuis `20260924140000`).
  Les dates (`granted_at`, `revoked_at`, `ts`), l'id et l'issue d'un accès ne sont pas accordés, ni
  `user_email` et `user_name`, copies que la base pose (`platform_grants_identity_copy`, E01-S09) ;
  une colonne ajoutée qu'un service doit écrire s'ajoute au `grant insert (…)` dans sa migration.
- **`platform_grants` : lecture colonne par colonne** (E01-S09, `20260926023000`). `user_email` et
  `user_name` ne sont pas accordées en lecture à `authenticated` : seule `platform_access_directory`
  les sert, aux administrateurs et à l'équipe plateforme (fiche D2) ; `select *` est refusé, les
  services listent leurs colonnes. Une colonne ajoutée qu'un service doit lire s'ajoute au
  `grant select (…)` dans sa migration.
- **`members` : insertion et mise à jour colonne par colonne** (depuis `20260925100000`). `email`,
  `name` et `last_sign_in_at` sont des copies, écrites par la base seule (`accept_invitations` depuis
  la session, `members_identity_copy` pour une personne qui s'inscrit elle-même) et par l'outillage à
  la clé de service, qui les passe (E01-S09) ; une colonne ajoutée qu'un service doit écrire s'ajoute
  aux `grant insert (…)` et `grant update (…)` dans sa migration.
- **Une fonction appelée par PostgREST qui gagne un paramètre garde l'ancienne signature** (depuis
  `20260924140000`, `publish_node`) : la nouvelle surcharge prend le paramètre sans défaut, pour
  qu'aucun jeu de noms d'arguments ne désigne les deux, et l'ancienne l'appelle.
- **Portable, sur Supabase comme sur un Postgres nu** (E01-S09) : aucune clé ni lecture vers
  `auth.users` (une personne est un `uuid` ; son email et son nom sont des copies), aucune extension
  hors de `pg_trgm`, `unaccent` et `ltree` (appliqué par `pnpm check:migrations`) ; `updated_at`
  avance par `platform.set_updated_at()`, jamais par `moddatetime` ; un privilège accordé à
  `service_role` ou à `supabase_auth_admin`, rôles que seul Supabase porte, s'accorde dans un bloc
  `do` qui vérifie d'abord que le rôle existe (comme à la fin de la ligne de base) : ailleurs, le job
  `bare-postgres`, qui applique toutes les migrations sur un Postgres nu, échoue.
- **Une table qui porte une colonne de personne** (`user_id`, `created_by`…) **entre dans
  `forget_user`** dans la migration qui la crée : suppression de la ligne, mise à nul de la colonne ou
  retrait avec l'espace personnel, selon ce qu'aurait fait une clé vers le compte. Les 31 colonnes
  d'E01-S09 sont contrôlées par le test d'AC6 (`tests/integration/portabilite-schema.test.ts`), une
  colonne nouvelle par la revue du diff de sa migration.
