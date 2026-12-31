# Moteur hors de Next

- **Statut** : validé avec JB le 17/12/2026
- **Dernière révision** : 2026-12-31

## Résumé

Un hôte Node qui n'est pas une application Next (un serveur Fastify en ESM, lancé sous `tsx`) charge le moteur du paquet : les faces `server`, `mcp`, `api` et `schemas`, et la ligne de commande `oto-platform`, sans Next, React, CSS ni Supabase installés. Le paquet reste publié en sources TypeScript, d'un seul tenant : c'est l'hôte qui le transpile, par `tsx` ou par son bundler. Les dépendances paires des écrans et de Supabase sont facultatives ; l'adresse de la base se lit au premier appel ; `oto-platform migrations apply` applique les migrations sans la CLI Supabase, dans l'historique que tient cette CLI.

## Contexte

Le paquet s'installe dans une application Next (ADR-001, [vue d'ensemble](vue-d-ensemble.md)), et tous ses hôtes l'étaient. Un hôte peut pourtant ne vouloir que le moteur : appeler les services en processus (`createPlatformDb`, puis le service), servir le MCP et l'API par ses propres routes, avec ses propres écrans ou sans écran. Les portes HTTP s'y prêtent déjà : `handleMcpPost` et `handlePlateforme` prennent une `Request` et rendent une `Response` du standard Web, la vérification du jeton et le travail après la réponse (`defer`) sont injectés par l'hôte.

Trois obstacles l'en empêchaient :

- `next`, `react`, `react-dom`, `@supabase/supabase-js` et les bibliothèques des écrans étaient des dépendances paires obligatoires : npm et pnpm les installent d'office chez tout hôte ;
- `server/invitations.ts` importait `@supabase/supabase-js` au chargement, alors qu'il ne sert qu'au lien magique du mode Supabase : sans lui, aucune face du moteur ne se chargeait ;
- les migrations ne s'appliquaient que par la CLI Supabase (`supabase db push`), un binaire Go à installer, ou fichier par fichier à la main (`psql`), sans historique.

## Objectifs et non-objectifs

- Un hôte Node sans Next importe `@otomata_tech/oto_platform/server`, `/mcp`, `/api` et `/schemas` sous `tsx`, sans que Next, React, un `.css` ou Supabase soient installés ; la CI le prouve sur le paquet empaqueté, à chaque pull request.
- L'adresse de la base se lit à la première transaction, pas à l'import : l'hôte peut poser l'environnement (celui de ses tests) après avoir importé le moteur. Absente à ce moment, une erreur la nomme.
- Les migrations du paquet s'appliquent par une commande Node du paquet, dans l'ordre, chacune dans sa transaction, rejouable sans effet, avec un historique.
- Hors objectif : publier du JavaScript compilé ; découper le paquet en plusieurs paquets ; déplacer un dossier ; faire tourner les écrans ailleurs que dans Next ; appliquer les migrations au démarrage du serveur (ADR-006) ; appliquer les migrations propres à l'hôte ; adopter tout seul un historique tenu sous d'autres noms.

## Conception

### Ce que charge le moteur

| Face | Ce qu'elle tire au chargement |
|---|---|
| `server` | `postgres`, `zod`, `@otomata_tech/connectors`, `jose`, `ajv`, `aws4fetch`, `fflate`, `nodemailer`, `parse5`, modules de Node |
| `mcp` | `server`, `@modelcontextprotocol/sdk` (son `McpServer` et son transport Streamable HTTP Web Standard, `mcp/transport.ts`), le bundle du widget généré à l'empaquetage (`mcp/widgets/generated.ts`) |
| `api` | `server`, `mcp` (noms des outils) |
| `schemas` | `zod` |

Aucun module de ces faces n'importe `next`, `react`, un `.css` ni `ui/` (relevé le 2026-12-07 ; aucune règle ESLint ne l'interdit hors de `schemas/`, c'est le job `engine-without-next` qui le garde), et aucun n'importe un type de Supabase : `server/oauth.ts` décrit lui-même les méthodes OAuth du client qu'il reçoit (`ConsentAuth`), que l'hôte de référence confronte au vrai client à son `type-check`, et la règle ESLint des imports `@supabase/*` ne l'exempte plus. `@supabase/supabase-js` ne se charge qu'au premier lien magique (`import()` dans `server/invitations.ts`), en mode Supabase seulement ; cet `import()` porte un `@ts-ignore`, sans quoi `tsc` d'un hôte sans Supabase le refuserait (TS2307), et la suite est typée par `MagicLinkAuth`. Les faces `ui`, `share` et `widgets` restent propres à un hôte Next et React.

