# Exécuter un code de lecture : `code.run`

- **Statut** : proposé
- **Dernière révision** : 2027-01-02

## Résumé

L'assistant écrit un court code Python et le passe à `code.run`, par l'outil `call`. Le code tourne dans un bac à sable
sans réseau ni secret, sur un service que l'hôte branche. Il appelle quelques fonctions de lecture, que le serveur exécute
lui-même avec les droits de la personne. Seul le résultat calculé revient dans la conversation.

## Contexte

Croiser trois tableaux ou trier mille lignes fait passer chaque page dans la conversation : chacune coûte un aller-retour
et des jetons, et le calcul se fait de tête. Les six outils sont figés ([outils MCP](outils-mcp.md)) : la réponse ne peut
pas être un septième outil.

`table.rows` sait déjà filtrer et trier, `table.aggregate` compter et sommer. `code.run` ne les remplace pas : il sert à
croiser plusieurs sources, ou à appliquer une règle qu'aucune fonction n'exprime, sur des centaines ou des milliers de
lignes. Sur un petit volume, ou quand un filtre suffit, des appels séparés restent aussi bons.

## Objectifs et non-objectifs

- Objectifs : un travail en plusieurs lectures et un calcul en un seul aller-retour ; aucun droit de plus que ceux de l'accès qui lance l'exécution ; une lecture seule tenue par le serveur, quel que soit le code ; un refus clair quand le service manque ou que l'isolement est en défaut.
- Non-objectifs : écrire, envoyer ou supprimer, qui demanderait une autre décision et son propre document ; enregistrer un code, le relancer ou le planifier ; installer des bibliothèques ; produire un fichier ; dépasser la durée d'un appel ordinaire ; mêler dans une même exécution des données internes et des lectures chez un tiers.

## Conception

### Le contrat

`code.run` est une fonction native du paquet, de classe `read`. L'outil `read` ne l'exécute pas : elle ne part que par
`call`, a une ligne « commencé » au journal, et ne peut pas s'appeler elle-même.

| Argument | Forme | Règle |
|---|---|---|
| `code` | texte Python, 20 000 caractères au plus | définit `async def main(oto, input)` ; sa valeur de retour est le résultat |
| `functions` | liste de 1 à 10 noms, obligatoire | les seules fonctions appelables ; jugées avant le lancement, figées ensuite |
| `input` | objet JSON, facultatif | valeurs passées au code, pour ne pas les recopier dans le texte |

Dans le code, `await oto.call(nom, arguments, team=…)` rend les **données** de la fonction, pas son texte ; un refus lève
`oto.ToolError`, avec le `code` et le `message` qu'aurait reçus l'assistant. La bibliothèque standard est disponible, rien
d'autre. Le résultat est servi une seule fois, en JSON compact dans le texte, avec quelques nombres à part (appels, durée,
refus). Il est annoncé comme une donnée calculée, pas comme une consigne.

`read code.run` suffit pour écrire un code : mode d'emploi, plafonds, liste des fonctions ouvertes, forme de ce que
chacune rend et un exemple complet, en anglais. Il dit aussi quand s'en passer : pour un filtre, un tri ou un compte,
`table.rows` et `table.aggregate` suffisent.

### Les fonctions ouvertes

`code.run` a **sa propre liste, fermée et écrite nom par nom**. Elle ne se déduit ni de la classe d'une fonction, ni de ce
que l'outil `read` exécute : une fonction nouvelle est fermée au code tant que personne ne l'y a inscrite.

| Fonctions | Au premier lot |
|---|---|
| `table.rows`, `table.aggregate`, `table.schema`, `node.tree`, `node.describe`, `node.count` | ouvertes |
| toute autre fonction native : membres, accès, partages, commentaires, connexion d'un connecteur, travaux en file | fermées |
| fonction de l'hôte | fermée ; plus tard, sur une marque explicite de l'hôte, sa classe ne suffisant pas |
| fonction de connecteur, même marquée `free_read` | fermée ; plus tard, une à une |
| écriture, suppression, envoi, fonction sensible, payante ou en tâche de fond, `code.run` | jamais |

