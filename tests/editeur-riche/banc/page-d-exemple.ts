// La page d'exemple du banc de l'éditeur riche : une procédure d'accueil fictive d'une soixantaine de blocs, de tous les genres qu'une
// page porte (titres, textes mis en forme, listes imbriquées, cases, liens de page `[[…]]` et adresses web, citation,
// code, diagramme, tableau, fichier, repli, séparateur, cadre). Aucun nom réel.
import type { BlockType } from "../../../packages/plateforme/schemas/blocks"

/** Un bloc de la page, avant que le service simulé ne lui donne son identité. */
export type BlocDExemple = { type: BlockType; text: string | null; data: Record<string, unknown>; key?: string | null }

const texte = (text: string): BlocDExemple => ({ type: "paragraph", text, data: {} })
const titre = (level: 1 | 2 | 3, text: string): BlocDExemple => ({ type: "heading", text, data: { level } })
const puces = (items: unknown[], numerotee = false): BlocDExemple => ({ type: "list", text: null, data: numerotee ? { items, ordered: true } : { items } })
const cases = (items: [string, boolean][]): BlocDExemple => ({ type: "checklist", text: null, data: { items: items.map(([text, checked]) => ({ text, checked })) } })

/** Les pages que « @ » trouve, et que les liens `[[…]]` de la page citent. */
export const PAGES_DE_L_ESPACE: readonly { path: string; title: string; kind: string }[] = [
  { path: "rh/accueil/materiel", title: "Matériel du poste", kind: "page" },
  { path: "rh/accueil/badge", title: "Badge et accès aux locaux", kind: "procedure" },
  { path: "rh/conges", title: "Congés et absences", kind: "page" },
  { path: "rh/mutuelle", title: "Mutuelle et prévoyance", kind: "page" },
  { path: "it/messagerie", title: "Messagerie et agenda", kind: "page" },
  { path: "it/securite", title: "Règles de sécurité informatique", kind: "procedure" },
  { path: "it/vpn", title: "Connexion à distance (VPN)", kind: "procedure" },
  { path: "finance/notes-de-frais", title: "Notes de frais", kind: "procedure" },
  { path: "commercial/catalogue", title: "Catalogue des offres", kind: "table" },
  { path: "direction/organigramme", title: "Organigramme", kind: "page" },
]

