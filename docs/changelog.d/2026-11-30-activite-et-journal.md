## [2026-11-30] — Activité : la demande d'une personne jamais journalisée, des statistiques justes
**Quoi :**
- La phrase de `context` et les mots de `find` deviennent `[masked]` dans les arguments du journal, avant la coupe (`withoutRequest`). La cible d'un `context` est la procédure servie, sinon vide ; celle d'un `find` est vide.
- Une ligne ancienne ne montre plus sa demande : ni dans la liste des conversations (`request` toujours nul, gardé pour la compatibilité ; « Aucune », ou `no procedure` pour le modèle), ni dans le détail d'un appel, ni dans « Conversations sans procédure » (`phrase` toujours vide, gardé de même ; la date ouvre la conversation).
- Statistiques :
  - « Jamais connecté » et « Dernière connexion » comptent un appel d'assistant comme une connexion.
  - Une procédure compte servie par `context` ou lue par `read`, une fois par conversation.
  - Une conversation se compte par le code qui l'a ouverte (`ctx.root`, nouvelle colonne, posée quand un code en remplace un autre).
  - Une invitation sans échéance compte comme en attente. Les invitations et les liens publics suivent le filtre d'équipe.
  - Seules les lectures réussies comptent dans « Contenus les plus lus ».

**Pourquoi :**
- Le journal se lit par l'administrateur, le responsable d'équipe et l'équipe plateforme, et la phrase est souvent le premier message de la personne.
- Chez un client, des personnes actives par le MCP étaient dites « Jamais connecté ».
- Les procédures lues en cours de conversation ne comptaient pas.
- Un code renouvelé comptait une conversation de plus.

**Problèmes :**
- Un `context` complet rappelé sans `since_ctx` reste une nouvelle conversation, indiscernable d'une nouvelle demande.
- L'écart réel du comptage des conversations n'est pas mesuré sur la production.
- L'onglet Journal regroupe toujours par code, pas par conversation d'origine.
- Personne ne relit plus une demande, pas même son autrice.
- Migration additive `20261130150000_platform_conversation_d_un_ctx.sql`, à réunir avant le prochain tag.

**Fichiers :**
- Paquet, `packages/plateforme/` :
  - `server/{journal,journal-read,journal-model,usage,usage-statistics,usage-people,ctx,find,database}.ts` ;
  - `server/context/index.ts` ;
  - `mcp/server.ts` ;
  - `schemas/{journal,usage}.ts` ;
  - `ui/journal/conversations.tsx`, `ui/admin/usage/ecran-usage.tsx` ;
  - `migrations/`.
- Hors du paquet :
  - `scripts/lib/org-transfer.mjs` ;
  - `docs/conception/{journal-et-retours,contexte-servi}.md`, `docs/reference/{schema-platform,mcp-golden-queries}.md` ;
  - les tests.