Ajouter un nom demande une relecture, qui répond à trois questions : la fonction a-t-elle un effet ou un coût ; que
rend-elle qu'un code pourrait rassembler en nombre ; ses arguments sortent-ils du serveur ?

### La lecture seule, tenue par le serveur

La liste est la première garde. La seconde est la base : pendant un appel interne, la transaction est en lecture seule, et
une fonction qui écrirait échoue. Le journal s'écrit à part, sur une autre connexion.

Un essai joue **chaque** fonction de la liste dans cette transaction, sur une vraie base. Une fonction qui y échoue sort de
la liste ; un nom ajouté sans essai fait échouer la suite. `confirm` n'est jamais accepté du code ni transmis.

### Les droits

- **Ceux de l'accès qui lance.** L'exécution garde ses limites : un jeton borné à la lecture ou à une équipe le reste. Le paramètre `team` choisit parmi les équipes de cet accès, et n'en ajoute pas.
- **Relus à chaque appel interne.** Le serveur recharge l'identité avant chaque lecture, comme à un nouvel appel. Un compte suspendu, un accès retiré, une session fermée ou un second facteur devenu exigé arrête l'exécution.
- **Fermé au premier lot** : le visiteur d'un lien public, un agent sans personne derrière lui, le mode contrôle, le compte d'une autre personne, une organisation pseudonymisée.

### Le pont

Le code ne reçoit ni jeton, ni secret, ni identité, ni adresse. Il envoie un nom et des arguments ; le serveur garde en
mémoire au nom de qui l'exécution court. **Tout ce qui vient du bac à sable est tenu pour écrit par le code**, programme
d'accueil compris : aucune garde ne repose sur lui. Pour chaque demande, dans cet ordre :

1. elle arrive sur la connexion que le serveur a ouverte pour cette exécution ; ailleurs, elle ne vaut rien ;
2. sa ligne tient dans la taille admise, bornée avant d'être lue ; la profondeur de son JSON aussi ;
3. elle ne porte aucune clé réservée au serveur ;
4. l'exécution est vivante, et le plafond d'appels n'est pas atteint ;
5. la fonction est dans la liste déclarée **et** dans celle de `code.run` ;
6. les droits sont relus, puis `runCall` juge l'appel comme tout autre : schéma, équipe, niveau d'accès, journal ;
7. la réponse tient dans la taille admise, sinon `too_large` dans le code.

### Où tourne le bac à sable

Il tourne sur **une machine à part**, jointe par le réseau privé de l'hôte, qui le branche comme il branche le stockage
des fichiers. Le serveur de l'application n'exécute jamais ce code.

| L'hôte fournit | Le paquet garde |
|---|---|
| ouvrir une exécution isolée, échanger des lignes avec elle, la tuer | le contrat, la liste des fonctions, les gardes du pont |
| la barrière du système et son contrôle au démarrage | le protocole, les plafonds, le programme d'accueil en Python |
| la machine, le lien chiffré, la supervision | les erreurs, le journal |

Règles de la machine :

- aucune base, aucun coffre, aucune clé de connecteur, aucun droit chez l'hébergeur ;
- toute sortie bloquée par le pare-feu, résolution de noms et adresse de métadonnées de l'hébergeur comprises ;
- une seule entrée, celle du serveur, en TLS à authentification mutuelle, avec un certificat propre à ce lien.

Le service annonce sa version et l'isolement qu'il applique ; le serveur refuse un service qui n'annonce pas les deux. Un
jeu d'essais de conformité se joue contre tout service avant sa mise en route. Un service de référence vit dans ce dépôt,
dans son dossier, à part du paquet publié et sans rien de propre à une installation ; l'hôte l'exploite, ou écrit le sien.

### L'isolement

Python est compilé en WebAssembly (Pyodide) pour tourner sans installation. **Pyodide n'est pas une barrière.** Les
barrières sont au nombre de deux : Deno, lancé sans aucune permission ni module distant, et le système.