### Dépendances paires

- **Obligatoires** : `zod` et `@otomata_tech/connectors`, que le moteur importe.
- **Facultatives** (`peerDependenciesMeta`) : `next`, `react`, `react-dom`, `@phosphor-icons/react`, `react-hook-form` et `@hookform/resolvers`, que seuls les écrans importent ; `@supabase/supabase-js`, que seul le mode Supabase charge ; les outils du bundle du widget (`vite` et ses greffons, `tailwindcss`, `@modelcontextprotocol/ext-apps`), facultatifs avant ce document. npm et pnpm n'installent pas une dépendance paire facultative : un hôte Next les déclare dans ses propres dépendances, comme le fait l'application de référence (`packages/plateforme/README.md`, « Installer dans une application »).

### Comment un hôte sans Next charge le TypeScript

- Par `tsx` (`node --import tsx`, ou `tsx server.ts`), qui transpile aussi ce qui est sous `node_modules`, ou par un bundler qui transpile `node_modules/@otomata_tech/oto_platform` (esbuild, Vite, webpack). Le paquet est en ESM (`"type": "module"`) : `tsx` charge ses fichiers comme modules ESM, et un hôte ESM en importe les noms (`import { createPlatformHandler } from "@otomata_tech/oto_platform/api"`) quelle que soit la version de `tsx` ; `--import tsx` et `--import tsx/esm` conviennent tous deux. Un hôte CommonJS les charge par `require`, que Node accorde aux modules ESM sans `await` au premier niveau (Node 20.19 et 22.12, puis suivants).
- Node seul ne suffit pas : sa suppression native des types refuse tout fichier sous `node_modules` (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`), et les imports relatifs du paquet sont sans extension.
- La garde : le job `engine-without-next` de la CI (`scripts/ci/moteur-hors-next.mjs`) empaquette le paquet (`pnpm pack`), l'installe dans un projet Node nu, ESM, avec ses seules dépendances paires obligatoires et `tsx` ; il échoue si une dépendance facultative y est installée, si une face du moteur ne se charge pas sous `tsx` par un import nommé, ou s'y charge en CommonJS (un `default` dans son espace de noms), si un hôte CommonJS ne la charge pas par `require`, si la première transaction sans `PLATFORM_DATABASE_URL` ne lève pas `PlatformConfigError`, ou si `oto-platform --help` ne répond pas ; puis il monte les portes HTTP sur `node:http` ([portes HTTP hors de Next](portes-http-hors-next.md)). Le job `packed-host-build` garde l'autre cas, l'hôte Next.

### Les types du moteur chez l'hôte

`tsc` de l'hôte vérifie les sources du paquet avec les siennes : `skipLibCheck` n'écarte que les `.d.ts`, et le paquet est publié en `.ts`. Trois règles en découlent, pour toute face du moteur :

- **Aucun type d'une dépendance facultative** : absente, elle fait échouer `tsc` (TS2307), puis tout ce qui en dépend (`any` implicite). Le moteur décrit lui-même ce qu'il emploie d'un client fourni par l'hôte.
- **TypeScript 5.8 à 6** : la 5.9 n'admet plus un `Uint8Array` quelconque comme `BlobPart` ou `BodyInit`, seulement un `Uint8Array<ArrayBuffer>` ; les octets passés à un `Blob` ou à `fetch` passent par `sendableBytes` (`server/bytes.ts`), qui ne copie que des octets posés sur un `SharedArrayBuffer`. La 6 infère d'un littéral étalé suivi d'un élément (`sql([...colonnes, "x"])`) un tuple que l'aide de postgres.js refuse (TS2769) : une liste de colonnes allongée passe par `concat`.
- **Un seul SDK MCP** : une dépendance du paquet qui exige une autre version du SDK installe deux SDK chez un hôte npm (ERESOLVE s'il déclare le sien, `npm ls` en erreur sinon), et leurs `McpServer` ne s'accordent pas en types. Les deux portes MCP n'emploient que le SDK (`mcp/transport.ts`).

L'hôte vérifie en `moduleResolution: "bundler"` (ou `module: "preserve"`) : les imports relatifs du paquet sont sans extension, ce que `nodenext` refuse. La garde : le job `engine-typecheck` (`scripts/ci/moteur-tsc-hote-nu.mjs`) empaquette le paquet, l'installe par npm dans un projet nu, ESM, avec ses dépendances paires obligatoires, le SDK MCP du paquet et TypeScript 5.9.3, sans Next, React ni Supabase, puis lance `npm ls --all` et `tsc --noEmit` sous TypeScript 5.9.3, puis 6.0.3, sur un fichier qui importe les quatre faces, et nommément `createPlatformHandler` ([portes HTTP hors de Next](portes-http-hors-next.md)).

### Adresse de la base, lue au premier appel

`server/sql.ts` lit `PLATFORM_DATABASE_URL` à la première transaction (`platformSql`), jamais au chargement du module, et y ouvre le pool unique du serveur ; une variable absente ou illisible lève `PlatformConfigError`, qui la nomme sans sa valeur. Le pool, une fois ouvert, garde son adresse : changer la variable ensuite ne change rien. Aucun module du moteur ne lit l'environnement à son chargement ; ceux qui en ont besoin le lisent à l'appel (coffre, émetteur, stockage). La garde : `tests/unit/sql-session.test.ts` et la sonde du job `engine-without-next`.

### Connexion fournie par l'hôte

`createPlatformDb({ caller, sql })` prend la connexion postgres.js de l'hôte, pour son outillage hors Next (un semeur sous `tsx`) : ce client ne lit pas `PLATFORM_DATABASE_URL`, et ne ferme jamais la connexion, qui reste à l'hôte. Sans `sql`, rien ne change.

- **Mêmes sessions** : `inSession` (`server/sql.ts`) pose le rôle, les claims, les délais et le fuseau comme sur le pool du paquet ; un client sans appelant vérifié est refusé avant toute requête ; un appelant émis est traduit sur cette connexion. Le rôle de connexion attendu est `platform_app`. Un autre doit pouvoir devenir `authenticated` et `platform_server`, sinon la base refuse ; la RLS vaut pour le rôle pris, même quand la connexion est celle du propriétaire.
- **Mêmes garde-fous** : TLS exigé hors de la machine locale, `prefer` refusé (il se replie en clair) ; les options qui changent les conversions du pilote (`transform`, `types`, `fetch_types: false`) sont refusées, car une décision de droit lirait `undefined` une colonne renommée, et ne trouverait plus un élément dans une liste restée en texte. Les deux refus lèvent `PlatformConfigError` à la première transaction, sans valeur de la connexion.
- **Une transaction ne se reprend que sur sa propre connexion** : le même appelant sur une autre, pendant qu'elle est ouverte, est refusé ; les deux peuvent viser deux bases.
- À la charge de l'hôte : la taille et les délais de son pool, et `prepare: false` derrière un pooler en mode transaction.

La garde : `tests/integration/connexion-de-l-hote.test.ts` et `tests/unit/sql-session.test.ts`.

### Appliquer les migrations sans la CLI Supabase

`oto-platform migrations apply`, après `db prepare`, sur la connexion d'administration (`PLATFORM_ADMIN_DATABASE_URL`, ou `--db-url` sans mot de passe), comme les autres commandes à connexion d'administration (`cli/migrations-apply.mjs`) :

- **L'historique est celui de la CLI Supabase**, `supabase_migrations.schema_migrations` (`version`, `name`, `statements`), créé s'il manque, dans la forme que lui donne la CLI (lue sur la CLI 2.107). Une version est le préfixe numérique du fichier, son nom le reste. Ce que l'hôte y a inscrit pour ses propres migrations reste, ignoré.
- **Ce qui part** : chaque migration du paquet dont la version manque à l'historique, dans l'ordre du nom, une plus ancienne que la dernière appliquée comprise (comme `supabase db push --include-all`) ; chacune est nommée à la sortie.
- **Une transaction par fichier**, avec sa ligne d'historique : un échec annule le fichier entier, nommé, et arrête la commande ; les fichiers d'avant restent appliqués, et un nouveau passage reprend au fichier en échec. Le fichier part tel quel, en une requête simple : c'est Postgres qui le découpe ; les instructions gardées dans l'historique sont lues par le découpage de `check:migrations`.
- **Une seule session** : la bibliothèque que la première migration charge (`pg_trgm`, sans laquelle un rôle non superutilisateur ne crée pas la ligne de base) sert aux suivantes, comme sous la CLI ; `reset all` entre deux fichiers, pour qu'un `set` de l'un ne passe pas au suivant.
- **Un seul lanceur à la fois** : un verrou consultatif ; un second lanceur pendant le premier est refusé, sans attendre.
- **Une base déjà installée sans historique est refusée** : le schéma `platform` existe et l'historique ne porte aucune version du paquet (migrations appliquées sous d'autres noms, ou à la main). Rien n'est appliqué ; l'adoption reste une question ouverte.

Un hôte qui applique ainsi les migrations n'a pas besoin de `migrations sync` ; un hôte qui garde `supabase db push` continue comme avant. Les deux lanceurs tiennent le même historique : un hôte peut passer de l'un à l'autre sans rien rejouer, et `platform.applied_migrations()` (`admin_cell`) lit ce que l'un ou l'autre a écrit.

## Décisions et alternatives écartées

- **Publier du JavaScript compilé** (`dist/`), ou **découper le paquet** (un moteur, des écrans) : chaque publication porterait une étape de build, et chaque hôte Next deux paquets à monter ensemble. Écarté par Alexis le 2026-12-07 : le paquet reste publié en TypeScript, d'un seul tenant, et l'hôte s'adapte.
- **Garder le paquet sans `type`**, chargé par `tsx` en CommonJS : un import nommé d'un hôte ESM n'y voit que ce que le chargeur rend détectable à Node (`cjs-module-lexer`) ; sous `tsx` 4.21.0 et avant, l'espace de noms n'est que `default` et l'import nommé échoue (« does not provide an export named »), et un `import()`, que `tsx` réécrit, ne le montre pas. **Des conditions `exports`** (`import`, `default`) vers les mêmes sources ne changent pas le format, que fixent l'extension et `type`. **Des entrées `.mts`** par face doubleraient chaque face. Écartés le 2026-12-08 au profit de `"type": "module"` : aucun fichier `.js` ni `.cjs` dans le paquet, aucun `require`, `__dirname` ni `module.exports` dans ses sources, la ligne de commande déjà en `.mjs` ; les builds Next (Turbopack et webpack) et `tsc` de l'hôte nu n'en voient aucune différence.
- **Une table d'historique propre au paquet** (dans `platform` ou à côté) : un hôte installé par `supabase db push` rejouerait tout, depuis la ligne de base ; `applied_migrations()` et `admin_cell` ne verraient plus rien ; deux historiques divergeraient chez un hôte qui change de lanceur. Écarté au profit de l'historique de la CLI. Son coût : une commande du paquet écrit hors de `platform`, comme `db prepare` ; les migrations, elles, n'en sortent toujours pas (`check:migrations`).
- **Attendre le verrou** au lieu de refuser : deux instances qui démarrent en même temps s'attendraient sans le dire. Écarté.
- **Exécuter le fichier instruction par instruction**, découpé par le paquet : un découpage faux casserait une migration que Postgres lit bien. Écarté : le fichier part entier ; le découpage ne sert qu'à l'historique.
- **Retirer le lien magique du paquet** pour ne plus dépendre de Supabase : le mode Supabase en a besoin. Écarté au profit d'un import à la demande.
- **Garder `mcp-handler`** (1.1.0), qui exige le SDK 1.26.0 exact : **l'aligner** rendrait au paquet les trois failles que corrige la 1.32 ; sa **version 2** demande le SDK 2 (`@modelcontextprotocol/server`), un autre paquet et une migration à part ; un **`overrides`** du SDK reviendrait à chaque hôte npm. Écarté le 2026-12-08 : le paquet n'en employait que le jeton exigé, l'origine publique et un serveur par requête sans SSE, repris dans `mcp/transport.ts` sur le transport Web Standard du SDK ; Redis, SSE et un `setInterval` jamais arrêté partent avec lui.
- **Un `@ts-expect-error`** sur l'`import()` de Supabase : il échoue là où Supabase est installé (l'hôte de référence), faute d'erreur. **Un module JavaScript** chargeant Supabase, avec sa déclaration : la confrontation au vrai client se perdrait. **Un `import()` au nom non littéral** : les bundlers ne l'empaquettent plus, et l'hôte Next le perdrait. Écartés au profit d'un `@ts-ignore` borné à cette ligne.
- **Appliquer les migrations au démarrage du serveur** : toujours écarté (ADR-006, [distribution du paquet](distribution-du-paquet.md)) ; `migrations apply` est une commande lancée par l'hôte, à son déploiement.

## Sécurité et confidentialité

- `migrations apply` tourne sur la connexion d'administration, jamais déployée avec l'application ; une `--db-url` qui porte un mot de passe est refusée, et le mot de passe de l'URL n'est jamais écrit, même dans une erreur. L'application ne porte toujours qu'un secret de base, `PLATFORM_DATABASE_URL`.
- L'historique garde le SQL des migrations du paquet, public, sans secret.
- **Limite : des rôles partagés par toute l'instance.** `anon`, `authenticated`, `platform_app` et `platform_server` sont des rôles de l'instance Postgres, pas d'une base, et leurs noms sont fixes. Deux applications sur une même instance (deux bases) partagent donc ces rôles : `platform_app` hérite de tout ce que l'autre application accorde à `anon` et à `authenticated`, et peut se connecter à sa base tant que `connect` y reste accordé à `public` ; au second `db prepare`, `platform_app`, déjà là, garde son mot de passe, et le second `PLATFORM_APP_PASSWORD` est ignoré. Une base par instance, ou `revoke connect on database … from public` sur les autres bases, jusqu'à ce que la question soit tranchée.

## Écart avec le code

- Le job `bare-postgres` applique toujours la ligne de base par `psql`, et `supabase-local` par `supabase db push` ; `migrations apply` est prouvé par `tests/integration/migrations-apply.test.ts` (une base neuve : tout s'applique, puis rien ; un fichier en échec annulé, puis repris ; une base sans historique refusée), que joue `bare-postgres`. La base locale des tests (`pnpm db:local`, `pnpm verify`) passe encore par la CLI Supabase.
- `engine-typecheck` ne vérifie qu'une configuration de l'hôte (`module: "preserve"`, `strict`, types de Node) et deux versions de TypeScript (5.9.3 et 6.0.3) ; une plus récente s'ajoute par commit.
- La forme de l'historique n'est lue que sur la CLI 2.107 ; la 3.5 du job `supabase-local` n'est pas relue.
- Ce que le serveur fait sans appelant (`withRunnerSession` : grand livre des appels de connecteurs, sièges, travaux en tâche de fond) reste sur le pool du paquet, même appelé avec un client construit sur la connexion de l'hôte : sans `PLATFORM_DATABASE_URL`, `PlatformConfigError` ; avec elle, c'est la base qu'elle désigne.

## Questions ouvertes

- **Adopter un historique tenu sous d'autres noms.** Un hôte qui a copié les migrations sous d'autres horodatages, ou les a appliquées à la main, est refusé par `migrations apply`. Proposé : une option explicite qui inscrit à l'historique, sans les jouer, les versions du paquet que le responsable de l'hôte déclare appliquées, jusqu'à une version donnée, sur le modèle de `supabase migration repair --status applied` ; plutôt qu'une détection automatique (par le contenu des instructions), qui devinerait.
- **Rôles partagés entre deux applications d'une même instance** (§ Sécurité) : préfixer les noms des rôles par installation, ou exiger une instance par application.
- **Pas de transaction commune entre l'hôte et le paquet** : un service ouvre sa propre transaction, même sur la connexion que l'hôte fournit ; l'hôte ne peut pas écrire dans son schéma et dans `platform` d'un seul geste. Faut-il une API qui reçoit la transaction de l'hôte, ou l'hôte s'en passe-t-il (écriture rattrapable de son côté) ?

## Historique

- 2026-12-07 : document ouvert ; dépendances paires des écrans et de Supabase facultatives, Supabase chargé au premier lien magique, garde `engine-without-next`, `oto-platform migrations apply` dans l'historique de la CLI Supabase — plan décidé par Alexis (publication en TypeScript gardée, sans découpage), relu par JB.
- 2026-12-08 : types du moteur vérifiables chez un hôte nu (types Supabase locaux, `sendableBytes`, `mcp-handler` retiré au profit de `mcp/transport.ts`), `node --import tsx` et pas `tsx/esm`, garde `engine-typecheck` — constat d'un hôte Node non Next, relu par JB.
- 2026-12-08 : le paquet passe en ESM (`"type": "module"`) : sous `tsx` 4.21.0 et avant, l'import nommé d'une face par un hôte ESM échouait (« does not provide an export named »), invisible du job `engine-without-next`, qui importait par `import()` sous un `tsx` plus récent ; la sonde importe désormais par noms, exige un espace de noms ESM et charge aussi par `require` — constat d'un hôte Node non Next, relu par JB.
- 2026-12-17 : document validé — décidé par JB (source : relecture du 2026-12-17).
- 2026-12-31 : l'hôte peut fournir sa connexion postgres.js au moteur (`createPlatformDb({ caller, sql })`) — demande de l'issue, à relire.
