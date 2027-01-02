# @otomata_tech/oto_platform

La plateforme MCP d'entreprise, en paquet npm : écrans, API, serveur MCP à six outils figés,
services et migrations du schéma Postgres `platform`. Elle s'installe dans une application Next
(App Router) adossée à Supabase, qui monte ses routes. Le paquet est publié en sources TypeScript,
sans étape de build, sous licence MIT.

## Les faces

| Face | Export | Rôle |
|------|--------|------|
| `ui/` | `@otomata_tech/oto_platform/ui` | Écrans et composants, portés d'oto-frontend ; jamais `server/`, `migrations/`, client DB ; un fichier de réexports seuls, que l'hôte déclare dans `optimizePackageImports` (installation, étape 3) |
| `ui/public/image-de-partage.tsx` | `@otomata_tech/oto_platform/share` | Image et métadonnées de partage (`ImageDePartage`, `TAILLE_DE_PARTAGE`, `metadonneesDePartage`), sans module client : pour les fichiers de métadonnées et les layouts |
| `schemas/` | `@otomata_tech/oto_platform/schemas` | Schémas Zod (`zod/v4`) partagés par toutes les faces, `ui/` compris ; Zod pur, aucune autre face ni client DB (frontière ESLint) |
| `mcp/` | `@otomata_tech/oto_platform/mcp` | Six outils, ctx, routage, prompts ; instructions et descriptions statiques |
| `api/` | `@otomata_tech/oto_platform/api` | Route handlers `/api/platform/*` : adaptateurs des services |
| `server/` | `@otomata_tech/oto_platform/server` | Services : la seule porte d'écriture (Zod → droits → écriture → journal) |
| `migrations/` | `@otomata_tech/oto_platform/migrations/*` | SQL du schéma `platform`, additif, copié par l'application hôte |
| `cli/` | commande `oto-platform` | Copie et contrôle des migrations dans l'application hôte ; préparation d'une base (`db prepare`) ; bundle du widget avec les vues de l'ERP (`widgets build`) ; purge du journal (`journal purge`) ; lecture des accords donnés avant un branchement et leur compte (`agreements read`, `agreements count`) ; purge des fichiers en transit échus (`transit purge`) ; email groupé des commentaires (`comments notify`) ; suppression, export et import d'une organisation (`org delete`, `org export`, `org import`) ; purge d'une version de connecteur privé (`private-connector purge-version`) ; activation d'un connecteur dans une organisation (`connectors activate`) |
| `cli/operator.mjs` | `@otomata_tech/oto_platform/operator` | Gestes d'un opérateur, dans un script de l'hôte qui déclare ses connecteurs : supprimer une organisation, oublier une personne, en révoquant leurs autorisations chez les tiers (`deleteOrganization`, `forgetPerson`) ; exporter une organisation ou une personne avec la liste de ses envois (`exportOrganization`) |
| `widgets/` | `@otomata_tech/oto_platform/widgets` | Widget routeur dans la conversation (sources construites par Vite) ; l'export ne porte que les types d'une vue de l'ERP (`ErpView`, `ErpViewProps`) |

## Règle de dépendance entre faces

`ui/` → `schemas/` seulement : il reçoit ses données par props et appelle `api/` par HTTP (même
origine) ; `api/` et `mcp/` → `server/` et `schemas/` ; `server/` → la base et, plus tard, le
service connecteurs ; `schemas/` n'importe aucune autre face ; `migrations/` n'est importé par
personne. La frontière de `ui/` est appliquée par ESLint avec un test, comme celle de `server/`,
`api/` et `mcp/`, qui n'importent `@supabase/*` que dans `server/oauth.ts` et `server/invitations.ts`
(consentement OAuth, lien magique). `server/` parle à la base par sa propre connexion
(`PLATFORM_DATABASE_URL`), sous l'appelant vérifié que l'hôte lui passe ; le client Supabase de l'hôte
reste pour ses propres pages. Le paquet n'importe jamais le code de l'hôte. Une page de l'hôte qui
appelle un service construit ce client par `createPlatformDb({ caller })` : l'appelant vérifié de la
session, sous lequel tournent les services (`db.tx`, la seule face du client ; `accessToken`, que les
versions antérieures demandaient, est accepté et n'est plus lu). Sur Supabase Auth, `{ userId, email, name }` du
compte de la session (`callerName(user)` pour le nom, jamais une valeur de repli) ; avec un émetteur
OIDC, `{ issuer, issuerKind: "oidc", subject, email, name }` de l'`id_token` validé (`issuer` :
`PLATFORM_OIDC_ISSUER` telle quelle, l'email seulement vérifié), que la base traduit en identifiant
interne à la première requête (`identity_for_caller`). `resolveIdentity(db, host, { email })` lit cet
identifiant dans la session.

## Installer dans une application

Pour une application Next 15 (App Router) sur Supabase.

1. Installer une version exacte ; Renovate la fera monter ensuite :

   ```bash
   pnpm add @otomata_tech/oto_platform@<version exacte>
   ```

   Dépendances pairs, à installer dans l'application : `next` 15, `react` et `react-dom` 19,
   `@supabase/supabase-js` 2, `@phosphor-icons/react` 2, `zod` 3 (3.25 au moins),
   `react-hook-form` 7 (7.55 au moins), `@hookform/resolvers` 5, `@tiptap/react` 3.35.2 (exacte). La liste qui fait foi est
   `peerDependencies` dans le `package.json` du paquet. Seules `zod` et `@otomata_tech/connectors` y sont
   obligatoires : les autres, que demandent les écrans et le mode Supabase, sont facultatives, et le
   gestionnaire de paquets ne les installe pas d'office ; une application Next les déclare dans ses
   dépendances.

   Hôte Node sans Next (un serveur Fastify, sans les écrans) : `zod` et `@otomata_tech/connectors`
   suffisent ; les faces `server`, `mcp`, `api` et `schemas` se chargent sous `tsx`
   (`node --import tsx server.ts`) ou par un bundler qui transpile le paquet sous `node_modules`
   (Node seul refuse d'y retirer les types). `PLATFORM_DATABASE_URL` se lit à la première transaction ; un semeur
   s'en passe en fournissant sa connexion postgres.js, `createPlatformDb({ caller, sql })` (rôle `platform_app`, TLS
   hors de la machine locale, sans `transform`, `types` ni `fetch_types: false`), que le script ferme lui-même ;
   les migrations s'appliquent par `oto-platform migrations apply` (section « Migrations ») ; les portes HTTP
   (MCP, MCP admin, découverte OAuth, API, fichiers) se montent toutes par `createPlatformHandler` de la face
   `api`, un gestionnaire `(Request) => Promise<Response>` (`docs/exploitation/installer-un-hote.md`, exemple Fastify).

2. pnpm 12 refuse d'installer une version publiée trop récemment (`minimumReleaseAge`). Pour
   recevoir chaque version dès sa publication, exclure le paquet de ce délai dans le
   `pnpm-workspace.yaml` de l'application :

   ```yaml
   minimumReleaseAgeExclude:
     - "@otomata_tech/oto_platform"
   ```

3. `next.config.ts` : le paquet est publié en sources TypeScript, Next le transpile ; et Next réécrit
   chaque import de `@otomata_tech/oto_platform/ui` vers le module de l'export nommé. Sans cette
   réécriture, un layout ou une page qui importe de `/ui` charge le code client de tous les écrans
   (éditeur, zod) : 337 kB de JavaScript sur `/login`, 151 kB avec elle. Le sous-chemin exact : le nom
   du paquet seul ne couvre pas `/ui`.

   ```ts
   transpilePackages: ["@otomata_tech/oto_platform"],
   experimental: { optimizePackageImports: ["@otomata_tech/oto_platform/ui"] },
   ```

4. `src/app/globals.css`, après `@import "tailwindcss";` : Tailwind lit les classes des écrans
   du paquet, et leurs tokens se chargent une fois.

   ```css
   @source "../../node_modules/@otomata_tech/oto_platform/ui";
   @import "@otomata_tech/oto_platform/ui/styles.css";
   ```

5. Variables d'environnement de l'application : `NEXT_PUBLIC_SUPABASE_URL`,
   `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_SITE_URL`. Jamais de clé service dans
   l'application : le paquet travaille sous l'appelant vérifié de la session, sous RLS.

   Et `PLATFORM_DATABASE_URL`, la connexion du serveur du paquet à la base (port de base, ADR-012),
   **exigée dès la version qui passe un premier service en SQL** ; sans elle, ces services lèvent
   `PlatformConfigError`. Avant : une fois, `oto-platform db prepare` sur le projet (section
   « Installer sur un Postgres sans Supabase », point 2 : sur Supabase, elle ne crée que les rôles
   `platform_app` et `platform_server`). La valeur : l'URL du pooler en mode transaction (port 6543, utilisateur
   `platform_app.<ref du projet>`, mot de passe de `PLATFORM_APP_PASSWORD`), dans l'environnement
   serveur de l'application seulement, jamais en `NEXT_PUBLIC_`. Le rôle `platform_app` ne peut que
   devenir `authenticated`, `anon` ou `platform_server` : chaque requête porte l'appelant vérifié, sous RLS ;
   `platform_server` (`nologin`, membre d'`authenticated`) écrit en plus ce que le serveur seul affirme (marque
   d'un compte, compte lié chez un tiers, fichier prêt, état d'un compte). TLS est
   exigé hors de la machine locale.

   Et `PLATFORM_VAULT_KEY` dès qu'un compte réel de connecteur se pose (« Connecteurs réels et coffre »),
   `PLATFORM_PSEUDONYM_KEY` dès que vous déclarez vos personnes (« Pseudonymiser les personnes »).