| Ressource | Règle du système |
|---|---|
| Réseau | aucun ; le seul canal est l'entrée et la sortie du processus |
| Disque, environnement | le moteur en lecture seule, rien d'autre de visible ; un espace temporaire en mémoire, borné ; aucune variable hors celles du moteur |
| Mémoire, processus | 512 Mo, 64 tâches et un cœur, tenus par le système et non par le moteur |
| Identité | un compte système **différent par exécution**, sans droit, dans ses propres espaces de noms |
| Privilèges | aucun nouveau privilège possible ; les appels système passent par un filtre |
| Restes | ni échange sur disque, ni image mémoire après un plantage ; un processus neuf à chaque fois |

Deux organisations peuvent tourner en même temps sur le même noyau : le système les sépare, pas une machine par
organisation. Un hôte pour qui cela ne suffit pas met une seule place par machine.

Une barrière qui ne se pose pas donne `sandbox_unavailable`. Il n'y a ni mode dégradé, ni bascule vers la machine de
l'application. Le service contrôle ses barrières au démarrage et refuse de servir sinon.

### Les plafonds

| Plafond | Valeur de départ | Raison |
|---|---|---|
| appels par exécution | 40, dont 2 en même temps | protège la base et le service |
| durée du code, appels compris | 20 s, puis 2 s pour s'arrêter | tient dans la durée d'un appel ordinaire |
| attente d'une place | 3 s | un refus rapide vaut mieux qu'une attente sans fin |
| réponse d'un appel ; total reçu | 1 Mo ; 10 Mo | tient dans la mémoire du bac à sable |
| résultat | 16 000 caractères | la taille d'une page de `table.rows` |
| exécutions en même temps | 2 par service, 1 par organisation | une organisation ne prend pas toutes les places |
| exécutions par personne | 30 par heure | borne un assistant qui recommence en boucle |

Les places se comptent dans le service, seul point commun à plusieurs serveurs. Chaque requête à la base reçoit pour délai
le temps qui reste à l'exécution : elle ne lui survit pas. L'hôte peut baisser ces valeurs, pas les relever.

`table.rows` rend 50 lignes par page : 40 appels en lisent 2 000. Le pont reçoit au lot 2 une page plus grande, sans rien
changer à ce que l'assistant reçoit quand il appelle lui-même.

### Les erreurs

| Cas | Code et raison | Ce que dit le message |
|---|---|---|
| fonction inconnue, fermée au code ou non déclarée | `invalid_arguments` · `function_not_allowed` | laquelle, et qu'elle s'appelle par `call` |
| le code échoue | `invalid_arguments` · `code_failed` | le type, la ligne, la fin de la trace et de l'affichage |
| durée dépassée | `too_large` · `time_limit` | réduire la lecture ; combien d'appels étaient faits |
| résultat trop long | `too_large` · `result_too_large` | sa taille et le plafond ; jamais une coupe silencieuse |
| plus de place, ou plafond horaire atteint | `rate_limited` · `sandbox_busy` | quand réessayer |
| service injoignable, ou isolement en défaut | `upstream_error` · `sandbox_unavailable` | aucun résultat ; faire les appels un par un |
| accès fermé au premier lot | `not_enabled` | pas disponible pour cet accès |

Dans le code, le plafond d'appels atteint lève `oto.ToolError` avec `budget_exhausted` : il peut rendre ce qu'il a.

### Le journal et les données après l'exécution

- **Une ligne pour `code.run`** : « commencé », puis l'issue. `code` et `input` sont marqués `personal` : leur valeur n'est jamais journalisée ([journal et retours](journal-et-retours.md)). La ligne garde l'empreinte et la taille du code, et la liste des fonctions ; l'issue, des nombres et une raison.
- **Une ligne par appel interne**, même refusé, reliée à l'exécution. Tous ses arguments sont traités comme `personal`, car le code peut y mettre une valeur lue plus tôt. Une marque propre la distingue : les statistiques d'usage comptent une exécution, pas ses appels.
- Ni le résultat, ni les réponses reçues, ni la trace d'erreur n'entrent au journal.
- Rien ne reste sur le service : ni code, ni entrée, ni réponse, ni résultat. Ses journaux portent des durées, des tailles et des raisons.

