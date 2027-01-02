import { ERASURES_USAGE } from './erasures-command.mjs'

/**
 * L'aide de `oto-platform` (`-h`, et après un usage incorrect) : chaque commande, ses options et ses codes de sortie.
 * Sortie de `index.mjs`, qui la lit, pour qu'une commande de plus n'y pousse pas l'analyse des arguments au-delà de
 * sa borne.
 */
export const USAGE = `Usage : oto-platform migrations <sync|check> [options]
        oto-platform migrations apply [--db-url <url>]
        oto-platform db prepare [--db-url <url>]
        oto-platform widgets build --views <dossier> --out <fichier>
        oto-platform accounts secret [--db-url <url>] --account <id> [--setting nom=valeur …] < champs.json
        oto-platform accounts reseal [--db-url <url>] [--yes]
        oto-platform journal purge [--db-url <url>] [--journal-days <jours>] [--feedback-days <jours>] [--usage-months <mois>]
        oto-platform transit purge [--db-url <url>]
        oto-platform storage check --origin <url> [--origin <url> …]
        oto-platform comments notify [--db-url <url>]
        oto-platform origins forget [--db-url <url>] --org <slug> [--yes] < nom.txt
        oto-platform agreements read [--db-url <url>] --by <email> [--person <email ou id>] [--org <slug ou id>] [--connector <nom>]
        oto-platform agreements count [--db-url <url>] --by <email> --connector <nom> --version <version>
        oto-platform org delete [--db-url <url>] --org <slug> [--yes --by <email>] [--without-storage] [--accept-unrevoked]
        oto-platform org export [--db-url <url>] --org <slug> --out <dossier> --by <email> --public-key <fichier> --contact <adresse> [--reason <motif>] [--request <référence>] [--private-space <email>] [--dry-run] [--without-storage]
        oto-platform org import [--db-url <url>] --in <dossier> --org <slug> --prefix <préfixe> [--name <nom>] [--admin <email> …] [--yes --by <email>] [--without-storage]
        oto-platform access open [--db-url <url>] --org <slug> --email <collègue> --reason <motif> [--yes --by <email>]
        oto-platform access allow [--db-url <url>] --org <slug> --request <référence> [--yes --by <email>]
        oto-platform access date [--db-url <url>] [--yes --by <email>]
        oto-platform access leave [--db-url <url>] --email <collègue> [--yes --by <email>]
        oto-platform access own-org [--db-url <url>] --org <slug> [--lift-block] [--yes --by <email>]
        oto-platform access count [--db-url <url>]
        oto-platform private-connector purge-version [--db-url <url>] --org <slug> --namespace <custom_…> --version <n> [--version <n> …] [--place <place>] [--yes --by <email>]
        oto-platform connectors activate <nom> [--db-url <url>] --org <slug> --by <email> --declaration <module> [--apply]
        oto-platform grants check [--strict]
        oto-platform erasures send [--db-url <url>]
        oto-platform erasures replay [--db-url <url>] --since <AAAA-MM-JJ> --until <instant> [--list <id>] [--skip <clé ou motif> …] [--reviewed <n°> …] [--without-storage] [--accept-unrevoked] [--yes --by <email> --expect <empreinte> [--confirm <nom> …]]

  Adresse de la base (migrations apply, db prepare, accounts secret, accounts reseal, origins forget,
  agreements read, agreements count, org, access, private-connector purge-version,
  connectors activate, erasures send, erasures replay)
    Celle d'un rôle d'administration, lue dans PLATFORM_ADMIN_DATABASE_URL, mot de passe compris ; ou
    --db-url <url> SANS mot de passe, celui-ci dans PGPASSWORD (un argument se lit dans ps et l'historique
    du shell). --db-url à mot de passe (admin:…@, vide compris, ou ?password=) : refusé. Les deux, ou
    aucune : refusé. TLS exigé, sauf sslmode écrit dans l'URL (?sslmode=disable pour un Postgres local
    sans TLS).

  Adresse de la base des tâches du serveur (journal purge, transit purge, comments notify)
    Celle du serveur de l'hôte, lue dans PLATFORM_DATABASE_URL (rôle platform_app, qui devient
    platform_server sans personne) : l'adresse du propriétaire des tables ne leur sert plus. Sans elle,
    l'adresse d'administration ci-dessus reste admise, dépréciée, avec un avertissement ; avec elle,
    PLATFORM_ADMIN_DATABASE_URL est ignorée (dit) et --db-url refusé. TLS exigé hors de la machine
    locale, comme pour le serveur.

  migrations sync [--from <dossier>] [--to <dossier>]
    Copie les migrations du paquet dans celles de l'application hôte. Une copie qui diffère
    n'est jamais écrasée : rien n'est écrit et le code de sortie vaut 1.
    --from  migrations à copier (défaut : celles du paquet)
    --to    migrations de l'hôte (défaut : supabase/migrations du répertoire courant)

  migrations check [--file <fichier.sql> …] [--tags <v1.6.0,v1.6.1,…>] [--json]
    Contrôle que le SQL ne touche que le schéma platform et ne fait qu'ajouter, que toute
    fonction créée dans platform retire l'exécution à public dans le même fichier
    (revoke execute … from public ; fonctions de déclencheur exceptées), et qu'il reste portable :
    aucune clé vers auth.users, aucune lecture de auth.users (fonction, vue, requête, bloc) hors
    des trois fonctions propres à Supabase, aucune extension hors de pg_trgm, unaccent et ltree ;
    et qu'une fonction redéfinie ne donne l'exécution à aucun rôle de plus qu'avant le fichier.
    Sans --file, contrôle aussi que chaque migration du paquet a sa note (notes/), et l'inverse.
    Un retrait (drop, rename, set not null, changement de type) n'est admis que déclaré dans
    l'en-tête du fichier, une ligne par groupe :
      -- retrait: platform.<table>.<colonne>, platform.<nom> ; plus lu depuis vX.Y.Z
    où vX.Y.Z est une étiquette d'oto-core (refus retrait-malformed, retrait-untagged,
    retrait-untagged-unverifiable, retrait-uncovered, retrait-unused).
    --file  un fichier à contrôler ; répétable (défaut : les migrations du paquet)
    --tags  les étiquettes d'oto-core, séparées par des virgules (défaut : git tag --list 'v*'
            du dépôt qui contient chaque fichier ; lues seulement pour un fichier qui déclare
            un retrait)
    --json  un seul objet JSON sur la sortie standard : { ok, files: [{ file, retraits,
            errors }], requires }, requires étant la plus haute version déclarée (ou null)

  migrations apply [--db-url <url>]
    Applique à la base les migrations du paquet qui lui manquent, sans la CLI Supabase, après db prepare.
    Chaque fichier, dans l'ordre de son nom, part dans sa transaction avec sa ligne d'historique, dans
    supabase_migrations.schema_migrations (celui de supabase db push, créé s'il manque) : un échec
    l'annule et arrête la commande, ceux d'avant restent appliqués ; un second passage n'applique rien.
    Refusé si une autre application tient la base, ou si le schéma platform existe sans aucune version
    du paquet dans l'historique (migrations appliquées sous d'autres noms) : rien n'est appliqué.
    --db-url  adresse de la base sans mot de passe (Adresse de la base, ci-dessus)

  db prepare [--db-url <url>]
    Prépare une base avant les migrations, une fois ; un second passage ne change rien. Sur un
    Postgres sans Supabase : rôles anon et authenticated, schéma auth (uid, jwt, role), schéma
    extensions avec pg_trgm, unaccent et ltree. Partout : le rôle platform_app (connexion du
    serveur, membre d'anon et d'authenticated), son mot de passe lu dans PLATFORM_APP_PASSWORD.
    --db-url  adresse de la base sans mot de passe (Adresse de la base, ci-dessus)

  widgets build --views <dossier> --out <fichier>
    Construit le bundle du widget de la conversation : les vues du paquet et les vues de l'ERP,
    un fichier .tsx par vue (devis.tsx : la vue devis de defineErpFunction). Écrit un module qui
    exporte WIDGET_BUNDLE, à passer à registerWidgetViews avant registerFunctions. Demande, en
    devDependencies de l'hôte : vite, @vitejs/plugin-react, vite-plugin-singlefile,
    @tailwindcss/postcss, tailwindcss et @modelcontextprotocol/ext-apps.
    --views  dossier des vues de l'ERP
    --out    module TypeScript à écrire (ex. src/lib/widgets.generated.ts)

  accounts secret [--db-url <url>] --account <id> [--setting nom=valeur …]
    Pose le secret et les réglages d'un compte réel de connecteur. Les champs du secret se lisent
    sur l'entrée standard, en objet JSON ({"api_key": "…"}), jamais en argument ; une saisie
    fusionne avec ce qui est posé (champ absent gardé, null ou vide effacé). Chiffré par la clé
    PLATFORM_VAULT_KEY de l'environnement (32 octets en base64, la même que celle du serveur de
    l'application), puis écrit dans la base ; rien du secret ni de la clé n'est affiché. Refusé
    pour un compte inconnu ou simulé. Noms et valeurs contrôlés contre la déclaration à l'appel.
    --db-url   adresse de la base sans mot de passe (Adresse de la base, ci-dessus)
    --account  identifiant (uuid) du compte
    --setting  un réglage non secret, nom=valeur (nom= l'efface) ; répétable

  accounts reseal [--db-url <url>] [--yes]
    Après une rotation, rechiffre sous PLATFORM_VAULT_KEY ce qui l'est encore sous PLATFORM_VAULT_KEY_PREVIOUS
    (comptes, travaux) ; sans --yes, compte et n'écrit rien. Code 0 seulement quand tout est sous la clé courante ; un
    chiffré laissé (aucune clé ne l'ouvre, secret v1 à reposer) est nommé. Rien d'un secret n'est affiché.

  journal purge [--db-url <url>] [--journal-days <jours>] [--feedback-days <jours>] [--usage-months <mois>]
    Retire, pour toutes les organisations, les lignes du journal des appels et du journal de l'équipe
    plateforme plus anciennes que --journal-days, les retours (feedback) plus anciens que
    --feedback-days, et le détail réglé du grand livre de la clé de l'hôte au-delà de --usage-months
    mois après le mois facturé (une réservation en cours reste) ; une table sans durée reste telle
    quelle. Efface aussi, à chaque passage, les accords donnés avant un branchement : cinq ans après le
    débranchement, 30 jours pour un accord qui n'a rien branché. À lancer par la tâche planifiée de l'hôte.
    Rend le nombre de lignes retirées. Sur la connexion du serveur, 12 mois au moins (365 jours, 12 mois ;
    refus sinon) ; plus court : la connexion du propriétaire, sans PLATFORM_DATABASE_URL.
    --db-url         adresse d'administration sans mot de passe, dépréciée (Adresse de la base des tâches
                     du serveur, ci-dessus)
    --journal-days   rétention du journal, en jours (1 à 36 500)
    --feedback-days  rétention des retours, en jours (1 à 36 500)
    --usage-months   conservation du détail du grand livre, en mois après le mois facturé (1 à 1 200 ;
                     12 : une ligne réglée en janvier part le 1er février de l'année suivante)

  transit purge [--db-url <url>]
    Retire, pour toutes les organisations, les fichiers en transit échus, les envois de fichier vers une page
    jamais confirmés au bout de 24 heures et les traces d'effacement de plus de 30 jours, puis les objets du stockage de tout fichier supprimé, joint ou en transit, qui y sont encore,
    et les exports d'arborescence échus ;
    sans elle, un fichier échu ne part qu'à l'entrée en transit suivante de son organisation, et un objet que
    le stockage a refusé de supprimer y reste. À lancer par la tâche planifiée de l'hôte : un fichier échu
    reste dans le stockage au plus la période de la tâche. Le stockage se lit dans
    PLATFORM_STORAGE_ENDPOINT, _BUCKET, _REGION, _ACCESS_KEY_ID et _SECRET_ACCESS_KEY, exigées. Rend le
    nombre de fichiers, d'envois et de traces retirés, d'objets partis du stockage et d'exports retirés ; un objet que le stockage
    refuse de supprimer est nommé (code 1) et repris à la passe suivante ; trois lots de suite entièrement
    refusés arrêtent la passe, le reste attend la suivante.
    --db-url  adresse d'administration sans mot de passe, dépréciée (Adresse de la base des tâches du
              serveur, ci-dessus)

  storage check --origin <url> [--origin <url> …]
    Dit si le stockage de l'hôte accepte les envois du navigateur : la règle CORS, pour chaque adresse de
    l'application, puis l'usage unique d'une adresse d'envoi, par un fichier de quelques octets envoyé deux
    fois sous controle/ et supprimé. À lancer à l'installation et avant une mise à jour qui le demande. Le
    stockage se lit dans les cinq variables PLATFORM_STORAGE_*. Un contrôle en échec est nommé (code 1),
    avec la règle CORS à poser.
    --origin  une adresse de l'application, https://… sans chemin

  comments notify [--db-url <url>]
    Envoie l'email groupé des commentaires, pour toutes les organisations : à chaque personne qu'un
    commentaire concerne et qui lit encore la page, un seul email par heure au plus, qui réunit ce qui est
    arrivé depuis son précédent email. À lancer chaque heure par la tâche planifiée de l'hôte ; relancée,
    elle n'envoie rien en double. Le relais se lit dans PLATFORM_SMTP_URL et PLATFORM_MAIL_FROM : sans
    eux, elle le dit, n'envoie rien et sort à 0. Rend le nombre d'emails, de commentaires et d'échecs ; un
    envoi en échec (code 1) laisse ses commentaires au passage suivant.
    --db-url  adresse d'administration sans mot de passe, dépréciée (Adresse de la base des tâches du
              serveur, ci-dessus)

  origins forget [--db-url <url>] --org <slug> [--yes]
    Retire un nom des dates et noms d'origine des contenus repris d'une autre plateforme, dans une
    organisation : un nom d'origine est un texte, relié à aucun compte, que l'oubli d'un compte ne trouve
    pas. Le nom se lit sur l'entrée standard, jamais en argument ; nom entier, casse, espaces et écriture
    des accents ignorées. Sans --yes, compte et nomme les contenus, et n'écrit rien. Les dates restent. Un
    nouvel import de la même source remettrait le nom : le retirer aussi à la source.

  agreements read [--db-url <url>] --by <email> [--person <email ou id>] [--org <slug ou id>] [--connector <nom>]
    Lit le journal des accords donnés avant de brancher un compte, pour l'équipe plateforme seule : un objet
    JSON, { agreements, texts, shares }, les accords (personne, organisation, connecteur, version, cases, langue, dates),
    le texte exact de chacune de leurs versions, et les partages des comptes de ces personnes depuis le premier : la
    dernière ligne de chaque bénéficiaire à la date d'un accord dit ceux qui étaient en place. La lecture s'écrit au journal de l'équipe plateforme au nom de
    --by, avant toute sortie, sans adresse de la personne cherchée.
    --by         email d'un membre de l'équipe plateforme (platform_staff)
    --person     la personne, par son adresse au moment de l'accord ou son identifiant
    --org        l'organisation, supprimée comprise, par son slug ou son identifiant ; --person ou --org, une au moins
    --connector  un seul connecteur

  agreements count [--db-url <url>] --by <email> --connector <nom> --version <version>
    Compte, pour l'équipe plateforme seule, les comptes branchés d'un connecteur, toutes organisations réunies, et
    ceux qui servent sans accord à cette version du texte : { connector, version, connected, without_agreement,
    version_known }, sans nom ni identifiant. Tracé au journal de l'équipe plateforme au nom de --by.
    --version  la version courante, celle que l'application déclare (agreement.version) ; version_known à false : personne
               ne l'a encore acceptée, vérifiez la saisie

  org delete [--db-url <url>] --org <slug> [--yes --by <email>] [--without-storage] [--accept-unrevoked]
    Supprime une organisation : toutes ses lignes de platform, et ses objets du stockage (sous <org_id>/).
    Affiche d'abord le relevé du mois en cours du grand livre de la clé de l'hôte (réglé et réservations
    en cours, par connecteur, fonction et unité, sans personne), que l'hôte facture avant de supprimer :
    le grand livre part avec l'organisation ; la commande ne l'attend pas et ne refuse rien pour lui.
    Sans --yes, compte ce qui serait supprimé, table par table, et n'écrit rien. Avec --yes : le stockage
    d'abord, puis la base en une transaction ; les lignes de l'organisation dans le journal de l'équipe
    plateforme restent, arguments, cible, erreur et code de session vidés, et une ligne « organisation
    supprimée » s'y ajoute au nom de --by ; les accords donnés avant un branchement restent (agreements read)
    jusqu'à cinq ans après le débranchement, et sont comptés. Relancée après un échec, elle reprend ; après une suppression
    complète, elle dit « déjà supprimée » et repasse sur le stockage. Le stockage se lit dans
    PLATFORM_STORAGE_ENDPOINT, _BUCKET, _REGION, _ACCESS_KEY_ID et _SECRET_ACCESS_KEY.
    --db-url           adresse de la base sans mot de passe (Adresse de la base, ci-dessus)
    --org              slug de l'organisation
    --yes              supprime (sans lui, rien n'est écrit)
    --by               email d'un membre de l'équipe plateforme (platform_staff), au nom de qui supprimer ;
                       exigé avec --yes
    --without-storage  hôte sans stockage ; refusé si les variables sont posées ou si l'organisation
                       porte un fichier joint
    --accept-unrevoked supprime même si des comptes tiennent une autorisation chez un tiers, que cette
                       commande ne sait pas révoquer, ou que le tiers refuse de confirmer ; sans lui, refusé. Pour révoquer : deleteOrganization,
                       de /operator, dans un processus de l'hôte qui déclare ses connecteurs

  org export [--db-url <url>] --org <slug> --out <dossier> --by <email> --public-key <fichier> --contact <adresse> [--reason <motif>] [--request <référence>] [--private-space <email>] [--dry-run] [--without-storage]
    Rend à une organisation ses données et ses réglages, lus dans un seul instantané de la base, avec ses fichiers
    joints : une archive tar chiffrée vers la clé publique qu'elle a donnée, qu'elle ouvre avec un logiciel OpenPGP
    courant. Aucun secret enregistré par oto n'y est ; le Privé et les comptes personnels de chacun restent, seul leur
    nombre est dit. Une ligne au journal de l'équipe plateforme est écrite avant toute lecture. Le clair n'est sur le
    disque que le temps de chiffrer, sauf arrêt forcé du programme ou de la machine : le disque de la machine DOIT
    être chiffré, et elle doit avoir tar et gpg. Une base que ce paquet ne connaît pas en entier est refusée. Un
    fichier joint absent du stockage est nommé dans la notice et au manifeste (code 1). Le stockage se lit dans PLATFORM_STORAGE_*.
    --db-url           adresse de la base sans mot de passe (Adresse de la base, ci-dessus)
    --org              slug de l'organisation
    --out              dossier à créer ; rien n'est écrasé
    --by               email d'un membre de l'équipe plateforme (platform_staff), au nom de qui exporter
    --public-key       clé publique OpenPGP du destinataire (fichier .asc ou .gpg) ; vérifier son empreinte avec lui, par
                       un canal déjà connu
    --reason           motif, écrit au journal
    --request          référence de la demande, écrite au journal
    --contact          adresse email de votre équipe, écrite dans la notice : où le destinataire pose ses questions
    --private-space    fait, à la place de celle de l'organisation, l'archive de l'espace privé d'une personne,
                       désignée par son adresse : ses pages, ses comptes sans clé, les retours qu'elle a envoyés.
                       Refusé si elle a des envois ou un compte hébergé : exportOrganization (/operator) les rend.
                       --public-key est alors SA clé, à remettre à elle seule ; exige --reason, --request et --by.
                       Une clé qui a déjà servi pour une autre personne ou une autre organisation est refusée,
                       sous-clés comprises, tant que le journal de l'équipe plateforme en garde la trace
    --dry-run          compte et n'écrit rien sur le disque ; --out, --public-key et --contact ne servent pas, ni --by
                       sans --private-space
    --without-storage  hôte sans stockage ; refusé si l'organisation porte un fichier joint

  org import [--db-url <url>] --in <dossier> --org <slug> --prefix <préfixe> [--name <nom>] [--admin <email> …] [--yes --by <email>] [--without-storage]
    Crée une organisation neuve depuis l'export d'une autre, archive déchiffrée et ouverte dans un dossier. Vérifie
    tailles, empreintes et chaque ligne, puis dit ce qui viendrait : chaque personne rapprochée et son rôle dans le
    dossier, les règles de gestion et d'écriture qu'il donne, l'exigence du second facteur, chaque connecteur privé avec
    ses hôtes, que l'essai cherche dans le DNS. Un connecteur privé dont la définition serait refusée à l'enregistrement arrive retiré. Sans --yes,
    n'écrit rien. Chaque contenu reçoit un nouvel identifiant. Une personne n'est rapprochée que
    par l'adresse sous laquelle elle s'est déjà connectée ici ; elle entre simple membre, et reprend sa place dans ses
    équipes. Ne reprend ni lien public, ni compte connecté, ni accès de l'équipe de l'instance. Aucun commentaire repris
    ne part par email. L'archive d'un espace privé ne s'importe pas.
    --db-url           adresse de la base sans mot de passe (Adresse de la base, ci-dessus)
    --in               le dossier qui contient manifeste.json
    --org              slug de l'organisation à créer
    --prefix           préfixe de ses outils
    --name             son nom (défaut : celui de l'export)
    --admin            adresse d'une personne rapprochée qui entre administrateur ; se répète. Sans elle, personne
    --yes              importe (sans lui, rien n'est écrit)
    --by               email d'un membre de l'équipe plateforme (platform_staff) ; exigé avec --yes
    --without-storage  hôte sans stockage ; refusé si l'export porte un fichier joint

  access open|allow|date|leave|own-org|count
    L'accès de l'équipe plateforme aux organisations (platform_grants). open : rouvre ou renouvelle pour 7 jours l'accès
    d'un membre de l'équipe (--email), avec son motif (--reason : la demande du client, qui lit ce motif) ; refusé
    quand le client a mis fin à un accès. allow : lève ce refus pour un client sans administrateur, sur sa demande écrite
    (--request : où la lire) et avec l'accord du responsable de l'hôte, sans ouvrir d'accès ; refusé quand le client a un
    administrateur, qui le fait dans l'application. date : donne 7 jours aux accès
    ouverts sans échéance. leave : retire quelqu'un de l'équipe, clôt ses accès et liste les places qu'il garde
    chez des clients et dans les organisations de l'équipe. own-org : marque une organisation comme celle de l'équipe elle-même ; un blocage posé
    par une révocation y est dit, et ne se lève qu'avec --lift-block. count : l'inventaire, en
    nombres et en dates, sans aucun nom.
    --yes        écrit (sans lui, rien n'est écrit)
    --by         email d'un membre de l'équipe plateforme (platform_staff) ; exigé avec --yes

  private-connector purge-version [--db-url <url>] --org <slug> --namespace <custom_…> --version <n> [--version <n> …] [--place <place>] [--yes --by <email>]
    Efface le document de versions d'un connecteur privé (un secret écrit par erreur dans sa définition) :
    il devient un tombeau vide, daté, comme celui des versions au même contenu ; la version garde son numéro et
    sa place, et ne peut plus être servie.
    La version servie est refusée : servir une autre version d'abord, ou retirer le connecteur. Sans --yes,
    dit ce qui serait purgé et n'écrit rien ; avec --yes, purge et l'écrit au journal de l'équipe
    plateforme au nom de --by. Déjà purgée : le dit, ne change rien. Une purge ne dispense pas de faire
    tourner le secret chez le fournisseur : il reste quelques jours dans les sauvegardes de la base.
    --db-url     adresse de la base sans mot de passe (Adresse de la base, ci-dessus)
    --org        slug de l'organisation
    --namespace  espace servi du connecteur privé (custom_…)
    --version    numéro d'une version à purger ; se répète (un secret repris par plusieurs versions)
    --place      place du secret dans la définition, en notation pointée (connector.headers.X-Token) : dit
                 aussi les versions non purgées, servie comprise, qui portent la même valeur à cette place
    --yes        purge (sans lui, rien n'est écrit)
    --by         email d'un membre de l'équipe plateforme (platform_staff) ; exigé avec --yes

  connectors activate <nom> [--db-url <url>] --org <slug> --by <email> --declaration <module> [--apply]
    Active un connecteur dans une organisation, ou le débloque, par le geste de l'écran Connecteurs : mêmes
    contrôles, même journal de l'organisation, au nom de --by. Sans --apply, juge le geste, dit ce qui serait
    fait et n'écrit rien. Refusé si le connecteur ou l'organisation n'existe pas, si --by n'y est pas
    administrateur (membre, ou accès de l'équipe plateforme en cours), si un second facteur est exigé, ou si le
    prestataire du connecteur est à montrer : une personne l'ouvre alors de sa session web. Le geste court sur
    la connexion du serveur, PLATFORM_DATABASE_URL, exigée en plus de l'adresse d'administration.
    --db-url       adresse de la base sans mot de passe (Adresse de la base, ci-dessus)
    --org          slug de l'organisation
    --by           email d'un membre de l'équipe plateforme (platform_staff), exigé même sans --apply : son
                   droit est jugé
    --declaration  module de l'hôte qui appelle registerConnectors et réexporte activatingConnector, de
                   @otomata_tech/oto_platform/server ; en TypeScript, avec NODE_OPTIONS="--import tsx"
    --apply        active (sans lui, rien n'est écrit)

  grants check [--strict]
    Compare les droits de la base sur le schéma platform à la table des droits du paquet
    (droits/platform.json), en lecture seule, sur la connexion du serveur : PLATFORM_DATABASE_URL (rôle
    platform_app), jamais l'adresse d'administration. Liste les droits manquants et en trop, puis le SQL qui
    les corrigerait, affiché et jamais joué (à relire, puis à jouer sous le propriétaire des tables).
    Nomme aussi les objets de la table absents de la base (migrations à appliquer) et les prérequis manquants
    (db prepare). Si le rôle ne lit pas l'historique des migrations, le rapport et le SQL le disent : vérifier
    alors que la base n'est pas plus récente que la table avant de jouer ce SQL.
    --strict  signale aussi les droits sur platform donnés à d'autres rôles que ceux de la table
    Codes propres : 0 conforme ; 1 droits en écart, objet absent ou prérequis manquant (avec --strict, droits
    d'autres rôles compris) ; 2 usage incorrect ou PLATFORM_DATABASE_URL absente ; 3 base plus récente que la
    table (un objet de platform que la table ne nomme pas, ou une migration du paquet après sa dernière, si le
    rôle lit l'historique) : mettre le paquet à jour avant de corriger ; 4 table ou base illisible.

${ERASURES_USAGE}

  -h, --help  cette aide

Codes de sortie : 0 succès, 1 copie, migration, préparation, build, secret, rechiffrement, purge, envoi, suppression, export, import ou rejeu refusé,
2 usage incorrect (adresse de la base refusée comprise) ; grants check a les siens, ci-dessus.`