6. Routes à monter : celles de `src/app/` de l'application de base du dépôt
   [`oto-now/oto-core`](https://github.com/oto-now/oto-core), qui en est la
   référence. Les écrans s'y montent à l'un des trois niveaux de « Monter les écrans ».

   Connexion par Google ou Microsoft : le paquet ne la fournit pas. En mode OIDC, l'émetteur la propose ; en
   mode Supabase, reprenez de l'application de base `src/app/(auth)/login/`, `src/app/auth/callback/route.ts`,
   `src/lib/actions/auth.ts` (`connexionFournisseurAction`), `src/lib/supabase/fournisseurs.ts` et, pour accepter
   l'invitation au retour, `src/lib/plateforme/session.ts` (`acceptPendingInvitations`). Avec Microsoft, bornez les
   tenants admis ou exigez un domaine vérifié : l'admission se fie à l'email du compte.

   Toute adresse est en anglais (routes, paramètres, ancres), quelle que soit la langue de l'écran ; le
   préfixe de l'API des écrans est `PLATFORM_API_PREFIX` (`/api/platform/`, `@otomata_tech/oto_platform/schemas`),
   que la porte, le client des écrans et les liens de fichiers lisent : la route de l'hôte se monte sous lui.

   Routes de `/api/platform/*` des gestes du rail et du partage public, servies par la même route
   de l'hôte :
   - `GET nodes/view?path=|id=` : la page entière d'un nœud (`NodeView` de `loadNode`), pour un hôte dont les écrans
     lisent par l'API. `GET nodes`, `nodes/links`, `nodes/export`, `nodes/revision`, `rules` et `trash/impact` prennent
     aussi `?id=` (l'identifiant stable) à la place de `?path=`, exactement l'un des deux ; un identifiant inconnu ou
     illisible est refusé comme un chemin inconnu (`not_found`). L'arbre, la recherche, l'accueil et les liens rendent
     l'`id` de chaque nœud.
   - `GET nodes/tree` : l'arbre visible de la personne, chaque nœud avec `level` (1 lire, 2 écrire, 3 gérer). `?root=<chemin>`
     sert le sous-arbre de ce nœud ; sans elle, `favorites` porte les chemins des favoris de l'appelant (une racine illisible ou inconnue : `not_found`) ; `?include=rules,file,links` ajoute à
     la demande les règles propres du nœud (`{ general, teams: [{ id, name, level }], people }`, sans nom de personne,
     `null` sans règle propre), le fichier d'une page réduite à un bloc `file` publié (`{ id, name, mime, size }`) et les
     liens sortants publiés d'une procédure vers les nœuds lus (`[{ id, path }]`, `null` hors d'une procédure) ;
     `?include=teams` ajoute, à côté de l'arbre, `teams` (les équipes de l'organisation par nom, `[{ slug, name }]`) et
     `memberOf` (les dossiers des équipes de la personne), que le rail relit avec son arbre.
   - `GET nodes/describe?ids=<id>,<id>` : un lot de 100 identifiants au plus (au-delà, ou un identifiant mal formé :
     `invalid_arguments`), `{ nodes }` dans l'ordre demandé. Chacun porte l'état de `node.describe` (`state` : `present`,
     `trashed` ou `missing` ; `can_read`) ; un nœud illisible vaut `missing`, comme un inconnu. Un nœud `present` porte
     aussi `kind`, `path`, `title`, `summary`, `updatedAt`, `updatedByName`, `childrenCount` (ses enfants lus), `level`,
     `rules` et `file` (les formes de l'arbre). En processus : `describeNodesForScreen` (face `server`).
   - `GET home?tab=recent|viewed&scope=me|teams|org&offset=` : une page de la carte « Reprendre » (`homeContents`),
     chaque ligne avec `updatedByName` (le nom de l'auteur de la dernière modification, celui que sa page montre). Filtres :
     `root=<chemin>` (le sous-arbre de ce nœud, lui compris ; une racine illisible ou inconnue : `not_found`),
     `kinds=page,procedure` (les genres gardés), `author=<id d'une personne>` (l'auteur de la dernière modification) et
     `limit=` (de 1 à 20, 20 par défaut ; au-delà : `invalid_arguments`).
   - `GET home/procedures?limit=` : les procédures utiles de la personne (`usefulProcedures`), `{ procedures: [{ id, path,
     title }] }`, 10 par défaut, 20 au plus.
   - `GET search?q=` : `{ matches: [{ id, path, kind, title, snippet }], more }`, les trois nœuds que `find` sert en
     détail. `kind=page|procedure|table` (le `type` de `find`, Contextes compris dans `page`), `root=<chemin>` (filtré sur
     les nœuds trouvés ; une racine illisible ou inconnue : `not_found`) et `limit=` (de 1 à 20 ; au-delà de trois, les
     nœuds suivants de `find`, treize au plus, sans extrait). `absent`, seulement quand il y en a : les mots de `q`
     qu'aucun de ces nœuds trouvés ne porte (ceux du sous-arbre avec `root`, `limit` ou non) ; ils n'en sont que proches.
   - `GET nodes/links?path=|id=` : liens sortants et entrants d'un nœud (« Contenus liés »), avec l'`id` et le `kind`
     du nœud lié (`null` pour un lien sans cible) ; ses sources publiées (`sources`, `sources_total`, `sources_hidden` : le nombre de
     celles que la personne ne lit pas) et les pages qui le citent comme source (`cited_as_source_by`, son total).
   - `GET nodes/cited-by?path=|id=&continue_from=` : ces pages citantes, 20 par réponse (`pages`, `total`), à partir de
     `continue_from`, rendu quand d'autres suivent.
   - `GET nodes/impact?path=&new_path=` : qui gagne, perd ou change d'accès si le nœud se déplace ; `pass`, vers le
     dossier d'une équipe ou de Tout le monde dont il n'a pas l'espace, le passage proposé dans cet espace
     (`{ space, name, viewers, gained, heirs, blocked }`), sinon `null`. `POST nodes/move` `{ path, new_path, space? }` :
     `space: "destination"` le fait passer dans l'espace de son nouveau parent avec ses descendants du même espace ; la
     réponse porte `space` (`{ space, changed, followed }`).
   - `GET nodes/space?path=&space=` et `POST nodes/space` `{ path, space }` : « Changer d'espace », vers `everyone`,
     `team:<slug>` ou `private` (le Privé de l'appelant), aux règles d'un transfert ; l'aperçu rend `{ path, unchanged,
     viewers, gained, heirs }`, le geste `{ path, changed }`. En processus : `spaceChangeImpact`, `changeSpace`.
   - `GET nodes/team?folder=&name=&organisation_reads=true|false` et `POST nodes/team` `{ folder, name?, organisation_reads? }` :
     « Transformer en équipe », d'une page de Tout le monde, à l'administrateur ; l'aperçu dit qui gagne, perd ou change
     d'accès (`TeamFromFolderImpact`), le geste rend `{ team: { id, slug, name, folder, contents } }`. En processus :
     `folderTeamImpact`, `teamFromFolder`.
   - `POST nodes/position` `{ path, after }` : range un nœud juste après un frère (`null` : en tête).
   - `POST nodes/favorite` `{ path, favorite }` : garde le nœud dans les favoris de l'appelant, ou l'en retire (100 au plus,
     `conflict` au-delà). Privé : aucune ligne de journal. En processus : `setNodeFavorite`.
   - `POST nodes/duplicate` `{ path }` : copie le nœud et son sous-arbre, juste après lui, et rend l'`id` de la copie ; les fichiers joints
     que ses blocs publiés citent sont copiés sous des identifiants neufs (objets copiés dans le bucket). `sources_hidden` : le nombre
     de sources reprises que la personne ne lit pas, absent sans elles.
   - `POST nodes/access` `{ path, access, level? }` : accès général, `organisation` (niveau `read`,
     `write` ou `manage`, `read` par défaut ; `manage` à l'administrateur) ou `restricted`.
   - `GET nodes/rules/impact?path=|id=&rules=<JSON>&align=<id>,<id>` : l'aperçu d'un « pour qui » sur le nœud et ceux à
     aligner (100 au plus), sans rien écrire. `rules` : `{ general, teams: [{ id, level }], people? }` ou `null`. Rend
     `{ nodes, changes, organisation: { gained, lost }, teams: { gained, lost }, people: { gained, lost, changed },
     inheriting, inheritingTotal, blocked }` : les équipes par leur nom, les personnes comptées, jamais nommées ; les
     sous-pages lues qui suivent ; les nœuds qui bloqueraient l'écriture.
   - `PATCH nodes/rules` `{ nodes: [{ path|id, rules }] }` : écrit le jeu de règles propres de chaque nœud (100 au plus ;
     `people` absent, celles des personnes restent ; `rules: null`, aucune règle propre), **tout ou rien**. Un nœud
     non géré, introuvable (illisible compris) ou une règle refusée : rien n'est écrit, `error.details.blocked` nomme
     chaque nœud (`{ id, path, code, message }`). Réussi : `{ nodes: [{ id, path, before, rules, changed }] }` ; renvoyer
     `before` par le même `PATCH` annule. En processus : `nodeRulesImpact`, `setNodesRules` (face `server`).
   - `GET trash`, `POST trash` `{ path }`, `POST trash/restore` `{ path }` : la corbeille (30 jours) ; la
     purge supprime aussi les fichiers joints des nœuds purgés et leurs objets.
   - `GET shares?path=`, `GET shares`, `POST shares` `{ path, include_children? }`, `DELETE shares/<id>` :
     les liens publics d'un nœud, ceux de l'organisation (administrateur).
   - `GET public/<jeton>?path=` : la lecture publique d'un lien, **hors session** (la route de l'hôte la
     passe au paquet sans jeton), toujours `X-Robots-Tag: noindex, nofollow` ; la page `/p/<jeton>` de
     l'hôte peut aussi appeler `readPublicNode` directement.

   Aperçu d'un lien collé dans une messagerie (E11-S21) : `app/opengraph-image.tsx` rend
   `new ImageResponse(<ImageDePartage donnees={await shareImageData(requestHost(await headers()))} />, TAILLE_DE_PARTAGE)`
   (l'organisation de l'adresse seule), `app/p/[jeton]/share-image/[[...chemin]]/route.tsx` la même chose avec
   `{ token, path }` (le contenu du lien) ; le middleware laisse passer `/opengraph-image` ; le `generateMetadata` du
   layout racine étend `metadonneesDePartage({ organisation, origine })`, celui de la page publique
   `metadonneesDePartage({ organisation, page })`. Les trois s'importent de `@otomata_tech/oto_platform/share`, sans
   code client : importés de `/ui` par `app/opengraph-image.tsx`, fichier du segment racine, ils mettraient le code
   client de toute la face (éditeur, zod) dans le JavaScript de toutes les pages. Les fichiers de l'hôte de
   référence (`src/`) servent de modèle.

7. Réglages d'Auth du projet Supabase, une fois les migrations appliquées : depuis un clone du dépôt
   `oto-now/oto-core`, `pnpm auth:settings --to <ref> --site-url <url> --redirect <motif>`
   montre l'écart avec les réglages de la plateforme (hook d'inscription, serveur OAuth, adresses,
   emails, SMTP hors mot de passe) ; `--apply` l'écrit, et la commande liste ce qui reste à poser à
   la main. Un hôte dont l'inscription est ouverte, ou dont l'ERP crée lui-même les comptes, ajoute
   `--open-signup` à chaque passage (sans elle, le script remet le hook) : le hook d'inscription est
   désactivé, « Confirm email » reste actif, car l'email vérifié protège l'inscription libre et l'entrée
   automatique.

8. Data API du projet Supabase : `platform` n'y est pas exposé. Le paquet le lit par
   `PLATFORM_DATABASE_URL` ; exposé, le schéma resterait lisible et modifiable par PostgREST sous le
   seul jeton d'une personne, que seule la RLS d'isolation borne. Une fois l'application passée à une
   version du paquet qui ne lit plus `platform` par PostgREST, retirer `platform` des schémas exposés
   (Settings → Data API → Exposed schemas), ou, depuis un clone du dépôt,
   `pnpm data-api:close --to <ref>` (l'écart), puis `--apply` (l'écriture, la relecture et le contrôle :
   `/rest/v1/nodes` sous `Accept-Profile: platform` est refusé). Jeton de gestion :
   `SUPABASE_ACCESS_TOKEN`, jamais affiché.

9. Fichiers joints (facultatif, ADR-016) : un stockage d'objets compatible S3, par cinq variables de
   l'environnement serveur, `PLATFORM_STORAGE_ENDPOINT` (le point d'accès, sans le bucket),
   `PLATFORM_STORAGE_BUCKET`, `PLATFORM_STORAGE_REGION`, `PLATFORM_STORAGE_ACCESS_KEY_ID` et
   `PLATFORM_STORAGE_SECRET_ACCESS_KEY`. Les cinq, ou aucune : sans elles, les fichiers sont désactivés
   (`GET files` rend `{ enabled: false }`, tout envoi est refusé par `not_enabled`) et tout le reste
   fonctionne. Les octets ne passent jamais par l'application : le navigateur envoie au bucket par une URL
   présignée de 5 minutes, et lit par une redirection vers une URL présignée de 60 secondes.
   - Bucket **privé**, sans ACL publique ; clés d'accès S3 limitées à ce bucket quand le fournisseur le
     permet (AWS, Scaleway, MinIO). Supabase Storage se branche par son point d'accès S3
     (`https://<ref>.supabase.co/storage/v1/s3`, région du projet) et des clés d'accès S3 créées dans
     Storage → S3 Access Keys, jamais la clé `service_role` : ces clés valent pour **tous les buckets du
     projet**, aucune ne se limite à un bucket.
   - CORS du bucket : `PUT` et `GET` depuis l'origine de chaque adresse de l'application, en-tête
     `content-type` et `if-none-match` admis. Sans `if-none-match`, le navigateur bloque tout envoi.
     `oto-platform storage check --origin <adresse>` le vérifie, et donne la règle à poser.
   - Le stockage doit tenir l'écriture conditionnelle (`If-None-Match: *` sur un `PUT` présigné) : une adresse d'envoi ne
     sert qu'une fois. Vérifié sur l'Object Storage de Scaleway et sur Supabase Storage.
   - CSP de l'application, si elle en pose une : `img-src` et `connect-src` admettent l'origine du bucket.
   - L'adresse d'un fichier, joint ou en transit, hors du préfixe de la porte : `GET /f/<id>[?disposition=inline]`
     (redirection 302 ; `inline` pour une image matricielle, et sur demande pour un PDF, un `txt` ou un `csv` joints,
     `attachment` pour tout le reste, et pour tout fichier en transit hors images matricielles) ; `GET /f/<id>?check`
     (`{ data: { available } }`, sans redirection : le stockage sert-il encore l'objet ?). L'hôte la monte par
     `src/app/f/[id]/route.ts`, qui réexporte le `GET` de sa route `/api/platform/[...route]`, et laisse passer `/f`
     dans son middleware, comme `/api` : la porte vérifie la session.
   - Routes de `/api/platform/*` : `GET files` (l'état du stockage) ; `POST files`
     `{ node, name, mime, size }` (la demande d'envoi : droit d'écrire le nœud, type par l'extension du nom,
     50 Mo, 4 Mo pour `html`, `md`, `txt` et `csv`, 10 Go par organisation) ; `POST files/<id>/complete`
     `{}` (la confirmation, après l'envoi) ; `GET files/<id>` (l'ancienne adresse d'un fichier : redirection
     permanente 308 vers `/f/<id>`, requête comprise, comptée au log du serveur, `[platform] files: old address`) ;
     `GET files/<id>/markdown` (les blocs d'un `.md`) ; `GET files/<id>/html` (la route
     isolée d'un fichier HTML, ADR-017). Par un lien public, sans session : `GET public/<jeton>/files/<id>`,
     `…/markdown` et `…/html`, pour un fichier cité par un bloc publié du contenu partagé. Fichier en transit (sans
     nœud, entre une personne et un connecteur) : `POST transit-files` `{ name, mime, size }` (types d'un fichier joint,
     50 Mo pour tout type, texte compris, compté au quota ; rend `{ id, upload, expiresAt }`, 24 heures) et
     `POST transit-files/<id>/complete` `{}` (rend le fichier, son échéance et `url`, `/f/<id>`) ;
     `POST transit-files/<id>/keep` `{ node, base_revision, section?, after_block? }` le garde sur une page, comme
     `file.keep` derrière `call` : un bloc média inséré à la place donnée, sous une révision, le fichier joint à la page
     sans copie, son échéance levée (un fichier joint à une autre page est copié ; un texte de plus de 4 Mo refusé) ; il se lit à son
     adresse, `/f/<id>`, comme un fichier joint ; lisible par son seul auteur, `not_found` pour toute autre personne,
     administrateur et équipe plateforme compris ; au journal de l'organisation, l'identifiant, la taille et le type
     MIME seuls, jamais le nom, et un refus par son seul code. Effacé (échu, ou consommé par un envoi réussi), il
     laisse à son auteur, 30 jours, une trace qui fait dire à `/f/<id>`, à `read {file}` et au moteur « File <id> was
     deleted on <date> (<cause>) … » (`not_found`, raison `file_erased`), sans nom (migration
     `20261023120000_v1_6_0.sql`, partie 4) ; cité dans une page par son auteur, l'écriture est
     refusée avec ce qu'il faut faire.
   - « Voir » d'un fichier `html` ou `md` ouvre la visionneuse à l'adresse du contenu, `?view=<id>` : la page de
     l'hôte passe `fileView` (`/n/<chemin>`) ou `publicFileView` (`/p/<jeton>/<chemin>`, avec
     `routeDesFichiers={publicFilesRoute(<jeton>)}`) à l'écran. Un fichier HTML s'y exécute dans une iframe
     `sandbox` sans `allow-same-origin`, chargée depuis la route isolée, qui pose elle-même sa CSP, `nosniff`,
     `Referrer-Policy: no-referrer` et `frame-ancestors 'self'`. L'hôte **exclut ces deux routes**
     (`/api/platform/files/<id>/html` et `/api/platform/public/<jeton>/files/<id>/html`) de son
     `X-Frame-Options` et de sa `Referrer-Policy` globaux, et de toute CSP globale (`next.config.ts` de l'hôte de
     référence : une source `/((?!api/platform/(?:public/[^/]+/)?files/[^/]+/html/?$).*)`). Sa propre CSP, s'il en
     pose une sur ses pages, admet `frame-src 'self'`.
   - Dépôt par lien à usage unique (ADR-018) : `upload.link`, derrière `call`, rend à un assistant une adresse
     `POST /api/platform/uploads/<jeton>`, servie **sans session** (le ticket en tient lieu : 15 minutes, un envoi,
     1 Mo, le droit relu à l'envoi), en texte brut ; une requête qui porte un en-tête `Origin` y est refusée, et
     l'hôte n'y pose aucun CORS. Pour un assistant sans shell, un formulaire : l'hôte sert la page
     `/upload/<token>`, sous session, qui passe `uploadForm(db, identity, token)` à `EcranDeDepot` (phrases :
     `REFUS_DU_DEPOT`) ; l'écran envoie le fichier à `POST /api/platform/uploads/<jeton>/form` (à session, même
     origine). Le formulaire a son propre jeton, distinct de celui de `curl` : chacun n'ouvre que sa route, et le
     ticket sert une fois, par l'un ou par l'autre. `upload.link` peut aussi télécharger une adresse `https` publique (`source_url`) : la seule requête
     du paquet vers une adresse choisie par un appelant, adresses privées et de métadonnées refusées.

## Émetteur d'identité : trois combinaisons

Un hôte, un émetteur. Sans `PLATFORM_OIDC_ISSUER`, c'est Supabase Auth du projet, comme avant ; avec
elle, un émetteur OpenID Connect (Logto, Keycloak), dont le paquet lit les clés par la découverte, et
dont chaque jeton doit porter dans `aud` `PLATFORM_OIDC_AUDIENCE`, ou, sur `/api/mcp` et
`/api/mcp-admin`, la ressource que les métadonnées annoncent pour l'adresse appelée (RFC 8707 ; chez
Logto, une ressource d'API déclarée par adresse et par MCP). Une personne y entre par
invitation : son sujet chez l'émetteur est relié à un identifiant interne à sa première requête, par
l'email vérifié de l'invitation (ou de l'équipe plateforme). Les métadonnées de ressource protégée
annoncent l'émetteur aux assistants, qui s'y enregistrent et y consentent.

`PLATFORM_OIDC_SECOND_FACTOR_CLAIM`, facultative, nomme le claim booléen du jeton d'accès par lequel l'émetteur prouve que la
connexion a vérifié un second facteur ; `true` seulement vaut preuve, et l'émetteur seul doit pouvoir l'écrire. Une organisation
peut alors exiger ce second facteur (`setSecondFactor`, `readSecondFactor`) : sans la preuve, toutes les portes la refusent.
`PLATFORM_STAFF_SECOND_FACTOR=1`, facultative, l'exige de l'équipe plateforme, partout où elle entre. La retirer et relancer le
service lève l'exigence sans se connecter : c'est l'accès de secours. L'hôte appelle `checkStaffSecondFactor()` à son démarrage : toute autre
valeur, ou l'absence du claim, le lève.

`PLATFORM_TEAM_FROM_FOLDER=1`, facultative, ouvre « un dossier devient une équipe sur place » à l'écran, à l'API et aux
assistants ; sans elle, le geste est fermé partout. À n'ouvrir qu'une fois la version stable.

| Hôte | Variables | Côté émetteur |
|---|---|---|
| Supabase | `PLATFORM_DATABASE_URL`, en plus des variables Supabase (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`) | Réglages d'Auth reproduits (`pnpm auth:settings` : hook, serveur OAuth, adresses de retour) |
| Postgres nu + Logto | `PLATFORM_DATABASE_URL`, `PLATFORM_OIDC_ISSUER` (`https://<logto>/oidc`), `PLATFORM_OIDC_AUDIENCE`, le client web et le secret de session de l'hôte (`PLATFORM_OIDC_CLIENT_ID`, `PLATFORM_OIDC_CLIENT_SECRET`, `PLATFORM_SESSION_SECRET`), `PLATFORM_SMTP_URL` et `PLATFORM_MAIL_FROM` (invitations) | Application web confidentielle (adresse de rappel exacte par adresse de l'hôte : Logto n'admet pas de motif) ; ressource d'API = l'adresse du MCP ; clients des assistants (« dynamic apps ») ; email vérifié exigé |
| Postgres nu + Keycloak | Mêmes variables (`PLATFORM_OIDC_ISSUER` : `https://<keycloak>/realms/<realm>`) | Client web confidentiel (adresse de rappel exacte par adresse de l'hôte : Keycloak n'admet aucun motif d'hôte, `*` seulement en fin de chemin) ; enregistrement des clients des assistants (anonyme sur hôtes de confiance ; Client ID Metadata Documents : fonction expérimentale, coupée par défaut en 26.7) ; audience par mappeur (RFC 8707 : fonction expérimentale, coupée par défaut en 26.7) ; « Verify email » activé |

`PLATFORM_OIDC_ISSUER` s'écrit exactement comme l'émetteur l'écrit dans `iss` (barre finale
comprise), en `https`. L'émetteur ne marque `email_verified` que pour une adresse réellement
vérifiée : l'invitation et l'équipe plateforme relient une personne par cet email. Avec un émetteur
OIDC :

- **Invitations** : la plateforme envoie elle-même l'email, au nom affiché et au logo de
  l'organisation, avec un lien vers `/login` de l'adresse d'où l'on invite, par le relais SMTP de
  l'hôte. `PLATFORM_SMTP_URL` : `smtps://<utilisateur>:<mot de passe>@<relais>:465`, ou
  `smtp://…:587`, TLS exigé dans les deux cas (STARTTLS demandé, l'envoi refusé sans lui) ;
  `?requireTLS=false` en fin d'adresse, pour un relais de développement local seulement.
  `PLATFORM_MAIL_FROM` : l'expéditeur (`Invitations <invitations@exemple.fr>`), sur un domaine
  qui publie SPF et DKIM pour ce relais. Une variable qui manque refuse l'invitation en la nommant,
  sans rien créer ; un relais qui refuse retire l'invitation. Sur Supabase, Supabase envoie le lien
  magique, comme avant. Les couleurs de l'email, facultatives, sont celles de l'hôte :
  `PLATFORM_MAIL_BUTTON_COLOR` et `PLATFORM_MAIL_BUTTON_TEXT_COLOR` (le bouton), `PLATFORM_MAIL_INK_COLOR`
  (le texte), `PLATFORM_MAIL_HAIRLINE_COLOR` (les filets), `PLATFORM_MAIL_BACKGROUND_COLOR` (le fond de la
  page autour de la carte, `#f4f4f5` sans elle), en `#rgb` ou `#rrggbb`, et `PLATFORM_MAIL_LOGO_URL`
  (`https://`), le logo de la plateforme quand l'organisation n'a pas le sien ; l'email groupé des
  commentaires les prend aussi. Sans elles, l'habillage neutre.
- **Équipe plateforme** : `pnpm platform:staff add <email>` crée la ligne par son email, sans compte
  Supabase ; la personne entre au MCP admin avec un jeton dont l'email vérifié est celui-là. Quand
  l'émetteur connaît déjà une personne membre sous cet email, `add` n'écrit rien, la nomme et demande
  `--user` (une personne membre d'aucune organisation n'est pas reconnue par son email).
  L'identifiant se confirme avec la personne par un autre canal avant `--user`. Pour le nouveau titulaire d'un email,
  jamais connecté : l'inviter dans une de ses organisations (l'ancien titulaire n'y étant plus membre), qu'il se
  connecte, relancer `add <email>`, puis `add <email> --user <identifiant>`. Aucune option ne force un identifiant neuf.
- **Équipe plateforme, retour d'une personne retirée** : `pnpm platform:staff add <email> --user <identifiant>`
  reprend l'identifiant interne auquel son sujet reste lié dans `platform.identities` ; un identifiant
  inconnu de l'émetteur est refusé, sans rien écrire.
- **Consentement** : chez l'émetteur ; la page de consentement de Supabase ne sert pas.

## Monter les écrans : trois niveaux

`@otomata_tech/oto_platform/ui/styles.css` charge le design system porté d'oto-frontend (jetons,
neuf thèmes, grammaire d'îlots, composants, polices Inter et JetBrains Mono servies avec le paquet),
sous une racine `.oto` : `CoquilleOto`, que l'hôte pose une fois, au thème de l'organisation
(`readBrand(identity.org).theme`) ; la nuit suit la classe `.dark` de l'hôte. Une organisation qui n'a pas
choisi de thème prend celui de l'instance, `PLATFORM_DEFAULT_THEME` (un des thèmes d'`OTO_THEMES`, Manuscrit
sans elle) ; là où aucune organisation n'est connue, l'hôte passe `defaultTheme()` à `CoquilleOto` ; l'image de partage
d'une adresse sans organisation le prend d'elle-même (`shareImageData`). Les écrans n'importent
aucun routeur : l'hôte leur prête, dans un composant client, son lien, l'adresse courante, sa
navigation et sa déconnexion (`ContexteDeLHote`), et sa relecture (`ContexteDeRafraichissement`) :

```tsx
"use client"
// Dans Next : next/link, usePathname, useRouter ; ailleurs, le lien et la navigation du routeur de l'ERP.
<ContexteDeRafraichissement.Provider value={() => router.refresh()}>
  <ContexteDeLHote.Provider value={{ Lien: Link, chemin: usePathname(), naviguer: (a) => router.push(a), deconnecter }}>
    {children}
  </ContexteDeLHote.Provider>
</ContexteDeRafraichissement.Provider>
```

Une seule coque est visible, quel que soit le niveau choisi :

1. **La coque entière**, pour une section « plateforme » de l'ERP : le layout pose le bureau, le rail
   et le contenu. Le rail reçoit ses données, lues par le layout sous le jeton de la session
   (`visibleTree`, les équipes de `listTeams` réduites à `{ slug, name }`, l'identité, le nom affiché et
   le logo de la marque), et les adresses des écrans que l'hôte sert (une adresse absente retire son
   entrée ; `profil` et `corbeille` vont au menu du compte, `conditions`, la page des textes légaux de l'hôte, en fin
   de ce menu avant Déconnexion, `connecteurs` au pied du rail). La couleur est
   celle de la personne, sinon celle de l'organisation (`preferredTheme`) :

   ```tsx
   <CoquilleOto theme={preferredTheme(identity)} pleinePage>
     {/* le fournisseur ci-dessus */}
     <Desk>
       <RailApplication entreprise={…} arbre={…} equipes={…} handle={…} compte={…} administre={isOrgAdmin(identity)} adresses={{ pages: "/n/", profil: "/profile", … }} />
       <Content>{children}</Content>
     </Desk>
   </CoquilleOto>
   ```

2. **Les morceaux du rail dans la barre latérale de l'ERP**, sans second rail : `EntrepriseDuRail`
   (le logo et le nom de l'organisation, qui mènent à l'accueil, et « Changer d'espace » à partir de
   deux organisations), `RechercheDuRail` (« Rechercher », ⌘K et la palette),
   `SectionsDuRail` (Tout le monde, les équipes, Privé : le Contexte en tête, l'arbre, ses menus
   « ⋯ » et « + »), `PiedDuRail` (la ligne « Connecteurs », puis la ligne du compte et son menu : la
   personne, « Vous », l'organisation avec ses écrans, « Apparence », la déconnexion), sous une `CoquilleOto` et le même
   fournisseur ; les primitives qui les composent sont exportées aussi (`Desk`, `Content`, `Rail`,
   `RailSection`, `RailTree`, `RailItem`, `DropdownMenu`), à employer dans un composant client : elles
   reçoivent des fonctions. Leurs gestes passent par l'API du paquet (`/api/platform/*`, même
   origine).

3. **Un écran seul** dans une page de l'ERP (la grille d'un tableau dans une fiche client) : l'écran
   exporté (`TableauDuNoeud`, `EcranDeNoeud`…), sous une `CoquilleOto`, avec ses données lues par la
   page ; ses liens reçoivent le lien de l'hôte par props (`Lien`, `hrefDuChemin`). `EcranDeNoeud` prend
   `offreEquipe={offersTeamFromFolder(identity)}`, qui montre « Transformer en équipe… » dans le « ⋯ ».

## Installer sur un Postgres sans Supabase

Le schéma `platform` s'installe aussi sur un Postgres sans Supabase, un Postgres managé par
exemple : ses migrations partent d'une ligne de base sans table `auth.users` ni extension
`moddatetime`. Le serveur du paquet s'y connectera par un pilote Postgres et par l'émetteur
d'identité de l'hôte dans une version prochaine, qui en portera le guide complet. Pour la base :

1. Extensions : l'hôte admet `pg_trgm`, `unaccent` et `ltree`, les trois seules que le paquet
   demande.
2. Une fois, par un rôle d'administration de la base (`CREATEROLE`, droit de créer un schéma) :

   ```bash
   # PLATFORM_ADMIN_DATABASE_URL='<url>?sslmode=require' dans l'environnement, chargée d'un fichier non commité
   PLATFORM_APP_PASSWORD='<mot de passe>' pnpm exec oto-platform db prepare
   ```

   L'adresse de la base se lit dans `PLATFORM_ADMIN_DATABASE_URL`, mot de passe compris, ou par
   `--db-url <url>` sans mot de passe, celui-ci dans `PGPASSWORD` (`.pgpass` n'est pas lu) : un
   argument se lit dans `ps` et dans l'historique du shell. Une `--db-url` qui porte un mot de passe
   (`admin:…@`, vide compris, ou `?password=`) est refusée, comme les deux adresses à la fois ou aucune
   (code 2) ; de même pour `accounts secret`, `accounts reseal` et `org …`. `journal purge`, `transit purge` et
   `comments notify` lisent d'abord `PLATFORM_DATABASE_URL`, la connexion du serveur (« Rétention » et « Email groupé
   des commentaires », plus bas).

   Elle crée les rôles `anon` et `authenticated`, le schéma `auth` réduit à `uid()`, `jwt()` et
   `role()` (lus dans `request.jwt.claims`), le schéma `extensions` et ses trois extensions, et le
   rôle `platform_app`, la connexion du serveur, dont le mot de passe vient de
   `PLATFORM_APP_PASSWORD` (jamais affiché), et le rôle `platform_server` (`nologin`), qu'elle accorde à
   `platform_app`. Un second passage ne change rien ; une extension
   refusée arrête la commande en la nommant. Sur Supabase, elle ne crée que `platform_app` et
   `platform_server`. La
   connexion passe en TLS, sauf `sslmode` écrit dans l'URL (`?sslmode=disable` pour un Postgres
   local sans TLS).
3. Les migrations, comme sur Supabase (section « Migrations ») : `migrations sync`, puis
   `supabase db push --db-url '<url>?sslmode=require'` ou le workflow de l'hôte.

Une personne se supprime par `forgetPerson({ person, by, yes: true, authorizations: revokingAuthorizations })` de
`/operator` (`revokingAuthorizations` vient de `/server`), avant la suppression de son compte chez l'émetteur, depuis un
script de l'hôte qui appelle `registerConnectors`, avec `PLATFORM_ADMIN_DATABASE_URL` et `PLATFORM_VAULT_KEY` dans son
environnement, jamais depuis le processus qui répond aux clients. Il révoque chez les tiers les autorisations de ses
comptes, retire ce qui lui appartient dans `platform` (appartenances, accès, espace personnel), efface son identifiant
des lignes qu'elle a écrites, et l'écrit sans la nommer au journal de l'équipe plateforme, au nom de `by`, l'email d'un
membre de cette équipe. Sans `yes`, il compte et n'écrit rien. Si un tiers ne confirme pas, rien n'est effacé et le code
est 1 : relancez-le, ou passez `acceptUnrevoked` si le tiers refuse encore. Au journal, une ligne « commencé » sans issue
veut dire que des autorisations ont peut-être déjà été révoquées : relancez-le aussi. **Ne lancez jamais `platform.forget_user` à
la main** : elle efface les comptes sans rien révoquer ni laisser de trace. Ses accords donnés avant de brancher un
compte restent jusqu'à cinq ans après le débranchement. Ses limites sont dans `migrations/README.md`
(« Supprimer une personne »). `deleteOrganization({ org, by, yes: true, authorizations })` fait de même pour `org delete`.

## Fonctions métier

Un ERP ajoute ses fonctions métier (lire un client, créer une facture) au catalogue de la
plateforme : elles se trouvent par `find`, se lisent par `read` et s'exécutent par `call`, comme
les fonctions natives, sans outil de plus. Un besoin nouveau devient une fonction, jamais un outil.

- **Où** : `src/lib/fonctions-metier.ts` de l'application, qui appelle une fois
  `registerFunctions([...])` de `@otomata_tech/oto_platform/server`. Chaque appel remplace toute la
  liste. Ce fichier est importé pour son effet, en tête de chaque route qui monte une porte du
  paquet : `src/app/api/mcp/route.ts`, `src/app/api/platform/[...route]/route.ts` et
  `src/app/api/mcp-admin/route.ts` (`import "@/lib/fonctions-metier"`) ; `src/app/f/[id]/route.ts`, qui réexporte
  le `GET` de la route de la porte, hérite de son import. Chaque route est un bundle
  à part : une route qui l'oublie sert un catalogue sans ces fonctions. Une page de l'application
  qui appelle elle-même un service qui lit le catalogue (`checkProcedure` ou `checkProcedureBlocks`
  pour contrôler une procédure, `readNode` sur une fonction) l'importe aussi.
- **Déclaration** : `defineErpFunction({ name, class, description, schema, examples, refusals?,
  next?, run, summarize? })`. Le nom est `<espace>.<nom>` : deux parties qui commencent chacune par
  une lettre, en minuscules ASCII, chiffres et `_` (64 caractères au plus), dans un espace que ni le
  paquet (`table`, `mail`) ni les contrats (`write`) n'occupent. Le schéma est un `z.strictObject`
  de `zod/v4` (`import * as z from "zod/v4"`), comme chaque objet qu'il imbrique : une clé inconnue
  est refusée à tout niveau, pas ignorée (un `z.record` garde ses clés libres). Le contrat sert son
  JSON Schema côté entrée, ce que le modèle écrit : un champ à `.default()` y est facultatif ; ce que
  JSON Schema n'écrit pas (`z.date()`, `z.bigint()`, `z.map()`, `z.custom()`) est refusé à
  l'inscription. Au moins un exemple, chacun accepté par le schéma. La description, en anglais, dit
  d'abord ce que fait la fonction (1 000 caractères au plus). Classe `read`, `write` ou `sensitive` ;
  une fonction `sensitive` (envoyer, supprimer, payer) déclare `summarize`, le récapitulatif montré
  avant l'accord de la personne, et ne court qu'une fois confirmée : sur MCP, avec le jeton
  `confirm_token` du récapitulatif quand `PLATFORM_VAULT_KEY` est posée, sinon avec `confirm: true`. Ce jeton vaut dix
  minutes, une seule fois, et pour ce que le récapitulatif a montré : `summarize` est rappelé avant l'exécution, et s'il
  rend autre chose, rien ne court. Il ne cite donc ni l'heure ni un compteur qui change sans que le geste change, et n'a
  aucun effet. Il est montré entier, ou l'appel est refusé au-delà de 45 000 caractères. `next` ne cite que des
  fonctions du catalogue ; une fonction sensible n'y est jamais proposée.
- **Après un effet au dehors** : un refus nommé (`PlatformError` autre que `internal` et `upstream_error`) dit que rien n'a été fait, et le
  jeton redevient utilisable. Une fois qu'elle a pu agir (un envoi parti, une écriture reçue), une fonction lève donc une
  panne (toute autre erreur, ou `internal`), ou un refus qui porte `may_be_done: true` dans ses précisions : le jeton reste
  pris, et l'assistant sait que l'action a pu aboutir. Les contrôles qui refusent passent avant l'effet.
- **Refus** : une liste mal déclarée lève `CatalogRegistrationError` au chargement de la route, et
  rien n'est inscrit.
- **Exécution sous le jeton de l'appelant** : `run(ctx, args)` reçoit des arguments validés et
  `ctx = { db, identity, accessToken }`. Les données de l'ERP se lisent et s'écrivent par un client
  Supabase construit sur `ctx.accessToken` (en-tête `Authorization`), donc sous la RLS de l'ERP.
  `ctx.db` est le client du schéma `platform`, jamais celui des données de l'ERP : il ne sert qu'à
  appeler les services du paquet avec `ctx.identity`, qui décident les droits et bornent
  l'organisation, jamais à lire les tables de `platform`, dont la RLS ne sépare que les organisations
  dont la personne est membre. L'organisation de l'appel est celle de l'adresse appelée
  (`ctx.identity.org`), pas celle du jeton : un ERP qui sert plusieurs organisations borne ses
  données à celle-ci. Aucun compte n'est résolu ; l'équipe de l'appel, au journal, est celle que la
  plateforme calcule.
- **Erreurs** : une `PlatformError` levée par `run` est servie telle quelle au modèle
  (`new PlatformError("not_found", "Unknown customer C-999.")`), sauf `internal`, servie comme la
  panne générique, sa cause écrite au log serveur. Toute autre erreur est servie comme une panne
  interne, sans son texte, et journalisée côté serveur. Une erreur de la base de l'ERP passe par
  `fromDatabaseError(error, "<fonction>: <table>")` : une écriture que sa RLS refuse devient
  `forbidden`, un jeton refusé `unauthorized` (une session à reprendre, pas une panne), un interblocage
  `conflict` (`details.reason: "deadlock"` : rien n'est écrit, le geste se rejoue), le reste une
  panne ; seul son code part au log, jamais le message de la base.
- **Contrat** : une fonction ERP est toujours active, pour toute l'organisation ; la description de
  `call` ne la cite pas, `find` la trouve. Un contrat servi ne se durcit pas en place : une fonction
  dont les arguments changent s'inscrit sous un autre nom.

### Choisir l'adresse servie (previews, ERP sur un seul domaine, organisation à plusieurs adresses)

Par défaut, l'organisation est celle de l'adresse appelée. Une preview a une adresse nouvelle à chaque déploiement, un ERP peut n'avoir qu'un domaine, une organisation peut avoir plusieurs adresses dont une seule figure dans `org_domains` : l'hôte passe alors **la même fonction** aux points qui lisent l'organisation.

```ts
import type { ServedHost } from "@otomata_tech/oto_platform/server"

// L'adresse déclarée dans `org_domains` que cette application sert ; `null` : aucune organisation (404).
export const adresseServie: ServedHost = ({ host }) => (process.env.APP_ENV === "production" ? host : "staging.acme.fr")

handleMcpPost(request, { verifyToken, defer, host: adresseServie })   // app/api/mcp/route.ts
handleResourceMetadata(request, { host: adresseServie })             // route des métadonnées OAuth
consentRequest({ auth, db, host: adresseServie }, authorizationId)   // page de consentement (mode Supabase)
handlePlateforme(request, { accessToken, host: rawRequestHost(request.headers), servedHost: adresseServie, defer }) // app/api/platform/[...route]/route.ts
```

Un hôte sans Next la passe une fois, en `host` de `createPlatformHandler`, qui la donne à toutes ses portes.

La fonction reçoit `{ host, request? }` : l'adresse appelée, normalisée, et la requête (absente au consentement, qui lit l'adresse de la ressource demandée). L'option ne choisit qu'une adresse : le jeton est vérifié avant, l'appartenance est relue à chaque appel, l'origine du 401 et de `resource` reste l'adresse appelée, comme le contrôle d'`Origin` des mutations de l'API ; les liens envoyés hors de la requête (l'email d'invitation) partent de l'adresse servie. Une exception de la fonction répond 503 au MCP, 500 à l'API ; aucune organisation n'est servie par défaut. Le MCP admin n'a pas cette option.

### Désigner l'organisation sans adresse (plusieurs organisations sur une même adresse)

Un hôte qui sert plusieurs organisations sur les mêmes adresses (une adresse commune, un sélecteur d'organisation, une
adresse MCP par organisation) ne désigne plus l'organisation par une adresse : il la donne lui-même, par son id, après
avoir vérifié que la personne en est membre, et il donne l'origine des liens que le paquet envoie pour elle.

```ts
import { createPlatformHandler } from "@otomata_tech/oto_platform/api"
import type { OrgLinks, ServedOrg } from "@otomata_tech/oto_platform/server"

// L'organisation choisie par la personne dans le sélecteur de l'hôte (en-tête, paramètre `?espace=`, cookie…) ;
// `null` : aucune (404 `unknown_org`).
const organisationChoisie: ServedOrg = ({ request }) => {
  const id = request ? espaceDeLaRequete(request) : null        // le code de l'hôte : l'id de l'organisation
  return id ? { id } : null
}

// Où mènent les liens d'une organisation : l'adresse commune, et le paramètre d'espace que l'hôte lit.
const liens: OrgLinks = ({ id }) => ({ origin: "https://desk.example.test", params: { espace: id } })

export const plateforme = createPlatformHandler({ org: organisationChoisie, links: liens })
```

Le paquet lit l'organisation par son id (`org_by_id`) et revérifie l'appartenance à chaque appel : une organisation
dont la personne n'est pas membre répond `not_member` (403), un id inconnu, mal formé ou `null` `unknown_org` (404). Les liens envoyés hors
de la requête (invitation, consentement d'un connecteur) partent de l'origine que rend `links`, ses paramètres ajoutés ;
`listMyOrganisations(db, identity, host, { links })` rend pour chaque organisation le lien où passer à elle (`href`).
`org` exige `links` et exclut `host` : `createPlatformHandler` lève sinon. Un hôte Next passe les mêmes fonctions en
`servedOrg` et `links` de `handlePlateforme`, en `org` de `handleMcpPost` et de `handleResourceMetadata`. Sans `org`,
rien ne change : l'organisation est celle de l'adresse.

### Lecteurs de fichiers

Un assistant lit le texte d'un fichier joint par `read {path, file}`, ou par `read {file}` seul, qui lit aussi
l'un de ses fichiers en transit (mêmes lecteurs et bornes, son échéance dans les données) : le paquet lit `html`, `md`,
`txt`, `csv`, `json`, `xlsx` et `docx` ; un hôte inscrit les lecteurs des formats que lui seul sait lire (un plan, un
modèle 3D), comme ses fonctions métier.

```ts
import { defineReader, registerReaders } from "@otomata_tech/oto_platform/server"

registerReaders([
  defineReader({
    types: [{ extension: "dxf", mime: "image/vnd.dxf" }],
    read: async ({ name, bytes, signal }) => {
      const plan = await lirePlan(bytes, { signal })           // le programme de l'hôte
      if (!plan) return { status: "unsupported", detail: "this DXF version is not read" }
      return {
        title: plan.titre,                                       // 200 caractères au plus
        summary: `${plan.niveaux.length} levels.`,               // 300 au plus
        parts: plan.niveaux.map((n) => ({ name: n.nom, chars: n.texte.length })),
        text: (part) => plan.niveaux.find((n) => n.nom === part)?.texte ?? "",
      }
    },
  }),
])
```

- **Où** : dans le même fichier importé pour son effet que `registerFunctions`, en tête de chaque
  route qui monte une porte du paquet (`api/mcp`, `api/platform/[...route]`). Chaque appel remplace
  toute la liste ; une liste fausse lève `TypeError` au chargement, et rien n'est inscrit.
- **Ouverture au dépôt** : un type inscrit, et lui seul, s'ouvre au dépôt (demande d'envoi, lien
  d'envoi, envoi par le serveur, fichier en transit), sous la borne de 50 Mo ; le type MIME déclaré
  est celui que l'URL d'envoi signe. Sans lecteur, un type hors de la liste du paquet reste refusé.
  Le fichier se sert toujours en téléchargement, jamais en place. L'éditeur de pages ne propose pas
  encore ces types : ils se déposent par l'API.
- **Refus à l'inscription** : un type du paquet (`md`, `pdf`…), une extension de page, de script ou
  de programme (`html`, `svg`, `js`, `exe`, `docm`…), une extension lue par deux lecteurs, et un type
  MIME qu'un navigateur rend en page ou exécute (`text/html`, `image/svg+xml`, `application/xml`,
  JavaScript, `application/wasm`).
- **Contrat** : `read` reçoit le nom d'origine, les octets (50 Mo au plus) un signal levé à
  l'échéance de 10 secondes, qui couvre aussi chaque `text(part)`, et l'identifiant de la personne qui lit (`person`) ; un lecteur asynchrone est
  abandonné à l'échéance, un calcul synchrone n'est pas interrompu mais rend `timeout`. Il rend le
  document, ou un statut de `READER_STATUSES` (`unsupported`, `encrypted`, `empty`, `too_large`,
  `rejected_dtd`, `failed`, `timeout`, `busy`), servi à l'assistant en refus ; `text(part)`, qui rend une
  chaîne, dit un statut en levant `ReaderStatusError`. `close`, facultatif,
  est appelé à la fin de la lecture. Les noms de parties sont
  uniques (1 à 200 caractères) : l'assistant les passe à `section`. Une erreur levée ou une forme
  fausse vaut `failed`, la cause au log serveur. Le caractère NUL est retiré, le texte coupé à
  2 millions de caractères ; un lecteur qui décompresse s'arrête à
  `READER_LIMITS.decompressedBytes` (64 Mo).
- **Ce que voit l'assistant** : au-delà de 12 000 caractères et d'une partie, le plan (les parties
  et leur taille) ; `section` en sert une, `"*"` tout le texte, coupé par le curseur au-delà de
  45 000 caractères. La pseudonymisation et `fileContents: "metadata"` s'appliquent comme au texte
  d'un fichier du paquet.
- **Tableur (`xlsx`)** : une partie par feuille, nommée par la feuille (« (hidden) » pour une
  feuille cachée), en CSV : la valeur gardée des formules, les dates en ISO, une cellule fusionnée à
  son coin, les caractères invisibles retirés et leur nombre dit. Le lecteur court dans un `worker_threads` (256 Mo de tas, environnement vide) que
  l'échéance termine ; son script est livré en texte dans le paquet et lancé par `eval` : rien à
  configurer chez l'hôte, ni en développement, ni dans un build `output: "standalone"`. Un classeur
  protégé par mot de passe rend `encrypted`, une archive qui dépasse 64 Mo décompressés `too_large`,
  un `<!DOCTYPE>` `rejected_dtd`. Chaque lecture lance un worker, terminé à la fin de la
  lecture ; un seul tourne par processus (`READER_LIMITS.workers`), une autre lecture attend son tour
  dans son échéance, puis rend `busy`. Une personne a une lecture en cours et une en attente au plus ;
  une de plus rend `busy` aussitôt. Le script évalué est celui du
  paquet, assemblé au build : le contenu du fichier lui passe en données, jamais en code.
- **Document Word (`docx`)** : une partie par titre, sinon des suites de lignes ; titres, listes et
  tableaux en markdown, révisions lues acceptées, notes à la fin. Le texte masqué et les caractères
  invisibles sont retirés, leur nombre dit. Commentaires, en-têtes, pieds de page et documents insérés
  ne se lisent pas : leur nombre est dit. L'adresse d'un lien n'est pas rendue. Même worker, mêmes places et mêmes statuts que le
  tableur ; plus de 20 tableaux imbriqués rendent `too_large`.

## Connecteurs réels et coffre

Le paquet porte le moteur qui exécute les connecteurs que l'application lui déclare ; il n'en contient aucun. Un connecteur réel court sur un compte réel (mode
`reel`) qui garde tous les champs de secret que déclare son connecteur (une clé, un identifiant et un secret de
client…), chiffrés ensemble par le coffre du paquet (AES-256-GCM, données associées = l'id du compte et la colonne),
et ses réglages non secrets (région, sous-domaine, adresse), en clair ; le secret est déchiffré par le serveur de
l'application pour le seul appel au tiers : il ne revient jamais vers un écran, le modèle, le journal ni un log.

### Déclarer ses connecteurs

L'application déclare les connecteurs qu'elle utilise par `registerConnectors`, dans le module que chaque route qui
monte une porte du paquet importe pour son effet (comme `registerFunctions`, et avant lui) :

```ts
// src/lib/fonctions-metier.ts
import { registerConnectors, registerFunctions, type ConnectorDefinition } from "@otomata_tech/oto_platform/server"
import { notion, pennylane } from "<sortie TypeScript de la fabrique du dépôt connectors, épinglée à un commit>"

const monApi: ConnectorDefinition = { name: "monapi", label: "Mon API", baseUrl: "https://api.example.fr/v1", /* … */ }

registerConnectors([notion.connector, pennylane.connector, monApi])
registerFunctions([/* fonctions de l'ERP */])
```

- **Connecteurs partagés** : les définitions générées par la fabrique du dépôt `connectors` (`ts/src/`), passées
  telles quelles ; le paquet n'en dépend pas, il accepte toute définition de même forme (`ConnectorDefinition`).
- **Connecteurs propres** : une définition écrite à la main dans la même forme (adresse, authentification, table
  d'erreurs, fonctions avec leur JSON Schema d'entrée strict, exemples, requête).
- **Ce que le moteur exécute** : authentification `api_key` (en en-tête ou en query, la clé alors absente de tout
  log), `bearer`, `basic`, `oauth2_client_credentials` (jeton échangé, rangé chiffré sur la ligne du compte, renouvelé
  à son échéance et une fois après un 401), `oauth2_user` (le consentement d'une personne, ci-dessous), `oauth2_jwt_bearer` (un compte de service : le fichier JSON de
  sa clé collé dans le seul champ secret, une assertion RS256 échangée à un `tokenUrl` fixe, le jeton rangé et renouvelé
  comme celui d'un échange ; avec des niveaux d'accès, l'assertion demande les droits du `defaultLevel` de la description
  et une fonction hors de ce niveau est refusée avant tout envoi, `access_level_denied`), `session_login` (un identifiant et un mot de passe échangés contre un
  cookie de session, pour un connecteur partagé seulement ; un mot de passe refusé arrête les appels jusqu'à sa saisie), `host_session` (un service
  que lit votre code, un WebSocket par exemple : passez `runners: { <connecteur>: { signIn, run } }` ; lectures seulement) ; adresse fixe, par région (`baseUrls`) ou en gabarit sur un réglage
  (`https://{domain}.example.net`, `{server}/v1`), une adresse saisie ne joignant jamais un hôte interne ; `GET`, `POST`, `PUT`, `PATCH`, `DELETE` ; en-têtes et constantes ; listes en query ; arguments encodés
  en JSON ; pagination (`all_pages`) ; contrôles avant l'appel et sur la réponse ; débit du tiers par compte et nouvel
  essai après un 429 ; délai de chaque requête, celui de la fonction si elle déclare le sien (`timeoutMs`), sinon
  celui du connecteur. Le JSON Schema d'entrée est validé et servi tel quel.
- **Coût d'un appel** : `cost` (pire cas avant l'appel, à la requête, à l'élément ou au poids des valeurs que liste chaque
  élément, quantité relue après) et `async` (travail soumis, relevé plus tard, avec ou sans échéance) sont contrôlés à la déclaration ; `costOf`, `settledQuantity` et `collectionOf`
  (face `server`), fonctions pures, en donnent le pire cas, la quantité à régler et la relève à votre service. Un coût
  en plusieurs unités (`cost.units`, des jetons à plusieurs tarifs) se lit par `costsOf` et `settledQuantities`, une
  valeur par unité ; `connectorCostUnits(name)` donne les unités facturées de chaque fonction d'un connecteur, à mettre
  à votre barème. Une fonction dont le coût dit une unité facturée (`unit`, ou `units`) est marquée `spends` au
  catalogue ; elle n'exige que le niveau de sa classe sur le compte qui la sert, comme toute fonction : un membre en
  lecture sur un compte d'organisation l'appelle. Le grand livre et le plafond bornent la dépense ; les refus du plafond
  ont leur type, `SpendRefusal` (face `schemas`, `"spend_cap_reached"` ou `"spend_cap_too_close"`, sans montant), qu'aucun
  service ne lève encore. Un coût sans unité ne compte que les appels : il ne dépense pas.
- **Grand livre de votre clé** : un appel d'une fonction à coût servi par votre clé (`holder: host`) est réservé au pire
  cas avant l'appel au tiers, puis réglé sur ce que le tiers a servi : au réel pour une page lue, au pire cas pour une
  réponse 2xx rejetée ensuite ou un envoi resté sans réponse (`unknown_outcome`) ; un appel que le tiers n'a pas servi
  est libéré. Un appel servi par la clé du client n'est pas inscrit, la sonde d'un compte non plus ; un accès qui
  déclare un champ `holder: host` s'inscrit tout entier comme servi par votre clé, même à côté d'un secret du compte. `readUsage(orgId, { month: "AAAA-MM" })` (face
  `server`, sans personne connectée ; câblée à aucune route ni à aucun outil : c'est à vous d'autoriser qui l'appelle,
  par exemple les seuls administrateurs de l'organisation concernée) rend les quantités réglées du mois d'une organisation, par connecteur, fonction,
  personne, compte et unité, et ses réservations en cours : des quantités, à multiplier par votre barème ; son balayage
  des réservations échues ne craint pas un règlement concurrent. Un appel servi par votre clé alors que l'organisation
  avait sa propre clé du connecteur, sous le niveau qu'exige la fonction pour la personne (la lecture seule sur une
  fonction qui écrit) ou en erreur (son autorisation expirée ou retirée, à reconnecter), reste servi, mais se rend en
  ligne à part (`clientKeyBypassed: true`), à montrer à l'administrateur. Le détail se garde douze mois après le mois
  facturé : de votre tâche planifiée, `oto-platform journal purge --usage-months 12` le retire au-delà (une réservation
  en cours reste) ; le récapitulatif de chaque facture, avec vos prix, est à vous de le figer et de le garder, hors de
  l'organisation. Supprimer une organisation efface son grand livre : facturez son mois en cours, réservations comprises,
  avant `org delete`, qui en affiche d'abord le relevé et ne refuse rien. Le paquet ne refuse ni ne plafonne rien.
- **Fichiers envoyés à un tiers** : `request.files` envoie en `multipart/form-data` un fichier en transit de la
  personne qui appelle, lu sous son identité et consommé après un appel réussi ; l'agent ne passe que son identifiant.
- **Propriétaires** : `modes` (`platform`, `byo_user`, `byo_org`), requis, tel que la fabrique le sort : `byo_user`
  admet un compte personnel, `byo_org` un compte d'organisation ou d'équipe, `platform` seul la clé de l'hôte (sans
  formulaire). Une définition écrite à la main le déclare aussi : aucun défaut.
- **Refus** : une définition invalide (champ ou réglage mal déclaré ; schéma non strict ; espace de noms déjà servi ;
  `modes` absent, vide ou inconnu…) lève `CatalogRegistrationError` au chargement de la route, qui la nomme, et rien
  n'est déclaré.
- **Base** : aucun SQL à écrire ; le paquet ajoute le nom d'un connecteur déclaré à `platform.connectors` à sa
  première activation ou à son premier compte (migration `20261007090000_platform_connecteurs_declares.sql`) ; les
  champs, réglages et jeton d'un compte vivent sur sa ligne (migration `20261008090000_platform_comptes_a_champs.sql`).

### Consentement d'une personne (`oauth2_user`)

Un connecteur `oauth2_user` (Microsoft 365, par exemple) court sur le compte de chaque personne, connecté par son
consentement chez le tiers ; ses appels le prennent sans le nommer, et elle peut le partager comme tout compte
personnel (qui le reçoit le nomme dans `account`). L'application
OAuth (identifiant et secret du client) est la vôtre : enregistrez-la chez le tiers, puis passez-la à
`registerConnectors`, lue par vous, jamais par le paquet :

```ts
registerConnectors([microsoft.connector], {
  oauthApplications: { microsoft: { clientId: process.env.MICROSOFT_CLIENT_ID!, clientSecret: process.env.MICROSOFT_CLIENT_SECRET! } },
})
```

- **Adresse de retour** à déclarer chez le tiers, pour chaque adresse qui sert le consentement :
  `https://<adresse de l'organisation>/api/platform/connector-consent/callback` (`connectorConsentRedirectUri(origin)`).
  La porte du paquet la sert : votre route `/api/platform/[...route]` doit répondre aux `GET` avec la session.
- **Retour commun**, quand chaque organisation a son adresse et que le tiers n'admet pas de joker (Google, Microsoft) :
  passez `consentReturnOrigin: "https://app.example.com"` à `registerConnectors` (`https` ; `http` sur le poste local
  seul), et déclarez chez le tiers la seule adresse `https://app.example.com/api/platform/connector-consent/return`.
  La porte la sert sans session et renvoie le navigateur au retour de l'organisation d'où le consentement est parti ;
  votre route doit donc aussi répondre à cette origine.
- **Niveau d'accès** : pour un connecteur à niveaux (`accessLevels`), la personne choisit quand votre application porte
  `restrictedLevels: true` : posez-le une fois les droits de chaque niveau déclarés chez le tiers. Passez alors `level` au
  départ ; sans lui, `full`. Votre écran propose ceux de `ConnectorAccountForm.levels`. Le compte ne sert ensuite que les fonctions de ce niveau
  (`access_level_denied`), et n'en change que par un nouveau consentement.
- **Départ** : `startConnectorConsent(db, identity, { connector, return_to?, level? }, { origin, linkOrigin? })` (face
  `server`), ou `POST /api/platform/connector-consent`, rend `{ url }` ; envoyez-y le navigateur. `origin` : l'origine
  de l'adresse appelée, qui bâtit l'adresse de retour de l'organisation. `linkOrigin` : l'origine de confiance de
  l'organisation (`https://<hôte qui a résolu l'identité>`, jamais tirée d'un en-tête de protocole), que la demande
  retient et vers laquelle le retour commun renvoie ; la porte la passe d'elle-même, et avec `consentReturnOrigin` un
  appel direct sans elle est refusé (`internal`). Au retour, la personne revient à
  `return_to` (un chemin de votre application ; l'écran Connecteurs par défaut) avec `?consent=connected&account=…`
  ou `?consent=failed&reason=<code>`.
- **Écran** : le vôtre ; l'écran Connecteurs du paquet n'en porte que le bouton par défaut « Connecter mon compte ».
- **Fichiers choisis** : pour un droit limité aux fichiers que la personne choisit dans le sélecteur du tiers, passez
  `filePickers` à `registerConnectors`, par connecteur : `clientId`, `apiKey` et `appId`, qui vont au navigateur
  (restreignez la clé à vos adresses chez le tiers ; jamais le secret du client), et les deux lectures du connecteur qui
  listent les fichiers ouverts et en relisent un :

  ```ts
  filePickers: {
    google_drive_files: {
      clientId, apiKey, appId,
      // The rights the connector asks for, those of the identity left out: one more, at any access level, is refused at start.
      scopes: ["https://www.googleapis.com/auth/drive.file"],
      list: {
        function: "google_drive_files.list_files",
        input: { query: "trashed = false" },
        fields: { id: "id", name: "name", mimeType: "mimeType", modifiedAt: "modifiedTime" },
      },
      check: { function: "google_drive_files.get_file", argument: "file_id" },
    },
  }
  ```

  `filePickerStep(db, identity, { connector })` (face `server`) rend ce que votre page montre ;
  `GET /api/platform/connector-files?account=&cursor=` les fichiers ouverts ; `POST /api/platform/connector-files/check`
  (`{ account, ids }`, 50 au plus) ceux d'un choix que le compte ouvre vraiment. Ne donnez pas de sélecteur à un
  connecteur dont le droit ouvre tout l'espace de fichiers (`google_drive`, droit `drive`) : la liste rendrait tous les
  fichiers de la personne, et le contrôle accepterait un fichier jamais choisi. Le
  paquet ne connaît pas le sens d'un droit : écrivez dans `scopes` ceux que vous attendez, et un connecteur qui peut en
  demander un autre est refusé au démarrage.
- **Connecteur privé** : son application OAuth n'est pas la vôtre. Un administrateur de l'organisation la crée chez le
  tiers et l'enregistre à l'écran Connecteurs, si votre page lui passe `applications` (« Écran Connecteurs », plus bas) ;
  rien n'est à passer à `registerConnectors`. Chaque connecteur privé a sa propre adresse de retour, terminée par sa clé,
  que l'écran donne à copier : `…/connector-consent/private-return/<clé>` avec `consentReturnOrigin`, sinon
  `…/connector-consent/private-callback/<clé>` (`connectorConsentRedirectUri(origin, clé)`). Votre route
  `/api/platform/[...route]` doit donc répondre aussi à ces chemins, et un garde qui laisse passer le retour commun sans
  session, laisser passer `connector-consent/private-return/<clé>`.
- **Base** : migration `20261016090000_platform_consentement.sql` (demandes en cours, droits accordés), et
  `20261210073911_platform_retour_commun_du_consentement.sql` (l'origine retenue, pour le retour commun).
### Compte de l'hôte et compte rattaché (`holder: host`, `accountIdentity`)

Un champ de `credential` marqué `holder: "host"` est le vôtre, une fois pour toutes vos organisations (la clé d'une
messagerie hébergée, par exemple) : passez un lecteur, appelé à chaque appel, jamais gardé par le paquet. Un connecteur
qui déclare `accountIdentity` court sur un compte rattaché chez le tiers, dont l'identifiant (`accounts.linked_id`)
va dans l'adresse de base ; il se branche par un parcours hébergé, que le paquet mène par le port que vous construisez
avec votre clé (`HostedLinkProvider`, face `server`) :

```ts
registerConnectors([messagerie.connector], {
  hostCredentials: { messagerie: () => ({ api_key: process.env.MESSAGERIE_API_KEY! }) },
  hostedLinks: { messagerie: monAdaptateur(process.env.MESSAGERIE_API_KEY!) }, // createLink, listAccounts, probe
})
```

- **Port** : `createLink({ requestId, kind, linkedId?, returnUrl, expiresAt })` rend `{ url }` (https) ;
  `listAccounts()` rend tous les comptes de la clé, toutes pages, du bon fournisseur, `{ id, createdAt }` (ISO 8601
  ou `null`) ; `probe(id)` rend `{ state: "alive", label }`, `{ state: "dead" }` ou `{ state: "unavailable" }`. Une
  méthode qui lève devient `upstream_error`, sans détail. Au succès, le tiers doit ajouter à `returnUrl`
  l'identifiant du compte, sous le nom d'`accountIdentity` : sans lui, un premier branchement est refusé (`no_candidate`).
- **Départ** : `startHostedLink(db, identity, { connector, return_to? }, { origin })`, ou `POST /api/platform/hosted-link`,
  rend `{ url }` ; envoyez-y le navigateur. Le paquet sert le retour (`/api/platform/hosted-link/callback`, en `GET`
  avec la session), lie le compte sur le compte personnel de la personne et revient à `return_to` avec
  `?hosted=connected&account=…` ou `?hosted=failed&reason=<raison>`.
- **Clé gardée** : le lecteur reçoit l'organisation qui appelle (`{ org: { id, slug } }`) ; qu'il rende `null`
  pour celle à qui vous ne donnez pas votre clé (un connecteur que vous payez, ouvert à certaines seulement), et
  son appel comme son branchement sont refusés nommément (`not_enabled`, raison `host_closed`). Un connecteur où
  l'organisation apporte sa propre clé ne passe pas par ce lecteur.
- **Appel** : la personne n'a pas à nommer son compte rattaché, son appel le prend ; elle peut le partager comme
  tout compte personnel (qui le reçoit le nomme dans `account`).
- **Rappel avant un partage** : `sharingNotices: { messagerie: { person: { fr, en }, group: { fr, en } } }`, `{name}` dans chaque
  texte. Ouvrir un compte personnel à quelqu'un demande alors une confirmation, à l'écran, par l'API et par le MCP
  d'administration : `setAccountRule` lève `needs_confirmation` (raison `sharing_notice`, `details.notice`) sans `confirm: true`.
- **Prestataire montré avant d'ouvrir un connecteur payé par votre clé** : `providers: { messagerie: { title: { fr, en },
  description: { fr, en }, authorization: { fr, en } } }`, facultatif, pour un connecteur à champ `holder: host` seulement (sinon
  `registerConnectors` lève). Tous les mots sont les vôtres : `title` (160 caractères au plus) titre la question, `description` (600)
  dit qui est le prestataire (son nom, son pays, son rôle), `authorization` (600) se lit juste au-dessus du bouton. Adopter ou
  débloquer le connecteur demande alors, à l'écran et par l'API, l'empreinte du texte montré
  (`providerDigest`) : `activateConnector` lève sinon `needs_confirmation` (raison `provider_notice`, `details.provider`, le texte et son
  `digest`). Seul un administrateur de l'organisation l'ouvre, depuis sa session web, jamais l'équipe plateforme hors de ses propres
  organisations. Le jeton d'un assistant, ou d'origine inconnue, reçoit `forbidden` (raison `web_session_required`, la page à
  remettre dans `details.url`) : chez un émetteur OIDC, renseignez `PLATFORM_OIDC_CLIENT_ID`. Un hôte qui appelle le service
  lui-même passe `{ holder }`, à qui le jeton a été émis. Chaque ouverture garde la date et le texte montré (`platform.provider_authorizations`, migration
  `20261230233100`, à appliquer avant), aussi longtemps que l'organisation, dans son export ; cette trace ne nomme personne, le nom de la personne est au journal d'activité, douze mois. Une organisation qui l'a déjà adopté
  continue sans rien confirmer, et lit le texte sur la fiche de l'outil. Changer un mot ne redemande rien à qui l'a déjà ouvert.
- **Texte à accepter, obligatoire avec `hostedLinks`** : `agreement`, ci-dessous (§ Texte à accepter avant tout branchement). Sans
  lui, `registerConnectors` lève et **l'application ne démarre pas**.
- **Partager un compte rattaché sous ce texte** : sans l'accord de sa personne au texte courant, un compte ne s'ouvre ni à quelqu'un
  de plus, ni davantage (`setAccountRule(db, identity, input, { origin })` lève `forbidden`, raison `terms_required`, avec l'adresse
  de la page). Les partages en place continuent. Ils se confirment à part, par une case propre de la page ou par `confirm_shares: true`.
  `sharesKeep: { messagerie: ["reply"] }`, à côté d'`agreement`, nomme les fonctions sensibles qu'ils gardent d'ici là ; les autres sont
  refusées à qui emprunte le compte (`owner_terms_required`). Sans `sharesKeep`, ils les gardent toutes, celles d'une nouvelle
  version du connecteur comprises : donnez-le quand elle en ajoute.
- **Dire si une fonction envoie** : une fonction sensible porte `send: { kind, target?, messageId? }` (envoi plafonné, depuis
  un compte hébergé, partageable ou non), `sends: true` (elle envoie à quelqu'un, sans plafond) ou `sends: false` (elle n'envoie
  rien à personne) ; jamais deux. Avec `accountsNeverShared: true`, ou un compte hébergé et `sendLimits` (les vôtres
  compris), chaque fonction sensible doit en porter une, et un compte hébergé n'admet alors pas `sends: true` : sinon `registerConnectors` lève et **l'application ne démarre pas**, avec ce qu'il faut
  écrire. Une organisation qui pseudonymise refuse `send` et `sends: true` (`forbidden`, raison `pseudonymized_recipient`),
  comptes partagés compris. Sans marque ni `sendLimits`, un connecteur aux comptes partagés ne change pas. Version à exiger : celle dont le
  CHANGELOG annonce `sends` ; un paquet plus ancien refuse la fonction au démarrage (`unknown key sends`).
- **Comparer un numéro avant l'accord** : une lecture d'avant l'accord (`confirm.reads`) peut exiger que le numéro rendu par
  le service soit celui d'un argument de l'appel : `require: [{ path, sameNumberAs, message }]`. Deux numéros lisibles et
  différents refusent l'appel. Si l'un des deux manque ou n'est pas un numéro (`…@lid`), le récapitulatif commence par dire
  que le numéro n'est pas comparé, et l'appel ne court qu'avec le `confirm_token` de ce récapitulatif. `callFunction` avec
  `confirm: true` lève alors `needs_confirmation` (raison `number_not_compared`) : montrez à la personne le récapitulatif et
  dites-lui de passer par son assistant ou par le service. Sans `PLATFORM_VAULT_KEY`, aucun jeton n'existe et un tel appel ne
  part jamais, par l'assistant non plus : posez la clé avant de déclarer une fonction qui compare un numéro.
- **Plafonds d'envoi** : un connecteur dont des fonctions envoient des messages directs (`send`) porte ses plafonds
  (`sendLimits`), par compte hébergé et sur vingt-quatre heures glissantes. Changez-les au démarrage, valeur par valeur :
  `registerConnectors(definitions, { sendLimits: { messagerie: { intervalMs: 20_000, kinds: { reply: { perDay: 50,
  perTargetPerDay: 20 }, new_conversation: { perDay: 3, afterLinkMs: 86_400_000 } } } } })` ; `perDay: 0` ferme une sorte.
  `perTargetPerDay` exige que la fonction nomme son destinataire (`send.target`), aussi quand c'est vous qui l'ajoutez. Un
  numéro écrit avec son indicatif compte pour un, avec ou sans espaces, `+33…` ou `0033…`.
  Il faut un compte hébergé (`accountIdentity`) et la clé du coffre ; ses comptes se partagent ou non (`accountsNeverShared`).
  Un compte partagé n'a qu'un décompte, commun à toutes les personnes qui s'en servent et à celle qui le tient. Atteint : `rate_limited`, raison `send_limit`, avec
  `details.retry_at`. Base : migrations `20261229170900_v4_0_0.sql` et
  `20261229170900_v4_0_0.sql`, à appliquer avant le code ;
  `oto-platform journal purge` retire les lignes à leur terme.
- **Liste des envois** : chaque personne lit ses envois, de son compte ou de celui qu'on lui partage, et ceux que d'autres ont faits depuis
  le sien, avec leur nom (`by`), dans le détail du connecteur et par
  `GET /api/platform/connector-sends/<connecteur>?cursor=…` (`listSends`) ; ni administrateur ni équipe plateforme ne la lit. Le récapitulatif d'un
  envoi depuis un compte prêté dit que la personne du compte le voit. Contenu : date, compte, fonction, destinataire,
  identifiant du message, issue, jamais le texte. Une valeur illisible (clé du coffre changée sans `accounts reseal`) est
  `null`, et `unreadable` la nomme (`target`, `messageId`). Gardés 90 jours : passez `journal purge` chaque jour. Base : migration
  `20261229170900_v4_0_0.sql`, à appliquer avant le code.
- **Jamais partagé** : `accountsNeverShared: true` dans la description (`{ ...messagerie.connector, accountsNeverShared:
  true }`) rend ses comptes strictement personnels : ni compte d'équipe ni d'organisation, aucune règle d'accès, et seule
  la personne du compte s'en sert, même si une règle existe déjà. Chaque fonction sensible dit alors si elle
  envoie (« Dire si une fonction envoie »). Un administrateur voit que le compte existe
  (`listUnsharedAccounts`) et peut le débrancher (`disableAccount`). Refusée avec le mode `byo_org`. Base : migration
  `20261229170900_v4_0_0.sql`, à appliquer avant le code. Écrite dans votre code, cette clé
  exige la version du paquet dont le CHANGELOG l'annonce : un paquet plus ancien l'ignore sans le dire.
- **Base** : migration `20261017090000_platform_comptes_rattaches.sql`.

### Texte à accepter avant tout branchement

Un seul texte, le vôtre, que chaque personne accepte avant de brancher un connecteur par une clé, un consentement ou un compte
rattaché. Facultatif sans `hostedLinks` ; sans lui, rien n'est demandé.

```ts
registerConnectors(definitions, {
  agreement: {
    version: "2027-01", // 1 à 40 caractères, sans « + »
    title: { fr: "Relier {service}", en: "Connect {service}" },
    text: { fr: "… Conditions du service : {terms}", en: "… Service terms: {terms}" },
    checks: [{ id: "read", label: { fr: "…", en: "…" } }],
    button: { fr: "Relier", en: "Connect" },
    // Pour un service sans conditions connues ; toujours exigés, un connecteur privé pouvant être dans ce cas.
    textWithoutTerms: { fr: "…", en: "…" },
    checksWithoutTerms: [{ id: "read", label: { fr: "…", en: "…" } }],
  },
  // Facultatif : ce qui s'ajoute au texte, dans la langue de vos écrans. Connecteur `oauth2_user` : les cinq précisions ;
  // connecteur à `accountIdentity` : une note, au-dessus des cases.
  agreementDetails: {
    calendrier: { reads: "…", changes: null, purpose: "…", recipients: "…", privacyUrl: "https://…" },
    messagerie: { note: "…" },
  },
})
```

- **Conditions du service** : chaque connecteur ainsi branché porte `terms: { url, checkedOn }`, ou `terms: { none: "open_data" }`,
  `{ none: "no_terms" }` ou `{ none: "not_found" }` (page introuvable : le texte se montre sans lien). Les connecteurs partagés les reçoivent de leur bibliothèque ; ajoutez-les aux vôtres
  (`{ ...definition, terms }`). Sans elles, **l'application ne démarre pas**, et l'erreur nomme le connecteur.
- **Connecteurs privés** : le même texte. L'équipe plateforme donne les conditions du service quand elle enregistre la définition
  (`connector.terms: { url, checked_on }`, ou `{ none }`) ; ceux enregistrés sans elles restent servis, sous le texte sans lien.
- **Session web** : seule la personne accepte. Les routes qui branchent refusent le jeton d'un assistant (`web_session_required`).
  Avec `PLATFORM_OIDC_ISSUER`, posez `PLATFORM_OIDC_CLIENT_ID`, le client de votre connexion web : sans lui, ou si vos jetons ne
  portent ni `client_id` ni `azp`, **ces routes refusent tout le monde** dès qu'un texte est déclaré, et le log le dit. Il en va de même
  d'un `verifyToken` à vous dont l'`extra` ne dit pas l'émetteur (`iss`, `issuer_kind`).
- **Où** : `createAccount`, `setAccountSecret`, `startConnectorConsent`, `startHostedLink` prennent `terms: { version, locale, checks }`, la
  version affichée, empreinte comprise ; `enableAccount` et eux lisent aussi l'accord déjà donné. Sinon `forbidden`, raison
  `terms_required`, avec l'adresse de la page de connexion du paquet, qui montre le texte. Si vous avez votre propre écran, menez-y
  (`details.url`). Passez `{ origin }`, dont se bâtit cette adresse. Vider une clé, désactiver, supprimer ou baisser un partage ne demandent rien.
- **Changer un mot** redemande l'accord, même à `version` égale : le paquet y ajoute l'empreinte du texte. Une adresse de conditions
  corrigée ne redemande rien.
- **Comptes déjà branchés** : ils continuent de servir. L'écran Connecteurs le rappelle à leur personne (`AccountView.termsPending`), qui
  accepte sur la page de connexion sans rien rebrancher (`acceptAgreement(db, identity, { connector, terms, account_id?, confirm_shares? },
  { origin })`, ou `POST /api/platform/hosted-link/terms`). Combien restent : `oto-platform agreements count --by <email> --connector messagerie
  --version 2027-01`, votre version, sans l'empreinte.
- **Preuve des accords** : une ligne par accord (personne, adresse, organisation, connecteur, version, cases, langue affichée, dates), gardée
  cinq ans après le débranchement, même si la personne ou l'organisation est supprimée ; trente jours si rien n'a été
  branché. Les partages lus avec elle (`shares`) commencent au premier, avant l'accord
  compris : la dernière ligne de chaque bénéficiaire à la date d'`accepted_at` donne ceux qui étaient en place, leur niveau et leur date. Ils durent autant ; une personne oubliée y est dite « personne effacée » (`subject`, `actor`), ses
  dates gardées. `oto-platform journal purge`, dans votre tâche planifiée, efface à terme, sans option de plus. Pour lire :
  `oto-platform agreements read --by <email de l'équipe plateforme> --person <email ou id>` (ou `--org <slug ou id>`), tracé au
  journal de l'équipe plateforme. Dites cette durée aux personnes. Base : migrations `20261229170900_v4_0_0.sql`
  puis `20261230233100_v6_0_0.sql`, à appliquer avant le code. Un compte supprimé laisse la trace de ses
  partages, gardée aussi longtemps que l'accord et lue par la même commande (`shares`) : `20261229170900_v4_0_0.sql`.

- **Sonde** : `probeAccount(db, identity, { account_id })` joue la sonde du connecteur (`probe`) sur un compte, pour
  qui le gère, un compte désactivé compris, et rend `{ at, healthy, code, reason, balance }`, gardé sur le compte
  (`AccountView.lastProbe`, effacé quand `setAccountSecret` change la saisie) ; `code`, d'une liste fermée
  (`PROBE_FAILURE_CODES` de `/schemas`), dit la raison d'un test raté, `reason` la phrase ; une sonde à solde (`probe.balance`) remplit `balance: { value, unit, min }`, non saine
  sous le seuil, solde absent ou illisible, et pose ou lève la marque `quota_exhausted` du compte selon le solde lu.
  `probeConnector(db, identity, { connector, input: { fields, settings? } })` joue la même sonde sur une clé saisie,
  avant l'ajout, sans rien écrire ; refusée (`no_probe`) pour `oauth2_refresh_token`, dont elle pourrait user le jeton
  saisi (`probe.accountOnly` au formulaire) : testez le compte enregistré. Routes de l'écran : `POST admin/accounts/<id>/probe` et
  `POST admin/connectors/<nom>/probe` ; 10 tests par minute et par personne, dans le processus (`rate_limited`).

- **Réservé au serveur** : `registerConnectors(defs, { serverOnly: { <connecteur>: "all" | ["crm.get_contact", …] } })`
  (noms servis), ou `defineErpFunction({ serverOnly: true })` : la fonction est inconnue de l'assistant (ni `find`, ni
  `read`, `call` la refuse comme absente) et courue par `callFunction`. Un nom qu'un connecteur ne sert pas lève
  `CatalogRegistrationError`.
- **Données personnelles au journal** : marquez une propriété d'arguments `.meta({ personal: true })` (Zod) ou
  `personal: true` (JSON Schema d'un connecteur décrit) ; sa valeur n'est jamais journalisée : `[personal]` dans les arguments,
  retirée de la cible et du message d'erreur.
- **Contenu des fichiers** : `registerDataPolicy({ fileContents: "metadata" })` (ou une fonction de l'organisation)
  fait refuser `read {file}` à l'assistant (`file_contents_withheld`) ; nom, taille et type restent servis.
- **Rétention** : de votre tâche planifiée, chaque nuit, sur la connexion du serveur :
  `pnpm exec oto-platform journal purge --journal-days 365 --feedback-days 730 --usage-months 12`, l'URL dans
  `PLATFORM_DATABASE_URL`, celle de l'application (journal et journal de l'équipe plateforme ; tickets `feedback` ;
  détail du grand livre de votre clé). La tâche devient `platform_server` sans personne et n'exécute que
  `platform.purge_retention` et `platform.purge_at_term` (migration `20261229193100`), puis `platform.purge_erasures`
  (migration `20261231190000`) ; la première refuse une durée inférieure à 12 mois : 365 jours pour le journal et les
  retours, 12 mois pour le grand livre (`22023`, « below the server floor »). Une rétention plus courte
  passe par la connexion du propriétaire (`PLATFORM_ADMIN_DATABASE_URL` sans `PLATFORM_DATABASE_URL` dans
  l'environnement de la tâche), qui joue `purge_expired` et `purge_usage` sans plancher. Sans `PLATFORM_DATABASE_URL`,
  `PLATFORM_ADMIN_DATABASE_URL` (ou `--db-url`) reste admise, dépréciée, avec un avertissement ; avec les deux, la
  première sert et la commande dit que l'autre n'est plus lue. Sans durée, rien n'est purgé. Chaque passage efface aussi,
  sous les deux connexions, les accords et les envois arrivés à leur terme, et les lignes de la liste des
  effacements de plus de 120 jours, déposées ou non. Sur une base sans toutes les migrations du paquet, la commande dit de
  les appliquer (code 1) ; ce qu'elle a déjà dit purgé l'est.
- **Fichiers en transit échus et objets à retirer** : migration `20270102060700`, puis, de votre tâche planifiée, toutes les 15 minutes par exemple, sur la connexion
  du serveur : `pnpm exec oto-platform transit purge`, avec `PLATFORM_DATABASE_URL`, celle de l'application, et les cinq variables
  `PLATFORM_STORAGE_*`. La tâche devient `platform_server` sans personne et n'exécute que les quatre fonctions
  `platform.transit_purge_*` ; l'adresse d'administration reste admise comme pour « Rétention », dépréciée. Sur une base sans
  cette migration, elle ne supprime rien et dit de l'appliquer (code 1). Elle retire, pour toutes les organisations, les fichiers en transit échus, les envois de fichier vers une page
  jamais confirmés au bout de 24 heures et les traces d'effacement de plus de 30 jours, puis les objets du stockage de tout fichier supprimé, joint ou en transit, qui y sont
  encore : toute ligne `files` supprimée met son objet en file (`platform.file_removals`). Elle retire aussi les
  exports d'arborescence échus, ce qui demande à la clé de stockage le droit de lister. Un objet que le stockage
  refuse est nommé (code 1) et repris à la passe suivante ; sans la commande, il reste. Sans elle, un fichier échu ne quitte le stockage qu'à l'entrée en
  transit suivante de son organisation : un fichier jamais consommé y reste au plus 24 h plus la période de la tâche.
  **Bucket versionné** : les fichiers en transit s'écrivent sous un préfixe à eux, `transit/`. Posez-y une règle
  d'expiration limitée à ce préfixe, **avant** cette version : objets courants à 2 jours, jamais 1, anciennes versions à
  1 jour. Ils partent sans toucher aux autres fichiers. Après cette version, ne revenez pas à une version antérieure
  à la migration `20261229101500` (paquet 3.6.0) : elle ne lit pas `transit/`.
- **Effacements gardés hors de la base** : migration `20261231190000`, puis, de votre tâche planifiée, toutes les cinq
  minutes par exemple, sur la connexion d'administration : `pnpm exec oto-platform erasures send`, avec
  `PLATFORM_ADMIN_DATABASE_URL`, les cinq variables `PLATFORM_ERASURES_*` (`ENDPOINT`, `BUCKET`, `REGION`,
  `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY`) d'un bucket à part de celui des fichiers, versions gardées **avant le premier
  dépôt**, dont la clé n'a que le droit d'écrire, et `PLATFORM_ERASURES_SIGNING_KEY`, le secret qui signe chaque objet, dont
  une copie reste hors du serveur. S'il change, gardez l'ancien aussi longtemps que vos objets : le rejeu le lit dans
  `PLATFORM_ERASURES_SIGNING_KEY_PREVIOUS`. Code 1 : des effacements attendent, repris à la passe
  suivante ; alertez dessus. Gardez les objets plus longtemps que votre plus vieille sauvegarde, et moins de 120 jours.
  Le journal d'une organisation se vide à la main par `select platform.empty_journal('<org_id>', '<date>')`, qui l'inscrit.
  Après la restauration d'une sauvegarde : « Après la restauration d'une sauvegarde », plus bas ; une sauvegarde gardée plus
  de 60 jours demande de revoir ces durées. **Ce dépôt est facultatif** : sans lui, l'application ne change pas, mais rien
  ne se refait après une restauration. Une ligne quitte `platform.erasures` 120 jours après son effacement, déposée ou non,
  identifiant interne d'une personne oubliée compris, au passage de `journal purge` (« Rétention », plus haut), à planifier
  donc dans tous les cas. La commande dit à part combien de lignes partent sans avoir été déposées, sans échouer.
- **Email groupé des commentaires** : de votre tâche planifiée, chaque heure, sur la connexion du serveur :
  `pnpm exec oto-platform comments notify`, avec `PLATFORM_DATABASE_URL`, `PLATFORM_SMTP_URL` et
  `PLATFORM_MAIL_FROM` dans son environnement (rôle et compatibilité comme pour « Rétention »), dans les deux modes (Supabase et OIDC). Une personne reçoit au plus un
  email par heure, qui réunit les commentaires qui la concernent sur les pages qu'elle lit. Sans relais, la commande le
  dit et sort à 0, et l'écran n'annonce aucun email. Aux couleurs de l'hôte, `PLATFORM_MAIL_*` (« Invitations »
  plus haut), posées dans le même environnement.
- **Suppression d'une organisation** : `pnpm exec oto-platform org delete --org <slug>` (URL dans
  `PLATFORM_ADMIN_DATABASE_URL`) compte ce qui partirait ; `--yes --by <email>` (un membre de l'équipe plateforme) supprime ses objets du stockage
  (les cinq variables `PLATFORM_STORAGE_*`, ou `--without-storage`), puis toutes ses lignes ; ses lignes du journal de
  l'équipe plateforme restent, anonymisées, et les accords donnés avant un branchement restent tels quels jusqu'à leur terme, comptés à part. Relancez la même commande après un échec,
  ou quand le journal montre une ligne « commencé » sans issue : des autorisations ont peut-être déjà été révoquées chez les tiers.
- **Export complet d'une organisation** : `pnpm exec oto-platform org export --org <slug> --out <dossier> --by <email>
  --public-key <clé.asc> --contact <votre adresse>` écrit `organisation.tar.gpg`, ses données et ses fichiers joints en JSON lisible sans oto,
  chiffrés vers la clé publique OpenPGP du destinataire, qui l'ouvre par `gpg -d organisation.tar.gpg | tar x`. Les
  espaces privés et les comptes personnels n'y sont pas, ni aucun secret enregistré par oto ; ceux qu'une personne a
  écrits dans une page y sont. `--dry-run` compte. L'archive d'un espace privé se fait à part, une personne à la fois :
  `--private-space <son email> --public-key <SA clé> --reason <motif> --request <référence>`, à lui remettre à elle
  seule, avec ses favoris et ce que son assistant a lu des commentaires, pour les contenus qu'elle lit encore ; une clé qui a servi pour une autre personne ou une autre organisation est refusée tant que le journal de
  l'équipe plateforme s'en souvient : vérifiez l'empreinte avec le destinataire, par un canal déjà connu. **Condition** : une
  machine de confiance au disque chiffré, avec `tar` et `gpg` ; un arrêt forcé du programme ou de la machine peut y
  laisser du clair. Les fichiers joints ne sont pas examinés : ils peuvent porter un secret.
  **Comptes hébergés** (`hostedLinks`) : la commande ne connaît pas vos connecteurs. Appelez `exportOrganization({ org, out, by,
  publicKey, contact, reason, request, privateSpace, hosted: exportedSends })` de `/operator` (`exportedSends` vient de `/server`),
  depuis un script qui appelle `registerConnectors`, avec `PLATFORM_ADMIN_DATABASE_URL` et `PLATFORM_VAULT_KEY`. L'archive d'une
  personne porte alors ses envois des quatre-vingt-dix derniers jours ; la commande seule la refuse. `contact` est aussi l'adresse où
  une personne demande la copie de ses accords.
- **Import d'une organisation** : `pnpm exec oto-platform org import --in <dossier déchiffré> --org <slug> --prefix
  <préfixe>` vérifie l'export et dit ce qui viendrait, avec chaque personne rapprochée et son rôle, les
  règles de gestion et d'écriture, et chaque connecteur privé avec ses hôtes, cherchés dans le DNS ; `--yes --by <email>`
  crée l'organisation, sous de nouveaux identifiants. Les personnes déjà connues de l'instance y entrent simples
  membres, sauf celles que `--admin <email>` nomme ; ni lien public, ni compte connecté, ni accès de l'équipe de
  l'instance n'est repris. Prévoir environ 700 Mo de mémoire pour 200 000 blocs.
- **Activer un connecteur par script** : `pnpm exec oto-platform connectors activate <nom> --org <slug> --by <email>
  --declaration <module>` dit ce qui serait fait ; `--apply` active, comme `POST admin/connectors/<nom>/activation`. `<module>`
  est un fichier à vous, qui appelle `registerConnectors` et réexporte `activatingConnector` de `/server` ; en TypeScript,
  avec `NODE_OPTIONS="--import tsx"`. `--by` : un membre de l'équipe plateforme, avec un accès en cours à l'organisation.
  Demande `PLATFORM_ADMIN_DATABASE_URL` et `PLATFORM_DATABASE_URL`.
- **Purge d'une version de connecteur privé** (un secret écrit par erreur dans une définition) : `pnpm exec oto-platform
  private-connector purge-version --org <slug> --namespace <custom_…> --version <n>` dit ce qui serait purgé ;
  `--yes --by <email>` remplace son document, et celui de ses copies au même contenu, par un tombeau vide et l'écrit au journal de l'équipe plateforme. La version
  servie est refusée : en servir une autre d'abord, ou retirer le connecteur. `--version` se répète (un secret repris
  par plusieurs versions) ; `--place <place>` (`connector.headers.X-Token`) dit aussi les versions non purgées qui
  portent la même valeur à cette place. Une purge ne dispense pas de faire tourner le secret chez le fournisseur : il
  reste quelques jours dans les sauvegardes de la base.

- **Clé** : `PLATFORM_VAULT_KEY`, 32 octets en base64 (`openssl rand -base64 32`), dans l'environnement serveur de
  l'application, jamais en `NEXT_PUBLIC_`. Lue à l'usage seulement : sans elle, l'application démarre, et poser un
  secret ou appeler un connecteur réel lève `PlatformConfigError` qui la nomme. Pour la changer : la nouvelle dans
  `PLATFORM_VAULT_KEY`, l'ancienne dans `PLATFORM_VAULT_KEY_PREVIOUS` (déchiffrement seul), déployer, puis
  `pnpm exec oto-platform accounts reseal` (à blanc) et `accounts reseal --yes`, qui rechiffre sous la nouvelle clé ce
  qui l'est encore sous l'ancienne, secrets des applications OAuth des connecteurs privés compris ; retirer `PLATFORM_VAULT_KEY_PREVIOUS` quand il n'y a plus rien à rechiffrer
  (`docs/exploitation/installer-un-hote.md` du dépôt). Sans la précédente, un secret chiffré sous une autre clé est
  illisible : le reposer.
- **Écran Connecteurs** (lot 1) : un membre y ajoute son compte personnel (`POST admin/accounts`, `owner_kind:
  "user"`, à son nom ; le premier compte d'un connecteur jamais activé l'active, un connecteur fermé par un
  administrateur le refuse), renomme et décrit un compte qu'il gère (`PATCH admin/accounts/<id>`, `{ label?,
  description? }`), le réactive (`POST admin/accounts/<id>/enable`) et le teste. Services de `/server` :
  `updateAccount`, `enableAccount`, `probeConnector`. Base : migration
  `20261117220000_v1_8_0.sql` (sa première partie).
  Application OAuth d'un connecteur privé : passez `applications: await orgConnectorApplications(db, identity, { origin })`
  (de `/server` ; `origin` : celle de l'adresse de l'organisation, `null` si elle n'est pas connue) dans
  `DonneesDesConnecteurs`. Vide hors d'un administrateur ; sans elle, l'îlot « Application OAuth de … » n'apparaît pas, et
  personne ne peut enregistrer l'application, donc se connecter. Base : migration
  `20261222165359_v3_5_0.sql` (sa troisième partie).
- **Compte** : à l'écran Connecteurs (un connecteur déclaré y prend des comptes réels, avec leur formulaire), par
  `admin_connector` `create_account` avec `mode: "reel"`, ou par `createAccount` de `/server`. Un compte simulé d'un connecteur réel est refusé
  (`invalid_arguments`), un compte réel ou de bac à sable d'un connecteur simulé aussi (`unavailable_in_v1`).
- **Secret et réglages** : jamais par un outil MCP. À l'écran Connecteurs, « Saisir la clé » ou « Remplacer la clé »
  dans le détail d'un compte réel : la page passe à l'écran `formulaires: await orgConnectorAccountForms(db, identity)`
  (de `/server` : ceux de l'instance et des connecteurs privés de l'organisation) dans `DonneesDesConnecteurs` ; sans
  eux, l'écran ne crée que des comptes simulés. L'écran écrit par
  `POST /api/platform/admin/accounts/<id>/secret` (`{ secret?: { champ: valeur | null }, settings?: { réglage:
  valeur | null } }`), réservée à qui gère le compte ; un nom absent est gardé, `null` ou vide l'efface ; le secret
  n'est jamais relu (« posé le … »). Par le service `setAccountSecret(db, identity, { account_id, input })` de
  `/server`, ou par l'outillage, les champs en objet JSON sur l'entrée standard, la clé (`PLATFORM_VAULT_KEY`) et l'URL
  d'administration (`PLATFORM_ADMIN_DATABASE_URL`) dans l'environnement du shell (chargées d'un fichier non commité,
  jamais tapées dans la commande ni passées en argument) :

  ```bash
  pnpm exec oto-platform accounts secret --account <id du compte> --setting region=eu < champs.json
  ```
- **Appel** : un compte réel sans secret, sans un champ qu'exige l'authentification ou dont un réglage manque est
  refusé (`not_enabled`, qui dit à qui demander), un compte simulé d'un connecteur réel aussi ; un 401 ou un 403 du tiers rend `upstream_error`, sauf une ligne qui marque le compte (état d'un compte, ci-dessous), un débit dépassé `rate_limited`.
- **État d'un compte** : une ligne de la table d'erreurs qui marque le compte (`marksAccount`, à condition sur le corps
  ou non, `body`) rend `credential_rejected` (clé refusée) ou `quota_exhausted` (crédits épuisés), au statut 502, et
  marque le compte (`accounts.health.mark`, par `platform.mark_account`) ; le refus dit la marque, sa date et à qui
  demander. Le compte reste résolu et appelé ; le premier appel réussi lève la marque. L'écran Connecteurs la montre
  (`AccountView.mark`), le contexte et `admin_connector accounts` la disent, le journal note `account_marked` et
  `account_mark_lifted` en `args._outcome`. Une écriture de la marque qui échoue laisse l'issue du tiers (un succès
  reste un succès), loggée en erreur et notée `account_mark_failed` ou `account_mark_lift_failed`. Base : migration `20261017150000_platform_etat_des_comptes.sql`.

## Pseudonymiser les personnes

Les noms, courriels, téléphones et adresses des personnes que vous déclarez partent vers l'assistant en jetons
(`client#7k2m9q4x1b3nd`) : résultats et refus des outils MCP, prompts, MCP admin. Le journal et les retours les
gardent pseudonymisés à l'écriture. Les écrans, l'API et `callFunction` restent en clair. Une fonction qui porte un
plafond d'envoi (`send`, un message direct depuis un compte hébergé) y est refusée (`forbidden`, raison
`pseudonymized_recipient`), `callFunction` compris : la personne envoie depuis le service lui-même. L'accord des autres
envois se donne sur des jetons ; le récapitulatif dit où vérifier le vrai destinataire.

- **Clé** : `PLATFORM_PSEUDONYM_KEY`, 32 octets en base64 (`openssl rand -base64 32`), dans l'environnement serveur
  seulement. Absente, mal écrite ou changée (chaque organisation garde un témoin de la clé), tout appel MCP d'une
  organisation est refusé (`internal`) : rien ne part en clair.
- **Base** : migrations `20261019110000_platform_pseudonymes.sql` et `20261019120000_platform_pseudonymes_lecture.sql`
  (sel et génération par organisation).
- **Déclarer** : au chargement de la route, avec vos autres déclarations.

  ```ts
  registerSensitiveEntities([{
    kind: "client", // a-z0-9, 2 à 10 caractères ; email, phone, iban, nir, card et name sont réservés
    list: async (org) => (await clientsOf(org.id)).map((c) => ({
      id: c.id,
      values: { lastName: c.nom, firstNames: c.prenoms, emails: [c.email], phones: [c.tel], addresses: [c.adresse], aliases: [c.raison_sociale] },
    })),
    read: async (org, id) => valuesOf(await clientById(org.id, id)), // null : la personne n'existe plus
  }])
  ```

  Une déclaration mal formée lève `TypeError`. Option `tokens: "reference"` : chaque entité porte `reference`
  (`c-7k2`, `[0-9a-z][0-9a-z-]{0,23}`, unique, opaque, non séquentielle), corps de son jeton à la place du HMAC ; une
  référence absente, en double ou qui contient le nom, le prénom, le courriel ou six chiffres du téléphone refuse le
  dictionnaire.
- **Allumer par organisation** : `registerSensitiveEntities(kinds, { enabled: async (org) => … })`, lu à chaque appel
  (`org.id`), sans redémarrage ; mettez en cache de votre côté. Sans `enabled`, toutes les organisations sont allumées.
  Éteinte, une organisation est servie comme sans déclaration (en clair, sans avis des jetons), mais une conversation
  commencée allumée garde ses jetons : reçus en argument, ils se résolvent encore. Rallumée, les mêmes jetons. Un
  `enabled` qui lève ou ne rend pas un booléen refuse l'appel (`internal`), rien en clair.
- **Invalider** : `await invalidateSensitiveEntities(db, org)` après toute écriture d'une personne déclarée
  (création, changement, effacement) ; sinon le dictionnaire gardé sert l'ancienne liste jusqu'à 5 minutes.
- **Repasser un résultat** de `callFunction` à un assistant : `await pseudonymize(db, org, result)` d'abord.
- **Fonctions de l'hôte** : `entityArguments` de `defineErpFunction` (chemin pointé de l'argument → sorte, e.g.
  `{ client: "client" }`) ; le jeton que l'assistant y passe arrive à `run` en identifiant, et un jeton d'une autre
  sorte est refusé. Ailleurs, vos arguments reçoivent le jeton tel quel.
- **Fiches** : `output.entityFields` de `defineErpFunction` nomme les champs de `data` qui portent le nom d'une
  personne, e.g. `{ entityFields: [{ kind: "client", id: "id", fields: ["nom", "prenoms"] }] }` (`at: "clients"` pour
  une liste). Servis à l'assistant, ils deviennent le jeton de la personne, et ces valeurs quittent votre texte ; une
  personne inconnue du dictionnaire : `[withheld]`. `callFunction` reste en clair.
- **Bornes** : 50 000 entités par organisation (mesuré : 2,8 s de construction, 83 Mo gardés) ; au-delà, refus.
- Ce qui est reconnu : prénoms et nom dans les deux ordres, premier prénom, initiale, civilité devant le nom, forme en
  chemin de chacune (`camille_dupre`, `acme_sa`) et d'adresse web (`camille-dupre`), le nom seul, courriels, désignations
  libres, ligne de voie, téléphones en chiffres. Le nom seul se masque s'il a au moins 3 lettres et n'est ni un mot commun
  ni un prénom courant (« Lefort », « Durand ») ; le prénom seul reste en clair. Une forme commune à deux personnes devient
  un jeton à sens unique (`name#…`).
- Courriels et téléphones de personnes non déclarées : trouvés par leur forme (courriel à domaine, téléphone en `+` ou
  `00`, ou français à dix chiffres par paires), servis en jeton à sens unique (`email#…`, `phone#…`), le même pour la
  même valeur ; dans toute organisation de l'hôte, même sans entité. Un numéro national étranger sans indicatif reste en
  clair.
- Mots courants : `server/pseudonym/words/`, généré par `scripts/mots-courants.mjs` du dépôt ; les mots communs du lexique
  de Grammalecte 7.7 (MPL 2.0, sa notice en tête du fichier) et les prénoms du fichier des prénoms de l'Insee (Source :
  Insee, paru le 16/07/2026, Licence Ouverte 2.0).