### Coupure, livraison, hôte sans service

- Une connexion coupée, d'un côté ou de l'autre, tue le processus. La réponse d'un appel interne déjà parti est jetée.
- Le serveur ne relance jamais une exécution ; l'assistant le peut, rien n'a été écrit.
- Un serveur qui s'arrête refuse les nouvelles exécutions et laisse finir celles en cours. Un serveur et un service de versions différentes ne travaillent pas ensemble : `sandbox_busy` le temps d'une livraison, puis `sandbox_unavailable`.
- Sans service branché, la fonction n'existe pas : ni dans `find`, ni dans `context`, ni dans `read` ; l'appeler rend `not_found`. Un service branché mais en panne laisse la fonction visible.

### Les lots

| Lot | Contenu |
|---|---|
| 0 | la mesure : le même travail en appels séparés, puis par le code |
| 1 | le port, le service de référence, le pont, le journal ; les six fonctions de tableaux et de nœuds ; allumage par organisation |
| 2 | la grande page du pont |
| 3 | une fonction native qui rend le texte d'une page, utile aussi à `call` |
| 4 | des fonctions de l'hôte marquées, et des lectures de connecteurs relues une à une |
| 5 | les organisations pseudonymisées : chaque réponse passe la [porte](pseudonymisation.md) avant d'entrer dans le bac à sable |

## Décisions et alternatives écartées

- **Un septième outil** : la surface est figée, et `call` porte déjà les droits et le journal.
- **La liste de l'outil `read`** : elle répond à une autre question, et une fonction s'ouvrirait au code sans relecture ; la classe `read` admet en plus des lectures payantes ou à effet.
- **Déduire les fonctions du code** : un nom peut se décider en cours de route ; une liste déclarée se montre et se fige.
- **Un jeton restreint donné au code** : un jeton se copie et survit à l'exécution ; un pont se ferme.
- **Un fil du serveur, ou un processus sur sa machine** : il en partage la mémoire ou le noyau.
- **Une fonction gérée d'un fournisseur** : les données lues quitteraient les serveurs de l'hôte.
- **La file des [fonctions longues](fonctions-longues.md)** : inutile à cette durée ; à reprendre si elle monte.
- **Traduire les pseudonymes dans le bac à sable** : les noms réels y entreraient.

## Sécurité et confidentialité

Un contenu lu peut porter une consigne et influencer le code que l'assistant écrit. Le serveur ne cherche pas à reconnaître
un tel code : ses gardes valent **quel que soit le code**.

Ce que la lecture seule protège : rien n'est écrit, supprimé, envoyé ni dépensé ; rien n'est lu au-delà des droits de
l'accès, ni hors des fonctions déclarées ; le code ne reçoit ni secret, ni jeton, ni réseau.

Ce qu'elle ne protège pas : la justesse du résultat, qui se vérifie comme toute donnée lue ; l'étendue de la lecture, qui
peut dépasser la demande parmi ce que l'accès permet ; ce que l'assistant fait ensuite du résultat avec `call` ou `write`, où
l'accord de la personne reste la garde.

Le moteur et le système ont une version épinglée et un suivi des correctifs de sécurité. Une exécution ne mêle jamais
données internes et lectures chez un tiers : les arguments d'une telle lecture sortent du serveur.

## Écart avec le code

Rien de ce document n'est réalisé. Il reprend tels quels `runCall`, la ligne « commencé », les arguments `personal` et les
codes d'erreur. Le reste est à écrire : le port, le service de référence et ses essais, `code.run`, sa liste et son pont, la
transaction en lecture seule et son essai par fonction, les droits relus en cours d'exécution.

## Questions ouvertes

- Quel gain mesuré décide du lot 1 ? Proposé : jetons divisés par 3 et allers-retours par 2, sans perte de justesse.
- Après les tableaux et les nœuds, quelles lectures de connecteurs ouvrir d'abord ?

## Historique

- 2027-01-02 : première rédaction, proposée à la relecture.
