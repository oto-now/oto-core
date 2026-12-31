# Portes HTTP hors de Next

- **Statut** : validé avec JB le 17/12/2026
- **Dernière révision** : 2026-12-31

## Résumé

Un hôte Node qui n'est pas Next (un serveur Fastify en ESM, sous `tsx`) monte tout ce que le paquet sert en HTTP par une seule fonction, `createPlatformHandler(options)` de la face `api` : elle reçoit la configuration de l'hôte une fois, au démarrage, et rend un gestionnaire `(Request) => Promise<Response>` qui aiguille le chemin vers les portes existantes (MCP, MCP admin, découverte OAuth, API, fichiers) et répond 404 au reste. L'hôte place ses propres contrôles avant de l'appeler ; le paquet n'a pas de crochets. Les jetons viennent de l'émetteur OIDC de l'hôte, déjà configurable par deux variables, que la découverte OAuth annonce.

## Contexte

Le [moteur hors de Next](moteur-hors-next.md) se charge chez un hôte Node nu. Ses portes HTTP travaillent déjà en `Request` et `Response` du standard Web, l'hôte injectant ce qui lui est propre :

| Porte | Fonction | Ce que l'hôte injecte |
|---|---|---|
| `POST /api/mcp` | `handleMcpPost` (`mcp/handler.ts`) | `verifyToken`, `defer`, `widgets`, `host` (`ServedHost`), `org` (`ServedOrg`) |
| `POST /api/mcp-admin` | `handleAdminMcp` (`mcp/admin/handler.ts`) | `verifyToken`, `defer`, `orgCreation` |
| `GET` et `OPTIONS /.well-known/oauth-protected-resource[/api/mcp \| /api/mcp-admin]` | `handleResourceMetadata`, `metadataOptions` (`mcp/metadata.ts`) | `host`, `org` |
| `/api/platform/*` et `GET /f/<id>` | `handlePlateforme` (`api/handler.ts`) | jeton de la session, hôte appelé, `servedHost` (`ServedHost`), `servedOrg` (`ServedOrg`), `links` (`OrgLinks`), `defer`, `verifyToken`, `signup` |

Une application Next les monte par une route chacune (l'hôte de référence, `src/app/`, comme les hôtes Next en place) et y recopie : le 405 des méthodes que la route n'exporte pas, `after` de Next pour `defer`, l'import des fonctions métier en tête de chaque route (un état de module par bundle serverless), et la lecture du jeton de sa session. Un hôte sans Next devait recopier tout cela, plus l'aiguillage des chemins, et trouver lui-même un équivalent d'`after` : la porte du MCP confie son journal à `defer` avant que les outils aient fini d'écrire dans le flux de la réponse, et une tâche lancée aussitôt écrirait un journal incomplet.

## Objectifs et non-objectifs

- Un hôte Node monte toutes les portes du paquet derrière ses routes, en une fonction, sans dépendance de framework ajoutée au paquet ; une application Next garde ses routes, rien de ce qu'elle importe ne change.
- L'hôte branche son émetteur OIDC (adresse, audience) pour les jetons du MCP et de l'API, et la découverte OAuth l'annonce.
- La CI prouve le montage sur `node:http` sous `tsx`, depuis le paquet empaqueté, et le MCP servi avec une base.
- Hors objectif : un adaptateur Fastify, Express ou `node:http` dans le paquet ; des crochets avant ou après les portes ; servir les écrans (`ui`, `share`) hors de Next ; monter les portes sous un préfixe ; plusieurs émetteurs pour un hôte ; servir l'émetteur lui-même (autorisation, enregistrement dynamique des clients), qui reste chez l'hôte.

## Conception

### Ce que sert le gestionnaire

| Chemin | Méthodes servies | Autre méthode |
|---|---|---|
| `/api/mcp`, `/api/mcp-admin` | `POST` | 405, `Allow: POST` (`mcpMethodNotAllowed`) |
| `/.well-known/oauth-protected-resource` et ses suffixes | `GET`, `OPTIONS` (préflight CORS) | 405 ; un suffixe inconnu : 404 de la porte |
| `/api/platform/<…>` | `GET`, `POST`, `PATCH`, `DELETE` | 405 |
| `/f/<id>` (un seul segment) | `GET` | 405 |
| tout autre chemin | — | 404, `{ error: { code: "not_found" } }` |

Les chemins sont ceux du paquet, fixes : les métadonnées RFC 9728 et l'audience d'un jeton (`<origine>/api/mcp`) les supposent. Le gestionnaire ne lit que `request.url` et `request.method` pour aiguiller ; chaque porte garde sa vérification du jeton, son contrôle d'origine et ses refus.

### La configuration, une fois

`createPlatformHandler(options)` (`api/platform-handler.ts`), toutes facultatives :

- `verifyToken` : le vérificateur des trois portes à jeton ; défaut `makeVerifyToken()`, l'émetteur de la configuration (§ suivante).
- `defer` : où part le travail d'après la réponse ; défaut : à la fin du corps (§ Travail après la réponse).
- `accessToken(request)` : le jeton de la session pour l'API et les fichiers ; défaut, le `Bearer` de `Authorization`. Un hôte à cookie de session passe sa lecture, comme l'hôte de référence (`getSessionAccessToken`).
- `host` : l'adresse servie (`ServedHost`, [identité et connexion](identite-et-connexion.md)), une même fonction pour le MCP, les métadonnées, l'API et les fichiers (§ Adresse appelée et adresse servie).
- `org` et `links` : l'organisation que l'hôte désigne par son id (`ServedOrg`) et les liens qu'il donne pour elle (`OrgLinks`), à la place de toute adresse (§ Organisation désignée par l'hôte) ; `org` exige `links` et exclut `host`, sinon la création lève.
- `widgets`, `orgCreation`, `signup` : passés tels quels à `handleMcpPost`, `handleAdminMcp` et `handlePlateforme`.
- `connectors` (et `connectorOptions`), `functions` : déclarés à la création par `registerConnectors` puis `registerFunctions`, dans cet ordre, chaque liste remplaçant la précédente ; absents, rien n'est touché, et l'hôte peut les déclarer lui-même avant, comme les autres `register*` du paquet (`registerHostSurface`, `registerDataPolicy`…). Dans un processus Node, une déclaration au démarrage vaut pour toutes les routes.