- Un jeton que l'assistant recopie se résout : chemin de `read`, de `write` et d'une fonction native (la page qui
  existe), requête de `find`, phrase de `context` et `q` d'un tableau (« prénoms nom »), argument d'entité de vos
  fonctions, clé de ligne d'un tableau (la ligne qui existe) ; `find` de `replace_text` et un filtre de `table.*` se
  comparent au texte tel que l'assistant l'a lu, et le texte en clair change. Un jeton
  inconnu est refusé (`invalid_arguments`, raison `unknown_pseudonym`), comme un jeton à sens unique là où il faut une
  personne (`one_way_pseudonym`) ; une fonction de connecteur refuse tout jeton (`forbidden`, `pseudonym_not_accepted`).
- Un jeton s'écrit `<sorte>#<corps>`. Une suite de cette forme dont la sorte n'est ni déclarée ni réservée est du texte
  (l'ancre `guide#installation` d'une adresse) ; d'une sorte déclarée, elle est un jeton, refusé s'il est inconnu.
  Choisissez une sorte que vos textes n'écrivent pas devant un `#` (`client` plutôt que `issue`).
- **Limite assumée** : un nom qui est aussi un prénom courant ou un mot commun (« Martin », « Brun ») reste en clair quand
  il est seul, sans prénom ni civilité ; le prénom seul aussi. Les masquer masquerait trop de mots ordinaires. Pour vos
  fiches, déclarez les champs nom et prénoms (`output.entityFields`) : ils partent en jetons.