export const BLOCS_D_EXEMPLE: readonly BlocDExemple[] = [
  texte("Cette page décrit l'**accueil d'un nouveau collaborateur**, de la signature du contrat à la fin de sa première semaine. Elle sert de *fil conducteur* au manager et à l'équipe RH."),
  { type: "callout", text: "Toute question sur cette procédure va à l'équipe RH, qui tient cette page à jour.", data: { tone: "info" } },
  titre(1, "Avant l'arrivée"),
  texte("Dès la signature, le manager prévient l'équipe IT et prépare le poste. Le détail du matériel est dans [[rh/accueil/materiel|Matériel du poste]]."),
  titre(2, "Ce que prépare l'IT"),
  puces([
    "Un ordinateur portable configuré, avec la messagerie (voir [[it/messagerie]])",
    { text: "Les comptes des outils de l'équipe", children: { items: ["Messagerie et agenda", { text: "Outils métier", children: { items: ["Accès en lecture d'abord", "Droits d'écriture après la première semaine"] } }, "Espace de documents partagé"] } },
    "Un téléphone, si le poste le prévoit",
  ]),
  titre(2, "Ce que prépare le manager"),
  puces(["Le planning de la première semaine", "Un **binôme** pour les premiers jours", "Les premiers dossiers à lire, rangés dans une page dédiée"], true),
  texte("Le binôme n'est pas le manager : c'est une personne de l'équipe, disponible, qui connaît bien les outils."),
  cases([
    ["Contrat signé et transmis à la paie", true],
    ["Poste commandé auprès de l'IT", true],
    ["Badge demandé (voir [[rh/accueil/badge]])", false],
    ["Message d'accueil envoyé la veille", false],
  ]),
  { type: "divider", text: null, data: {} },
  titre(1, "Le premier jour"),
  texte("Le premier jour se passe **sur place**, même pour un poste en télétravail. L'arrivée est prévue à 9 h 30, pour laisser le temps au manager de se libérer."),
  titre(2, "Déroulé"),
  { type: "simple_table", text: null, data: { columns: ["Heure", "Étape", "Avec qui"], rows: [["9 h 30", "Accueil et café", "Manager"], ["10 h", "Remise du matériel", "IT"], ["11 h", "Tour des locaux", "Binôme"], ["14 h", "Présentation de l'équipe", "Toute l'équipe"], ["16 h", "Premier point", "Manager"]], align: [null, null, null] } },
  texte("Les horaires sont indicatifs : ce qui compte, c'est que **chaque étape** ait lieu dans la journée."),
  titre(3, "Remise du matériel"),
  texte("L'IT remet le matériel contre signature de la fiche de prêt. Le collaborateur change son mot de passe provisoire devant l'IT, puis suit les [[it/securite|règles de sécurité]]."),
  { type: "file", text: null, data: { file_id: "f2000000-0000-4000-8000-000000000002", name: "Fiche de prêt du matériel.pdf", size: 184_320, mime: "application/pdf" } },
  titre(3, "Présentation de l'équipe"),
  texte("Chaque membre se présente en deux minutes : son rôle, ses dossiers en cours, et ce sur quoi on peut le solliciter. L'[[direction/organigramme|organigramme]] est à jour."),
  { type: "toggle", text: "Prévoir une salle assez grande, et un écran pour les personnes à distance.\n\nSi l'équipe dépasse quinze personnes, scinder en deux temps.", data: { summary: "Conseils pour la présentation" } },
  titre(1, "La première semaine"),
  texte("La semaine alterne lectures, rencontres et premières tâches. L'objectif est qu'à la fin de la semaine le collaborateur sache **où trouver l'information** et **à qui la demander**."),
  titre(2, "Rencontres à planifier"),
  puces(["L'équipe RH, pour la mutuelle et les congés ([[rh/mutuelle]], [[rh/conges]])", "L'équipe finance, pour les [[finance/notes-de-frais|notes de frais]]", "Les équipes voisines, une demi-heure chacune"]),
  titre(2, "Premières tâches"),
  cases([
    ["Lire les pages de l'espace d'équipe", false],
    ["Configurer l'accès à distance ([[it/vpn]])", false],
    ["Faire un premier dossier avec le binôme", false],
    ["Noter les questions pour le point de fin de semaine", false],
  ]),
  texte("Le manager adapte cette liste au poste : un profil commercial commence par le [[commercial/catalogue|catalogue des offres]], un profil technique par les accès aux environnements."),
  titre(2, "Le parcours en un schéma"),
  { type: "mermaid", text: "graph LR\n  A[Signature] --> B[Préparation du poste]\n  B --> C[Premier jour]\n  C --> D[Première semaine]\n  D --> E[Point d'étonnement]\n  E --> F[Fin de période d'essai]", data: {} },
  texte("Chaque étape a son responsable : RH pour la signature et le point d'étonnement, manager pour le reste."),
  titre(1, "Les accès techniques"),
  texte("Les accès se demandent par le formulaire de l'IT. Pour les équipes techniques, la configuration de l'environnement local tient en quelques commandes :"),
  { type: "code", text: "git clone https://depot.exemple.test/equipe/outils.git\ncd outils\n./installer.sh --profil developpeur", data: { language: "bash" } },
  texte("En cas d'échec, ne pas insister : écrire à l'IT avec la sortie complète de la commande."),
  { type: "callout", text: "Ne jamais partager un mot de passe, même avec l'IT : l'IT ne le demande jamais.", data: { tone: "warning" } },
  titre(2, "Ressources en ligne"),
  puces(["La documentation des outils : <https://docs.exemple.test/outils>", "Le portail des formations : [portail](https://formation.exemple.test)", "La charte informatique, à lire et signer"]),
  texte("Le guide complet de la première semaine : https://documentation.exemple.test/guides/accueil/premiere-semaine/liste-complete.html?version=2026&format=long"),
  { type: "embed", text: null, data: { url: "https://www.exemple.test/embed/video-accueil", height: "small" } },
  titre(1, "Le point d'étonnement"),
  texte("À la fin du premier mois, le collaborateur partage ce qui l'a **surpris**, en bien comme en mal. Ce point nourrit l'amélioration de cette procédure."),
  titre(2, "Questions à poser"),
  puces(["Qu'est-ce qui vous a manqué pour démarrer ?", "Qu'est-ce qui vous a fait gagner du temps ?", "Que changeriez-vous dans cette page ?"], true),
  texte("Les réponses sont rangées dans une page privée du manager, puis résumées pour l'équipe RH."),
  { type: "divider", text: null, data: {} },
  titre(1, "Suivi de la procédure"),
  texte("Cette procédure est relue **deux fois par an**. Chaque relecture ajoute une ligne ci-dessous."),
  { type: "simple_table", text: null, data: { columns: ["Date", "Changement", "Par"], rows: [["Mars", "Ajout du point d'étonnement", "RH"], ["Septembre", "Matériel : téléphone en option", "IT"]], align: [null, null, null] } },
  titre(2, "À améliorer"),
  cases([
    ["Prévoir une version pour les arrivées à distance", false],
    ["Ajouter une vidéo de présentation des locaux", false],
    ["Traduire la page en anglais", false],
  ]),
  texte("Une idée d'amélioration ? Écrivez-la directement dans cette page : elle sera reprise à la prochaine relecture."),
  titre(3, "Notes de la dernière relecture"),
  texte("Le premier jour est jugé ~~trop chargé~~ bien dosé par les dernières arrivées. Le binôme est l'étape la plus appréciée."),
  texte("La remise du matériel a pris du retard deux fois : l'IT demande d'être prévenue **dix jours** avant l'arrivée, et non une semaine."),
  texte("Écrit par l'assistant : rien pour l'instant."),
  titre(2, "Contacts"),
  puces(["RH : la boîte de l'équipe RH", "IT : le formulaire de l'IT, ou le canal d'entraide", "Manager : directement"]),
  texte("Dernière vérification des liens : tous les liens de cette page mènent à une page existante."),
]