### Adresse appelée et adresse servie

Sans `host`, une seule adresse : celle que le navigateur ou l'assistant a appelée (`X-Forwarded-Host`, sinon `Host`). Avec `host`, l'hôte en tire l'adresse servie, par exemple l'adresse canonique d'une organisation qui en a plusieurs (portails, domaines propres) mais n'en déclare qu'une dans `org_domains`. Les deux se séparent ainsi, sur l'API comme sur le MCP :

| Usage | Adresse |
|---|---|
| L'organisation (identité, lien public, dépôt par lien), revérifiée dans `org_domains` avec l'appartenance | servie ; `null` : le refus d'une adresse inconnue (404 `unknown_org`) |
| L'origine des liens envoyés hors de la requête (l'email d'invitation) | servie, une adresse d'`org_domains` |
| Le contrôle d'`Origin` des mutations, les retours du navigateur (consentement, dépôt) | appelée : c'est elle que le navigateur envoie |
| L'origine du 401 du MCP et `resource` des métadonnées | appelée |

La fonction reçoit l'adresse appelée, normalisée, et la requête ; sur l'API, elle n'est lue qu'après le jeton de la session, sauf pour les routes qui n'en ont pas (lien public, dépôt par lien) ou le vérifient elles-mêmes. Une exception de l'hôte est une panne (503 sur le MCP, 500 sur l'API), jamais une organisation par défaut. Un hôte Next passe la même fonction à `handlePlateforme` (`servedHost`), à côté de l'adresse appelée (`host`).

### Organisation désignée par l'hôte

Un hôte qui sert plusieurs organisations sur les mêmes adresses passe `org` : une fonction qui reçoit, comme `host`, l'adresse appelée et la requête, et rend `{ id }`, l'id de l'organisation (ou `null`) ; l'adresse n'y est plus qu'une des façons de choisir. La même fonction sert le MCP, les métadonnées, l'API et les fichiers ; l'organisation se lit par `org_by_id`, l'appartenance se revérifie (`not_member`, 403) ; un id inconnu, mal formé ou `null` répond `unknown_org` (404). `links` rend, pour une organisation, l'origine des liens envoyés hors de la requête et les paramètres que l'hôte y ajoute (`{ origin: "https://desk.example.test", params: { espace: "acme" } }`) ; elle est lue à chaque requête de l'API sous session. Le reste du tableau ci-dessus ne change pas : le contrôle d'`Origin`, l'origine du 401 et `resource` restent l'adresse appelée. Un hôte Next passe les mêmes fonctions à `handlePlateforme` (`servedOrg`, `links`), à `handleMcpPost` et `handleResourceMetadata` (`org`).

Rien d'autre n'est lu à la création : l'émetteur, sa découverte, ses clés et la base se lisent au premier appel, comme dans les routes Next.

### L'émetteur OIDC de l'hôte

Déjà en place ([identité et connexion](identite-et-connexion.md), § Émetteur) ; ce lot n'y ajoute rien. Un hôte pose `PLATFORM_OIDC_ISSUER` (l'adresse exacte de l'émetteur, `iss` de ses jetons ; `https`, ou `http` sur la machine locale) et `PLATFORM_OIDC_AUDIENCE` (l'audience de ses jetons d'API). Alors :

- `makeVerifyToken()` lit la découverte de l'émetteur (OpenID Connect, sinon RFC 8414), en tire la JWKS, et exige `iss` exact, `exp`, `sub`, et une audience égale à `PLATFORM_OIDC_AUDIENCE` ou, sur `/api/mcp` et `/api/mcp-admin`, à la ressource annoncée pour l'adresse appelée ; l'email vient du jeton s'il est vérifié, sinon de `userinfo`. C'est le vérificateur JWKS générique : n'importe quel émetteur conforme y entre, sans code.
- La découverte OAuth (`/.well-known/oauth-protected-resource…`) annonce cet émetteur dans `authorization_servers` ; un assistant y découvre où se connecter.
- La base traduit l'émetteur et le sujet en identifiant interne (`identity_for_caller()`, table `identities`) ; une personne invitée entre à son premier appel.
- Un hôte qui vérifie ses jetons autrement injecte son `verifyToken` : un `extra` qui porte `iss` et `issuer_kind: "oidc"` est traduit par la base ; sans eux, `sub` y est l'identifiant interne. La découverte annonce toujours l'émetteur des variables.

### Travail après la réponse

Sans `defer` de l'hôte, chaque requête collecte les tâches que lui confient les portes (le journal) et rend la réponse dont le corps les lance quand il est lu jusqu'au bout, en erreur, ou abandonné par le client (`afterBody`) ; sans corps, aussitôt. C'est le moment où `after` de Next les lance. La tâche du journal ne fait que tenir le processus jusqu'à la dernière ligne, déjà en cours d'écriture. Une tâche en échec part au log serveur, sans changer la réponse déjà servie. Un hébergeur qui gèle le processus après la réponse (fonctions serverless) passe son `defer` (`waitUntil`).

### Chez un hôte Fastify

L'hôte traduit sa requête en `Request` et écrit la `Response` dans la sienne ; l'exemple, et le pont `node:http` qu'il reprend, sont dans [installer un hôte](../exploitation/installer-un-hote.md) § Hôte sans Next. Ses contrôles (limite de débit, liste d'adresses, journal d'accès) se placent avant l'appel du gestionnaire, dans ses propres crochets.

### La garde

- `tests/unit/platform-handler.test.ts` : aiguillage, 404, 405, préflight, jeton `Bearer`, travail après la fin du corps ; puis, sur `node:http`, un émetteur OIDC servi lui aussi en `node:http` : la découverte qui l'annonce, le 401 sans jeton ou d'une autre clé, un jeton de sa JWKS accepté.
- `tests/integration/portes-http-hors-next.test.ts` (base des suites portables, job `bare-postgres`) : le MCP servi sur `node:http` à un jeton de l'émetteur (`initialize`, `tools/list`), le journal écrit après la fin du corps, l'API au jeton `Bearer`, à l'adresse que choisit `host`, et le 404 d'une adresse pour laquelle il n'en choisit aucune.
- `tests/unit/api-served-host.test.ts` : l'identité lue à l'adresse servie, après le jeton ; une mutation acceptée sur l'`Origin` de l'adresse appelée, refusée sur une autre, l'adresse servie comprise ; le lien d'invitation sur l'adresse servie ; sans l'option, l'adresse appelée brute partout.
- `tests/unit/api-organisation-designee.test.ts` : l'identité lue par l'id que l'hôte désigne ; le lien d'invitation et l'origine retenue d'un consentement tirés de `links`, paramètres compris ; des liens mal formés ou absents, une panne ; `org` sans `links`, ou avec `host`, refusé. `tests/integration/organisation-designee-par-l-hote.test.ts` : à une adresse commune, la bonne organisation servie par l'API et le MCP, le refus d'un non-membre, d'un id inconnu et d'un id mal formé, rien de changé sans l'option.
- Le job `engine-without-next` (`scripts/ci/moteur-hors-next-http.mjs`) : dans l'hôte nu, depuis le paquet empaqueté, sous `tsx`, le gestionnaire sur `node:http` devant un émetteur local, sans base.

## Décisions et alternatives écartées

- **Des crochets dans le paquet** (avant et après chaque porte) : écarté par Alexis le 2026-12-08 ; l'hôte place ses contrôles avant d'appeler le gestionnaire, avec les outils de son framework.
- **Un adaptateur Fastify ou `node:http` dans le paquet** : une dépendance de framework, ou une API de plus à tenir, pour une trentaine de lignes que le standard Web rend triviales ; le contrat reste `(Request) => Promise<Response>`, que servent Fastify, Hono, `node:http` et les hébergeurs serverless. Le pont vit dans la documentation et dans les tests, qui le prouvent.
- **Une nouvelle face** (`/http`) : la face `api` importe déjà `mcp` ; un chemin d'export de plus n'apporte rien.
- **Lancer le travail différé aussitôt** : le journal du MCP serait écrit avant que les outils aient fini de le remplir. Écarté au profit de la fin du corps.
- **L'émetteur passé en option du gestionnaire** plutôt que par l'environnement : la configuration de l'émetteur est lue par la vérification, la découverte OAuth, l'échange de jetons des fonctions d'un hôte et le mode des invitations ; une option devrait les atteindre tous. Gardé par variables pour ce lot (question ouverte).

## Sécurité et confidentialité

- Aucun mode anonyme : les portes à jeton répondent 401 sans jeton valide, le MCP admin 401 hors de l'équipe plateforme.
- Le jeton de l'API se lit par défaut dans `Authorization`, jamais dans un cookie : aucune requête intersite ne le porte d'office. Les mutations exigent toujours une `Origin` égale à l'adresse appelée, jamais à l'adresse servie : une page de l'adresse canonique ne mute pas au nom d'un portail, ni l'inverse.
- **En-têtes de proxy** : l'organisation se lit dans `X-Forwarded-Host` (sinon `Host`), l'origine du 401 et des métadonnées dans `X-Forwarded-*`. Un hôte exposé sans proxy de confiance les retire ou les réécrit avant le gestionnaire ; l'appartenance, revérifiée à chaque appel, et l'audience du jeton bornent ce qu'un en-tête forgé ouvre.
- Une tâche différée en échec part au log serveur, sans le contenu de la requête.

## Écart avec le code

- L'exemple Fastify n'est pas exécuté par la CI ; le pont `node:http` qu'il reprend l'est (`tests/helpers/pont-node.ts`, copié dans l'hôte nu par `engine-without-next`).
- La sonde de `engine-without-next` n'a pas de base : un jeton accepté s'y arrête à 503 ; le MCP servi est prouvé par la suite d'intégration, sur le workspace et non sur le paquet empaqueté.
- L'image de partage (`/p/<jeton>/share-image`) et les écrans restent propres à un hôte Next.

## Questions ouvertes

- **L'émetteur en option** de `createPlatformHandler` plutôt qu'en variables d'environnement : utile à un hôte qui tient sa configuration ailleurs que dans `process.env` ; à faire porter par `issuerConfig` à tous ses lecteurs.
- **Le jeton de l'API par défaut** : le `Bearer` convient à un front qui tient son jeton ; un hôte à cookie de session passe `accessToken`. Le paquet doit-il proposer la lecture d'un cookie, avec le contrôle d'origine que cela exige ?
- **La déclaration des fonctions dans les options** : garder `connectors` et `functions` ici, ou n'avoir qu'une manière, les `register*` appelés par l'hôte au démarrage ?
- **Un préfixe de montage** (servir les portes sous `/oto/…`) : les métadonnées et l'audience supposent les chemins du paquet ; à décider avec un hôte qui en a besoin.
- **La confiance dans les en-têtes de proxy** : une option `trustProxy`, comme celle de Fastify, plutôt qu'une consigne à l'hôte ?

## Historique

- 2026-12-08 : document ouvert ; `createPlatformHandler`, travail différé à la fin du corps, garde sur `node:http` — plan décidé par Alexis (montage des portes par un hôte Node sans Next, sans crochets dans le paquet), relu par JB.
- 2026-12-08 : l'option `host` vaut aussi pour `/api/platform/*` et `/f/<id>` (`servedHost` de `handlePlateforme`), le contrôle d'`Origin` restant sur l'adresse appelée — correctif, relu par JB.
- 2026-12-17 : options `org` et `links`, l'organisation désignée par l'hôte et l'origine de ses liens, sans adresse — décidé par Alexis (le paquet ne dépend d'aucune adresse), à relire par JB.
- 2026-12-17 : document validé — décidé par JB (source : relecture du 2026-12-17).