## Widgets dans la conversation

Un résultat de `call` ou de `read` peut s'afficher rendu dans Claude et ChatGPT (MCP Apps) : un tableau, une
fiche, une page, ou une vue de l'ERP. Éteint par défaut, le MCP reste en texte seul.

- **Allumer** : `handleMcpPost(request, { verifyToken, defer, widgets: true })` dans `src/app/api/mcp/route.ts`.
  Les six outils ne changent pas ; `call` et `read` gagnent la méta du widget et le serveur sert son bundle
  (`ui://oto/view.html`). Sans `widgets`, rien de ce qui est servi ne change.
- **Vues du paquet** : `table` et `record` (`table.rows`, `table.claim`), `page` (une page lue entière), sans
  rien à construire : le bundle est livré dans le paquet.
- **Vues de l'ERP** : un fichier `.tsx` par vue dans un dossier de l'application (`src/widgets/devis.tsx`), dont
  l'export par défaut est un `ErpView` (`import type { ErpViewProps } from "@otomata_tech/oto_platform/widgets"`) :
  il reçoit `result` (les données que `run` a rendues), `theme`, et `call(fn, args)` pour appeler une fonction du
  catalogue, jamais avec `confirm`. Construire : `oto-platform widgets build --views src/widgets --out
  src/lib/widgets.generated.ts`, qui demande en `devDependencies` `vite`, `@vitejs/plugin-react`,
  `vite-plugin-singlefile`, `@tailwindcss/postcss`, `tailwindcss` et `@modelcontextprotocol/ext-apps`. Puis, dans
  `src/lib/fonctions-metier.ts`, `registerWidgetViews(WIDGET_BUNDLE)` avant `registerFunctions`, et
  `view: "devis"` dans `defineErpFunction`. Une fonction dont la vue n'est pas dans le bundle inscrit lève
  `CatalogRegistrationError`. Sans vue de l'ERP, rien à construire ni à installer.
- **Actions** : « Lignes suivantes » d'un tableau et `call` d'une vue de l'ERP passent par l'host vers l'outil
  `call`, sous le `ctx` de la conversation ; une suite proposée part en message à l'assistant.

## Servir en liste fermée

Par défaut, un assistant reçoit tout ce que le paquet apporte, y compris ce qu'une mise à jour ajoute. Un hôte qui
doit classer chaque sortie avant de l'ouvrir déclare sa surface, une fois, dans le module que chaque route du paquet
importe (comme `registerFunctions`) :

```ts
import { registerHostSurface } from "@otomata_tech/oto_platform/server"

registerHostSurface({
  functions: ["table.schema", "table.rows", "node.access"],
  capabilities: ["prompts"],
  fetchCallerUrls: false,
})
```

- **`functions`** : les fonctions du paquet servies à un assistant, par nom. Une fonction absente est inconnue de
  l'assistant (`find`, `read`, `call`, `context`), et le paquet ne la cite plus (suites, descriptions des outils). Vos
  fonctions (`registerFunctions`, `registerConnectors`) ne sont pas concernées. Un nom inconnu du paquet lève
  `CatalogRegistrationError` : après une montée de version, la liste des fonctions du paquet est dans le message.
- **`capabilities`** : les capacités MCP facultatives servies, parmi `prompts` et `resources` (le widget).
- **`fetchCallerUrls`** : `false` coupe tout téléchargement d'une adresse fournie par un appelant (`source_url`).
- `registerHostSurface(null)` retire la déclaration. Le MCP d'administration et les routes de l'API ne sont pas
  couverts : vous montez ces routes vous-même.

## Capacités par organisation

Un hôte qui vend le paquet par offres borne certaines écritures de chaque organisation (ADR-022) ; le
paquet ne connaît ni offre, ni prix, ni prestataire. Sans rien enregistrer, rien ne change.

- **Où** : `registerOrgLimits({ read, raiseUrl? })` de `@otomata_tech/oto_platform/server`, une fois,
  dans un fichier importé pour son effet en tête des trois routes qui montent une porte (comme les
  fonctions métier) et des pages qui montrent un geste limité (Équipes, Connecteurs) ; une route qui
  l'oublie sert sans limite.
- **Valeurs** : `read({ id, slug })`, synchrone ou non, rend un `OrgLimits` (`orgLimitsSchema` de
  `/schemas`, toutes les clés facultatives, absente = sans limite) ou `null` : `members_max` (membres
  et invitations en attente, contrôlé à l'invitation), `teams_max` (0 ferme la création d'équipes),
  `connectors_max` (connecteurs actifs), `storage_bytes` (10 Go sans valeur), `account_owner_kinds` et
  `accounts_per_owner_max` (contrôlés à la création et à la réactivation d'un compte de connecteur), `host_seats_max`
  (par nom de connecteur à compte rattaché payé par la clé de l'hôte, les personnes qu'un administrateur peut y
  désigner : `assignConnectorSeat`, `admin/connector-seats/<connecteur>`, l'écran Connecteurs ou, pour l'équipe plateforme,
  `admin_connector assign_seat` du MCP admin ; `removeConnectorSeat` désactive ses
  comptes du connecteur et rend les identifiants à supprimer chez le tiers, `releasedLinkedIds` ; seule une personne
  désignée, parmi les `max` premières, branche, relie au retour ou réactive un compte de ce connecteur, et chaque appel
  servi par son compte le vérifie (le plafond est relu chez l'hôte à chaque appel de ce connecteur : `read` doit être rapide), sinon
  `forbidden`, `details: { reason: "seat_required", administrators }` ; une clé qui nomme un
  autre connecteur refuse comme une valeur hors schéma : un hôte qui pose `host_seats_max` appelle donc
  `registerConnectors` avant, au même chargement, sinon chaque geste bridé de l'organisation refuse en `internal` ;
  une source enregistrée donne une valeur pour chaque connecteur à sièges, 0 pour le fermer : sans elle, la désignation
  et la garde du branchement refusent en `internal`, et la liste et `orgLimitsView` le montrent à `max: null`, une ligne
  au journal du serveur).
  Les identifiants chez le tiers libérés (retrait d'un siège, d'un membre, d'un compte relié ; supprimer une
  organisation supprime ses comptes, raison `account_deleted`) attendent leur suppression chez le tiers dans
  `platform.hosted_releases`, lue par le rôle du serveur ; un identifiant relié de nouveau, ou dont le
  compte est réactivé, en sort. Le serveur de
  l'hôte la vide (« File des identifiants libérés », plus bas). Elle est appelée à
  chaque écriture bridée et par `orgLimitsView` ; une clé inconnue, une valeur hors schéma ou une
  exception refusent l'écriture (`internal`), jamais « sans limite ».
- **Refus** : `forbidden`, `details: { reason: "limit", limit, max }` ; le stockage, `too_large`,
  `details: { reason: "quota", max }`. Même refus par l'API, le MCP et le MCP admin. Baisser une limite
  ne supprime rien : seule la création suivante est refusée.
- **Écrans** : la page passe `orgLimitsView(db, identity)` à `EcranEquipes` (`limites`) et à
  `EcranConnecteurs` (`donnees.limites`, pour tout membre) ; le geste au plafond est grisé, et un administrateur voit
  « Relever la limite », vers `<raiseUrl>?capacity=<nom>` (`raiseUrl` : `https://…` ou un chemin de
  l'hôte, résolu sur l'adresse de l'organisation). `AdressesDuRail.abonnement` ajoute l'écran
  « Abonnement » de l'hôte aux réglages de l'entreprise. `orgLimitsView` rend aussi `hostSeats` : pour chaque connecteur
  de `host_seats_max`, `{ max, used, linked }` (désignées, comptes branchés dans l'organisation, ce que l'hôte facture ;
  `max: null` pour un connecteur à sièges que la source enregistrée ne nomme pas) ;
  `{}` sans sièges ; sans limite comptée ni connecteur à sièges à montrer, aucune lecture de la base, mais une source
  enregistrée qui ne nomme pas un connecteur à sièges la fait lire pour lui (`max: null`). La liste des sièges dit de chaque désignée si elle est branchée (`linked`).
  L'écran Connecteurs montre les sièges si la page lui passe `donnees.sieges: await orgConnectorSeats(db, identity)`, lu
  pour tout membre, pour chaque connecteur à sièges actif dans l'organisation (`active`) : à l'administrateur, les
  désignations, qu'il attribue et retire (un plafond illisible ou à 0 : retrait seul), et celles d'un connecteur qui
  n'est pas actif mais en garde (`active: false`, retrait seul ; désactivé, `adopted`, ou jamais adopté et désigné
  d'avance, `adopted: false`) : un hôte qui affiche `orgConnectorSeats` n'y propose pas d'attribution ; au membre, s'il a un siège (`held`), sans le
  plafond, d'un connecteur actif seulement. Sans `sieges`, rien ne change. Au plafond, l'équipe plateforme est refusée comme tout administrateur.
- **Sièges ramenés au plafond** : quand le plafond baisse ou que l'offre descend, le serveur de l'hôte appelle
  `syncHostSeats(orgId, connector)`, sans personne connectée, dans un processus qui a enregistré `registerOrgLimits`
  (sans source, `internal`) et pour un connecteur à sièges (sinon `invalid_arguments`) : le plafond est relu chez l'hôte,
  un nombre explicite (0 ferme les sièges ; une source qui répond sans `host_seats_max` pour ce connecteur, abonnement
  introuvable ou cache vide, refuse en `internal` et ne retire rien), les désignations les plus récentes au-delà sont retirées comme par `removeConnectorSeat`, et la
  fonction rend `{ removed: [{ userId, releasedLinkedIds }], releasedLinkedIds }` à supprimer chez le tiers. Idempotente ;
  une organisation inconnue, `not_found`. Une clé absente n'est jamais un plafond : quand une source de limites est
  enregistrée mais répond sans `host_seats_max` pour un connecteur à sièges (abonnement introuvable, cache vide), la
  garde du branchement refuse en `internal` au départ, au retour et à la réactivation d'un compte relié, sans rien
  écrire, comme `syncHostSeats` refuse plutôt que d'en déduire un plafond de 0 ; un hôte qui enregistre
  `registerOrgLimits` donne donc un nombre pour chaque connecteur à sièges, 0 pour le fermer : il n'a plus de moyen de
  dire « ouvert sans désignation ». Sans aucune source enregistrée, la garde ne s'applique
  pas (pas de sièges, comme les autres limites), et `syncHostSeats` refuse en `internal`.
- **Aperçu de la mise au plafond** : avant de baisser un plafond, le serveur de l'hôte appelle
  `previewHostSeats(orgId, connector, max?)`, sans personne connectée, qui rend `{ max, removedDesignations,
  disabledAccounts }` : combien de désignations `syncHostSeats` retirerait et combien de comptes il désactiverait, sans
  rien écrire (ni désignation, ni compte, ni identifiant en attente, ni journal) ni rien verrouiller. `max` est le
  plafond projeté, pas encore écrit chez l'hôte ; sans lui, celui de `registerOrgLimits`, avec les refus de
  `syncHostSeats`. Migration `20261217105132`.
- **Décompte des sièges sans personne** : pour facturer ses sièges depuis une tâche planifiée ou un webhook de paiement,
  le serveur de l'hôte appelle `hostSeatsUsage(orgId, connector)`, qui rend `{ max, used, linked }` comme
  `orgLimitsView.hostSeats` : le plafond lu chez l'hôte (`null` quand la source enregistrée ne le donne pas, une ligne
  au journal du serveur, ou sans source), les désignées et les comptes branchés. Une lecture : rien n'est écrit ni
  refusé pour un plafond absent ; un connecteur qui ne peut avoir de sièges, `invalid_arguments` ; une organisation
  inconnue, `not_found`. Migration `20261217105132`.
- **File des identifiants libérés** : `pendingHostedReleases(connector)` rend, sans personne connectée, les
  identifiants chez le tiers en attente de suppression, `[{ linkedId, reason, queuedAt }]`, rangés par date : ceux
  qu'aucun compte en usage du connecteur ne porte plus, dans aucune organisation (la file n'a pas d'organisation ; un
  compte réactivé en sort). L'hôte supprime chacun chez le tiers, puis appelle
  `settleHostedRelease(connector, linkedId)`, qui le sort de la file sous son verrou s'il est toujours libéré : `true`,
  sinon `false` (relié de nouveau entre-temps, déjà sorti, ou de nouveau en usage). Supprimer d'abord, sortir ensuite :
  un arrêt entre les deux laisse l'identifiant en file, supprimé de nouveau au tour suivant (le tiers doit tenir une
  suppression répétée pour faite). Migration `20261217105132`.
- **Compteurs sans session** : `orgUsage(orgId)` rend `{ members, pendingInvitations }` d'une organisation
  hors de toute requête d'une personne (tâche planifiée, webhook de paiement), pour prévenir d'un seuil sans
  refuser ; `null` pour une organisation inconnue.

## Inscription libre

Une personne connectée crée une organisation, autant qu'elle en veut, et en devient l'administratrice
(ADR-023). Désactivée par défaut : un ERP garde l'entrée sur invitation seule.

- **Activer** : `handlePlateforme(request, { …, signup: { orgCreation, admit? } })`. `orgCreation` est le
  point de création de l'hôte (`OrgCreationHook`, les adresses de la nouvelle organisation) ; `admit({
  email, request, acceptedTerms })` son contrôle d'abus (captcha, débit par IP, domaines jetables) : un texte refuse
  l'inscription avec ce texte, `null` l'admet.
- **Écran** : la page de l'hôte monte `FormulaireDInscription` dans `EcranDAuthentification` ; il
  appelle `POST /api/platform/signup` en deux temps : l'aperçu, sans `confirm`, part seul après une pause de
  frappe et donne l'adresse lue sous le nom (il passe par `admit` à chaque pause) ; le bouton « Créer
  l'organisation » crée au premier clic. La personne part ensuite à l'adresse de la nouvelle organisation dès
  qu'elle répond, où elle se reconnecte (la session est liée à l'adresse) ; d'ici là, l'écran « Votre espace
  se prépare » dit les étapes et avance une barre, sans lien vers l'adresse ; au bout de deux minutes sans
  réponse, il le dit, donne le lien et propose « Réessayer ».
  La personne ne saisit que le nom : l'adresse et le préfixe des outils s'en déduisent. Pris, ils cèdent la place à
  une variante libre (`atelier-nord-2`), dont l'adresse se lit sous le nom ; sans variante, ou pour une valeur saisie à
  la main, seul le champ en cause s'affiche, le préfixe sous « Options avancées ». Un nom dont on ne tire rien de
  valide rend les deux champs. Le nom se juge à la sortie de son champ ou à Entrée, jamais pendant la frappe.
  L'aperçu joue la création dans une transaction annulée ; sur un conflit, `orgCreation.addresses` est aussi appelé
  pour chaque variante essayée (8 au plus) : il ne doit rien réserver.
  `conditions={{ libelle, url }}` y ajoute une case obligatoire vers les conditions de l'hôte ; le corps porte
  alors `accepted_terms: true`, qu'`admit` reçoit (`acceptedTerms`) pour refuser sans elle et en garder la preuve.
- **Comptes** : l'inscription marche dans les deux modes d'émetteur. En mode OIDC (Logto, Keycloak), l'inscription chez l'émetteur est la sienne, et l'inscription au paquet
  crée l'identité de la personne. En mode Supabase, `hook_before_user_created` refuse tout compte sans
  invitation : l'hôte qui ouvre l'inscription, ou dont l'ERP crée lui-même les comptes, le désactive par
  `pnpm auth:settings … --open-signup --apply` (§ Installer dans une application, étape 7). Le lien magique d'une invitation
  porte un jeton dans les métadonnées du compte créé (`user_metadata.platform_invitation`) : une invitation qui en garde
  l'empreinte n'admet que ce jeton, jamais la seule présence de la métadonnée. Un hôte qui écrit son propre hook (rôle
  `supabase_auth_admin`) appelle `platform.verify_invitation_token(email, jeton)`, vrai pour une invitation ouverte de
  cette adresse et de ce jeton.
- **Plusieurs organisations** : la page passe `listMyOrganisations(db, identity, requestHost)` à `RailApplication`
  (`organisations`) : à partir de deux, le menu de l'entreprise porte la bascule, qui mène à l'adresse de
  l'organisation choisie. `AdressesDuRail.inscription` (le chemin de la page d'inscription) y ajoute « Créer une
  organisation ».
- **Refus** : `email_required`, `signup_refused` (le
  texte d'`admit`, dans `details.text`), `rate_limited` (`details.retry_after_s`) au-delà de 20 aperçus par minute ou de 200
  par jour et par personne, comptés dans le processus avant `admit` (une création sur un nom pris compte aussi ; une
  création qui aboutit n'est ni comptée ni refusée), `conflict` pour un slug, un préfixe ou une adresse pris (`details` : `field`, `org` ou
  `prefix` ; `host`, l'adresse prise ; `suggestion`, une variante libre `{ org, prefix, host }`, absente si aucune
  n'est trouvée).

## Entrée sans invitation (annuaire de l'ERP)

Par défaut, on rejoint une organisation par une invitation. Dans un ERP dont les comptes existent déjà, un administrateur ouvre l'organisation dans « Équipes & accès » (onglet Membres) : toute personne qui a un compte vérifié chez l'émetteur de l'hôte, avec un email d'un des domaines qu'il nomme, entre comme membre, sans équipe, à son premier écran ou au premier appel de son assistant.

- **Monter** : la page de l'écran passe `entreeSansInvitation={await readOpenEntry(db, identity)}` à `EcranEquipes`, pour qui administre ; l'écran écrit par `PATCH /api/platform/admin/open-entry`. Sans la prop, le réglage n'est pas montré (il reste réglable par l'API).
- **Ce qui n'entre pas** : un email hors des domaines, une personne retirée par un administrateur (jusqu'à une nouvelle invitation acceptée), l'équipe plateforme servie par un accès en cours. Le refus reste `not_member`.
- **Plafond** : `members_max` de `registerOrgLimits` s'applique ; atteint, `resolveIdentity` lève `forbidden` avec `details.reason: "limit"`. L'hôte le traite comme un `not_member` (l'hôte de référence : `src/lib/plateforme/session.ts`) ; la porte MCP le sert elle-même.
- **Mode Supabase** : garder « Confirm email » ; une inscription ouverte à tous donne un compte vérifié à quiconque possède une adresse du domaine, ce qui est le but.

## Une action de l'hôte sur un membre

Un hôte qui tient lui-même les comptes (son émetteur OIDC) peut ajouter un geste au menu « ⋯ » d'un membre, dans « Équipes & accès ».

- **Monter** : la page de l'écran passe `actionSurUnMembre` (`ActionSurUnMembre`) à `EcranEquipes`. Ses textes sont des chaînes, où `{nom}` devient le nom du membre ; `executer` est une Server Action, qui reçoit l'identifiant du membre et rend une `ReponseDeLAction` (`fait`, `refus` ou `reprendre`, un titre, un message, un lien facultatif). Sans la prop, le menu ne change pas.
- **Qui la voit** : un administrateur, sur les autres membres, jamais sur sa propre ligne. Ce n'est qu'un affichage : **la Server Action vérifie seule la session, l'appartenance et le droit**, le paquet ne contrôle rien pour elle.
- **Obstacle** : `obstacle` (la même forme que la réponse) se dit à la place de la question, quand la page sait déjà que le geste sera refusé. L'action le vérifie de nouveau.
- **Ce que l'écran tient** : la question reste ouverte et inerte pendant l'envoi, puis laisse la place à la réponse ; sans réponse, il dit qu'on ne sait pas si le geste a abouti. Il faut donc que l'action, refaite, termine un geste commencé.

## Outils d'administration de l'hôte

L'hôte ajoute au MCP admin de l'équipe plateforme (`/api/mcp-admin`) ses propres outils `admin_<objet>`,
pour un réglage qui vit chez lui (un prix sur devis, un fournisseur qu'il est seul à connaître). Ils sont
servis après les huit outils du paquet, aux mêmes règles : réservés à l'équipe plateforme (401 sans rien
annoncer, `run` jamais appelé), bornes de forme des arguments, code de session `ctx` d'`admin_context`
exigé, champ en trop ou invalide refusé en le nommant, une ligne par appel dans `admin_journal`, et
listés par `admin_context`.

```ts
// src/app/api/mcp-admin/route.ts
import { after } from "next/server"
import * as z from "zod/v4"
import { defineAdminHostTool, handleAdminMcp, makeVerifyToken } from "@otomata_tech/oto_platform/mcp"
import { PlatformError } from "@otomata_tech/oto_platform/server"

const adminBusiness = defineAdminHostTool({
  name: "admin_business",
  title: "Business plan",
  description: "Shows or sets the quoted Business price of an organisation. Pass org = the organisation slug.",
  inputSchema: z.object({
    op: z.enum(["get", "set"]).describe("get: the current price; set: a new price"),
    org: z.string().describe("Organisation slug, e.g. acme"),
    monthly_cents: z.number().int().positive().optional().describe("Monthly price in cents, excluding tax (set)"),
  }),
  async run(args, ctx) {
    const org = await ctx.resolveOrg(args.org) // not_found sans accès plateforme ; journalisée
    if (args.op === "get") return { org: org.slug, monthly_cents: await readPrice(org.id) }
    if (!args.monthly_cents) throw new PlatformError("invalid_arguments", "set needs monthly_cents.")
    await savePrice(org.id, args.monthly_cents, ctx.caller.email)
    return `Business price of ${org.slug} set to ${args.monthly_cents / 100} € a month.`
  },
})

const verifyToken = makeVerifyToken()

export function POST(request: Request): Promise<Response> {
  return handleAdminMcp(request, { verifyToken, defer: (task) => after(task), hostTools: [adminBusiness] })
}
```

- **Déclaration** (`AdminHostTool`) : `name` (`admin_` puis minuscules ASCII, chiffres et `_`, 64
  caractères au plus, jamais le nom d'un outil du paquet ni deux fois le même), `title` facultatif
  (« Platform admin: <title> »), `description` en anglais (servie après « Requires the ctx code from
  admin_context; call it first. », 1 000 caractères en tout), `inputSchema` (un `z.object` plat de
  `zod/v4`, sans `ctx`, que le paquet ajoute en tête et vérifie), `readOnly` (`false` par défaut :
  l'appel est alors un geste, journalisé avant de partir, et ne part pas si le journal ne s'écrit pas) et
  `openWorld` (`true` par défaut : le paquet ne sait pas si l'outil sort de la plateforme). Une
  déclaration fautive fait lever `handleAdminMcp` d'une `Error` qui nomme l'outil et le défaut, avant
  la lecture du jeton.
- **Contexte** (`AdminHostToolContext`) : `caller` (`{ userId, email }`, le membre de l'équipe
  plateforme relu à la requête), `origin` (l'origine appelée), `session` (le code `ctx`) et
  `resolveOrg(slug)`, qui rend l'organisation (`IdentityOrg` : `id`, `slug`, `name`, `prefix`…) si
  l'appelant y a un accès plateforme en cours ou en est membre, sinon le refus `not_found`
  d'`admin_org get` ; la ligne de journal porte alors l'organisation et sa cible (`org:<slug>`), et le
  résultat passe par sa pseudonymisation.
- **Résultat** : un texte, servi tel quel, ou un objet JSON, servi indenté en texte et en champs de
  `structuredContent` ; plafond de 45 000 caractères comme tout résultat.
- **Refus et pannes** : une `PlatformError` levée par `run` est servie telle quelle, avec son code au
  journal ; toute autre exception devient « Internal error. Retry once… », sans son message ni au
  modèle ni au log (ligne constante `host tool <nom> failed`) : journalisez vous-même ce dont vous avez
  besoin.

## Mode jour ou nuit

Le mode est à l'hôte : il pose la classe `.dark` (next-themes ou autre), que les écrans du paquet suivent. Pour que le menu du compte du rail en offre la bascule, l'hôte ajoute `apparence` à ce qu'il prête par `ContexteDeLHote` : `{ mode: "light" | "dark", basculer: () => void }`. Absente, aucune entrée.

## Migrations

Le SQL du paquet ne touche que le schéma `platform` et ne fait qu'ajouter. L'application copie les
migrations du paquet dans les siennes, puis les applique par son propre workflow de migrations,
dans l'ordre du paquet.

```bash
pnpm exec oto-platform migrations sync --to supabase/migrations
pnpm exec oto-platform migrations check
```

- `sync` copie chaque migration du paquet absente de l'application et dit `à jour` pour les
  autres. Une copie modifiée n'est jamais écrasée : la commande nomme le fichier, n'écrit rien et
  sort en code 1 ; le paquet fait foi, l'écart se résout à la main.
- `check` refuse tout objet créé ou modifié hors de `platform`, tout retrait (`drop`, `rename`,
  `set not null`, changement de type), toute fonction de `platform` sans
  `revoke execute … from public` dans le même fichier (fonctions de déclencheur exceptées), et ce
  qui attacherait le schéma à Supabase ou à une extension refusée : clé ou lecture vers
  `auth.users`, extension hors de `pg_trgm`, `unaccent` et `ltree` ; ligne par ligne
  (`fichier:ligne règle`) ; `--file <chemin>` contrôle un fichier seul. Sa place est dans la CI de
  l'application.
- `pnpm exec oto-platform --help` : usage et codes de sortie (0 succès, 1 refus, 2 usage incorrect).

Après chaque montée de version du paquet : `sync`, puis le workflow de migrations de l'application. Une base qui porte
déjà une migration de l'application plus récente que celles de la version : `supabase db push` les refuse sans
`--include-all` (`migrations/README.md`, « Hôtes dont la base porte une migration plus récente que celles d'une version »).

Sans la CLI Supabase, ni copie : `oto-platform migrations apply`, après `db prepare`, sur la connexion
d'administration (`PLATFORM_ADMIN_DATABASE_URL`, ou `--db-url` sans mot de passe), à chaque déploiement.

```bash
pnpm exec oto-platform migrations apply
```

- Elle applique chaque migration du paquet qui manque à la base, dans l'ordre du nom, chacune dans sa
  transaction avec sa ligne d'historique, sur une seule session ; un second passage n'applique rien.
- L'historique est celui de `supabase db push`, `supabase_migrations.schema_migrations`, créé s'il
  manque : un hôte qui a déjà appliqué les migrations par la CLI Supabase ne rejoue rien, et peut
  passer de l'une à l'autre.
- Une migration en échec est annulée entière et nommée (code 1) ; celles d'avant restent appliquées,
  et la commande relancée reprend au fichier en échec.
- Refusée, sans rien appliquer : pendant qu'une autre application des migrations tient la base, ou sur
  une base qui porte le schéma `platform` sans aucune version du paquet dans l'historique (migrations
  appliquées sous d'autres noms) ; ce cas se reprend à la main.

## Après la restauration d'une sauvegarde

Une sauvegarde restaurée fait revenir ce qui a été effacé ou retiré depuis. `erasures replay` le refait depuis la liste
gardée hors de la base. **Le service reste fermé jusqu'à la fin** : tant qu'une ligne reste à revoir, un accès retiré est
encore ouvert.

1. Arrêtez le service et les tâches planifiées, et notez l'heure. Si l'ancienne base répond encore, lancez une dernière
   fois `erasures send`, avant tout retour en arrière. Gardez la sauvegarde **et** une copie (ou les versions) du stockage
   des fichiers jusqu'à l'étape 7 : supprimer une organisation retire ses fichiers, que la base restaurée ne rend pas.
2. Restaurez la base, puis `migrations apply`.
3. À blanc : `erasures replay --since <jour de la sauvegarde> --until <instant>`, avec une clé qui lit et liste les
   versions, et le stockage des fichiers (`PLATFORM_STORAGE_*`). `--until` est l'heure de l'arrêt (étape 1), ou le dernier
   instant sûr si la suite de la liste est douteuse. Un effacement met jusqu'à une période de la tâche à être déposé :
   celui d'après `--until` est tenu pour douteux, même vrai.
4. Un objet douteux arrête la commande. Regardez-le, puis écartez-le : `--skip <clé>`, `--skip unsigned` (tous les non
   signés, comptés) ou `--skip late` (tous ceux d'après `--until`, nommés un par un à l'écran, à juger à la main). Un
   objet écarté le reste aux passages suivants, pour le même `--until`. « Signé d'un autre secret » : ne l'écartez pas sans
   raison, il est vrai si le secret de signature a changé ; relancez avec l'ancien dans `PLATFORM_ERASURES_SIGNING_KEY_PREVIOUS`,
   posé pour la durée du rejeu seulement, jamais dans l'environnement permanent du serveur, puis retiré ; l'ancien secret
   reste au coffre. Presque tout « non signé » : n'écartez rien, vérifiez d'abord le secret et `--list`. Pour refaire ceux d'après que vous jugez vrais,
   terminez d'abord, puis relancez avec un `--until` plus tardif en écartant les autres par leur clé.
   Une organisation ou une personne dont des comptes tiennent une autorisation chez un tiers est refusée : passez par
   `deleteOrganization` ou `forgetPerson` (`/operator`), qui les révoquent, puis relancez ; ou `--accept-unrevoked`, si elles
   ont été révoquées avant la perte. Un compte supprimé seul se refait : s'il tient une autorisation, sa ligne le dit, et
   elle se retire chez le tiers si elle ne l'a pas été avant la perte.
5. Relisez : chaque ligne, l'adresse de chaque personne, le nombre de retraits par organisation. Puis la même commande avec
   `--yes --by <email> --expect <empreinte>` et un `--confirm` par organisation (nom court) et par personne (adresse) à
   supprimer, que vous tapez d'après le compte rendu.
6. Réglez chaque ligne « à revoir à la main », par les gestes ci-dessous, sur la connexion d'administration, chacun dans une
   transaction. Relancez l'étape 3 : une ligne réglée disparaît ; une ligne que vous laissez ainsi s'acquitte par
   `--reviewed <n°>`. Recommencez jusqu'à « 0 refusé, 0 à revoir à la main », code 0 avec `--yes`.
   Une ligne à revoir à blanc le reste pendant tout le passage `--yes`, même si un geste du passage a levé le doute : elle se
   refait au passage suivant.
7. La liste ne porte rien des tables propres à votre application. Elle ne porte pas non plus ce qui a été retiré avant la
   migration qui inscrit sa nature : avant `20261231201500`, les connecteurs refermés, les applications OAuth et les
   adresses retirées, les droits de l'équipe raccourcis. Vérifiez-les avant de rouvrir.
   Le rejeu peut refermer ce qui avait été rouvert avant la perte : un connecteur rendu à l'équipe, une application
   privée saisie de nouveau, un accès prolongé, une adresse rattachée de nouveau. Vérifiez-le avec les administrateurs et
   rouvrez à la main.
   Une application OAuth à adresse de connexion ou à région revient avec l'organisation du tiers qu'elle tenait, même oubliée
   depuis : un administrateur la revérifie à l'écran Connecteurs.
   Demandez aux administrateurs les réglages changés depuis la sauvegarde : la liste ne les porte pas tous. Puis
   `journal purge` et `transit purge`, et rouvrez, tâches planifiées comprises. Les lignes de tableau, commentaires et
   fichiers supprimés un par un depuis la sauvegarde sont revenus sans être nommés : prévenez les administrateurs des
   organisations concernées, pour qu'ils les suppriment de nouveau.

Les identifiants se lisent sur la ligne à revoir. `access_rule`, règle posée ou changée (pour `removed`, le `delete` seul) ;
`<cible>` est `node_id` ou `account_id` selon `target_kind`, `<sujet>` est `subject_user_id` ou `subject_team_id` selon
`subject_kind` (pour toute l'organisation : `subject_org`, comparé et posé à `true`) :

```sql
-- access_rule
delete from platform.access_rules where <cible> = '<target_id>' and <sujet> = '<subject_id>';
insert into platform.access_rules (org_id, <cible>, <sujet>, level)
select org_id, id, '<subject_id>', '<level>' from platform.<nodes ou accounts> where id = '<target_id>';
```

`node_moved`, le contenu et ce qui, dessous, est du même espace, passés à une personne (à une équipe : `'team'` et
`owner_team_id`, l'autre à `null`), **puis** remis dans son dossier d'après : passé à une personne et laissé dans un dossier
partagé, il resterait ouvert à ceux qui lisent ce dossier. Même dossier : la seconde instruction ne change rien :

```sql
-- node_moved
update platform.nodes n set owner_kind = 'user', owner_user_id = '<owner_id>', owner_team_id = null from platform.nodes top
 where top.id = '<id>' and n.org_id = top.org_id and (n.id = top.id or starts_with(n.path, top.path || '/'))
   and (n.owner_kind, n.owner_team_id, n.owner_user_id) is not distinct from (top.owner_kind, top.owner_team_id, top.owner_user_id);
update platform.nodes n set parent_id = p.id,
       path = case when p.parent_id is null then '' else p.path || '/' end || regexp_replace(n.path, '^.*/', '')
  from platform.nodes p where n.id = '<id>' and p.id = '<parent_id>' and p.org_id = n.org_id and n.parent_id is distinct from p.id;
```

`node_left`, remis dans son dossier d'après ; la ligne dit aussi « était passé à » : le geste de `node_moved`. Dossier inconnu de
la base restaurée : choisissez-en un aussi fermé, puis `--reviewed`. Un chemin déjà pris est refusé : ajoutez un suffixe au
dernier segment :

```sql
-- node_left
update platform.nodes n set parent_id = p.id,
       path = case when p.parent_id is null then '' else p.path || '/' end || regexp_replace(n.path, '^.*/', '')
  from platform.nodes p where n.id = '<id>' and p.id = '<parent_id>' and p.org_id = n.org_id;
```

`node_restored`, sorti de la corbeille avec ce qui y est entré avec lui :

```sql
-- node_restored
update platform.nodes n set deleted_at = null from platform.nodes top
 where top.id = '<id>' and n.org_id = top.org_id and n.deleted_at = top.deleted_at and (n.id = top.id or starts_with(n.path, top.path || '/'));
```

`team`, vidée de ses membres, donc sans effet sur aucun accès ; acquittez la ligne par `--reviewed`, et supprimez l'équipe
à l'écran après la réouverture :

```sql
-- team
delete from platform.team_members where team_id = '<id>';
```

`account_secret`, l'ancien secret effacé ; la personne qui gère le compte le saisit de nouveau à l'écran :

```sql
-- account_secret
update platform.accounts set secret_ciphertext = null, secret_fields = default, token_ciphertext = null, token_expires_at = null,
       token_obtained_at = null, granted_scopes = null, provider_grant = null, application_id = null,
       secret_updated_at = now() where id = '<id>';
```

`account_enabled`, le compte réactivé, ou laissé désactivé par `--reviewed` :

```sql
-- account_enabled
update platform.accounts set status = 'active', status_reason = null where id = '<id>';
```

`open_entry_reduced`, l'entrée sans invitation refermée ; un administrateur la rouvre à l'écran, avec les bons domaines :

```sql
-- open_entry_reduced
update platform.orgs set settings = jsonb_set(settings, '{open_entry,enabled}', 'false') where id = '<id>';
```

`second_factor_required`, le second facteur exigé de nouveau ; `<organisation>` est le nom court lu sur la ligne. Vérifiez
d'abord que l'hôte sait le prouver (`PLATFORM_OIDC_SECOND_FACTOR_CLAIM`), sinon plus personne n'entre dans l'organisation :

```sql
-- second_factor_required
insert into platform.second_factor_orgs (org_id) select id from platform.orgs where slug = '<organisation>' on conflict do nothing;
```

`second_factor_lifted`, l'exigence levée, une fois confirmé par un administrateur de l'organisation ; ou laissée par
`--reviewed`, et il la lève lui-même après la réouverture :

```sql
-- second_factor_lifted
delete from platform.second_factor_orgs f using platform.orgs o where o.id = f.org_id and o.slug = '<organisation>';
```

`platform_access_allowed`, l'équipe plateforme autorisée de nouveau par le client : aucun geste ici. Laissez le blocage,
acquittez la ligne par `--reviewed`, et demandez à un administrateur de l'organisation de l'autoriser à l'écran après la
réouverture.

`connector_opening_closed`, un connecteur refermé depuis, que la base restaurée ouvre par l'application de l'organisation. S'il
n'existe qu'ouvert (`onOpening`), refermez-le. S'il est ouvert à tous, le refermer le rend à l'application de l'hôte :
faites-le seulement si c'est bien ce qui avait été voulu, sinon acquittez la ligne :

```sql
-- connector_opening_closed
delete from platform.connector_openings where org_id = '<org_id>' and connector = '<connector>';
```

`connector_opening_changed`, une ouverture changée, ou refermée puis rouverte ; la liste ne porte ni l'application ni les
domaines : demandez-les à qui l'a changée. `<application>` est `host` ou `org`, `<domaines>` des domaines séparés par des
virgules. Dans le doute, refermez-la par le geste précédent :

```sql
-- connector_opening_changed
update platform.connector_openings set application = '<application>', domains = '{<domaines>}'
 where org_id = '<org_id>' and connector = '<connector>';
```

`private_application_replaced`, l'application OAuth d'un connecteur privé saisie de nouveau depuis : l'ancienne effacée,
personne ne s'y connecte, et un administrateur la saisit à l'écran après la réouverture. Même geste pour
`private_application_removed`, si la ligne est à revoir :

```sql
-- private_application_replaced
delete from platform.private_connector_applications where private_connector_id = '<private_connector_id>';
```

`org_application_replaced`, la même chose pour l'application d'une organisation chez un tiers. La base refuse ce geste tant
qu'un compte en dépend : acquittez alors la ligne, et un administrateur saisit le bon secret à l'écran après la réouverture.
`org_application_removed`, à revoir pour la même raison : déconnectez d'abord ces comptes (geste d'`account_secret`), ou
acquittez la ligne et retirez l'application à l'écran après la réouverture :

```sql
-- org_application_replaced
delete from platform.org_oauth_applications where id = '<id>';
```

`org_domain`, une adresse retirée, que sa date de rattachement ne suffit pas à désigner : la ligne nomme celles qui la
partagent. Retirez la bonne, puis acquittez la ligne s'il en reste une :

```sql
-- org_domain
delete from platform.org_domains where host = '<adresse>' and org_id = '<org_id>';
```

`revocation_pending`, une autorisation qui restait à révoquer chez un tiers ; son jeton est parti avec la base perdue, et
aucun geste SQL ne le rend. La personne la retire chez le tiers ; si son compte est revenu avec la sauvegarde, elle peut
aussi le déconnecter à l'écran après la réouverture. Puis acquittez la ligne.

`origins_forgotten`, un nom retiré des origines d'une organisation, que la liste ne porte pas : relancez
`oto-platform origins forget --org <nom court> --yes` avec ce nom, puis acquittez la ligne.

## Mises à jour par Renovate

Chaque version du paquet arrive dans l'application par une pull request Renovate, avec les notes
de `CHANGELOG.md`. L'application Renovate installée sur le dépôt de l'application, son
`renovate.json` étend le preset du paquet :

```json
{
  "extends": ["config:recommended", "github>oto-now/oto-core//renovate/preset"]
}
```

Le preset épingle la version du paquet. Une corrective est fusionnée automatiquement si la CI est
verte. Une mineure attend une revue humaine, sous le label `oto-platform-minor`, parce qu'elle
apporte des nouveautés sans drapeau par organisation (D121) ; une majeure aussi, sous le label
`oto-platform-major`. Dans les réglages du dépôt de l'application : fusion automatique autorisée,
CI exigée avant toute fusion.

## Versions et CHANGELOG

Numérotation sémantique : le paquet ne fait qu'ajouter, un changement cassant est donc une
majeure. `CHANGELOG.md`, embarqué dans le paquet, a un titre par version publiée,
`## <x.y.z> — <AAAA-MM-JJ>`, la plus récente en tête, et `## Unreleased`, vide, au-dessus : les
lignes en attente vivent dans `changelog.d/` du dépôt jusqu'à la version. Sous chaque titre, au plus deux listes, en anglais :

- `### Assistants` : ce qu'un assistant connecté à la plateforme sait faire de nouveau, une phrase
  de 200 caractères au plus par entrée, servie aux assistants dans les nouveautés de `context` ;
- `### Hosts` : ce qu'une application qui installe le paquet doit savoir ou faire, lu dans les
  pull requests Renovate.

Tout changement visible d'un hôte ou d'un assistant a ses lignes dans un fichier neuf du dépôt,
`packages/plateforme/changelog.d/AAAA-MM-JJ-<sujet>.md` (ses listes `### Assistants` et
`### Hosts`, au format du CHANGELOG), dans le commit qui le livre ; rien ne s'écrit sous
`## Unreleased`, qui reste vide. Ces fichiers ne sont pas publiés.

## Publier une version

Réservé aux mainteneurs du dépôt.

1. `pnpm changelog:version <x.y.z>` : verse les fragments de `changelog.d/` (et toute ligne restée
   sous `## Unreleased`) dans la section `## <x.y.z> — <AAAA-MM-JJ>` de `CHANGELOG.md`, puis les
   supprime ; le tag est refusé s'il en reste un.
2. Porter la même version dans `version` de `packages/plateforme/package.json`, et réunir les
   migrations écrites depuis la version précédente en un seul `<horodatage>_vX_Y_0.sql` au contenu
   identique (fiche D124, `migrations/README.md`).
3. `pnpm verify`, puis le commit, poussé sur une branche du dépôt, et la pull request de version
   vers `main` (ou vers `release/x.y.z`, créée sur le tag de départ, pour une version corrective).
4. JB ou Alexis approuve la pull request ; elle fusionne quand la CI est verte. En cas de blocage
   seulement (relecteur absent, correctif urgent), Alexis fusionne sans approbation et le dit en
   commentaire sur la pull request, avec la raison ; le contournement reste tracé. Toute autre
   fusion sans approbation ne publie rien.
5. À la fusion, le workflow `.github/workflows/publish.yml` vérifie cette approbation, pose le tag
   `v<x.y.z>` sur le commit de fusion, contrôle les secrets de l'arbre et de l'historique et les
   migrations, vérifie que le tag, la version et le CHANGELOG concordent, puis publie sur
   npmjs.com avec provenance. Aucun tag ne se pousse à la main. Chaque application hôte reçoit sa
   pull request Renovate.
6. Pour une version corrective partie de `release/x.y.z`, son auteur reporte aussitôt sa section
   du `CHANGELOG.md` sur `main` par une pull request, en y supprimant les fragments qu'elle a versés.

Une version fautive ne se republie pas : JB la signale par
`npm deprecate @otomata_tech/oto_platform@<x.y.z> "<raison>"`, et une version corrective la
remplace par la pull request Renovate suivante ; une application épinglée ne bouge pas tant que
sa pull request n'est pas fusionnée.

Dans ce dépôt, l'application de base consomme le paquet depuis le workspace
(`"@otomata_tech/oto_platform": "workspace:*"`, `@source "../../packages/plateforme/ui";`), sans
passer par npm.
