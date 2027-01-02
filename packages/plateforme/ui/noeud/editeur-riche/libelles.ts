// Les phrases de l'éditeur riche (`docs/conception/editeur-de-blocs.md § Éditeur riche`), en plus de celles de l'éditeur
// (`../libelles.ts`, `EDITEUR`) : la synchronisation, la vue, le menu de mise en forme, la bulle d'un lien.
/** Les phrases de la synchronisation de l'éditeur riche (étape 2), en plus de celles de l'éditeur. */
export const EDITEUR_RICHE = {
  /** Le code d'un diagramme ne se dessine pas : le dernier dessin valide reste au-dessus de la source. */
  diagrammeInvalideGarde: "Code invalide : le dernier schéma valide reste affiché.",
  /** Une écriture refusée pour elle-même (`invalid_arguments`) : renvoyée telle quelle, elle échouerait encore. */
  refusee: "Cette modification a été refusée : rechargez la page pour retrouver les blocs enregistrés.",
  /** Un bloc image que le service refuserait, retenu : le reste de la page s'enregistre. */
  imageRetenue: "Cette image n'est pas enregistrée : son adresse ne commence pas par https://. Supprimez-la pour que la page soit publiée.",
  /** La vue (étape 3) : le nom de la page écrite, l'invite d'un Texte vide, la case d'une liste à cocher. */
  document: "Texte de la page",
  inviteDuBloc: "Écrivez, ou tapez « / » pour choisir un bloc et « @ » pour citer un contenu.",
  caseACocher: "Fait",
  /** Le menu de mise en forme d'une sélection, et son champ d'adresse. */
  miseEnForme: "Mise en forme",
  gras: "Gras",
  italique: "Italique",
  barre: "Barré",
  code: "Code",
  lien: "Lien",
  retirerLeLien: "Retirer le lien",
  adresse: "Adresse du lien",
  appliquer: "Appliquer",
  adresseRefusee: "Une adresse web commence par https:// ou http://.",
  /** Un conflit, en attendant son panneau (étape 6) : le bloc nommé par ses premiers mots. */
  conflitDuBloc: (mots: string) => `Le bloc « ${mots} » a changé ailleurs pendant que vous l'écriviez.`,
  supprimeDuBloc: (mots: string) => `Le bloc « ${mots} » a été supprimé ailleurs pendant que vous l'écriviez.`,
  garderMonTexte: "Garder mon texte",
  reinsererMonTexte: "Réinsérer mon texte",
  reprendreLaVersion: "Reprendre la version enregistrée",
  chargement: "Chargement de l'éditeur…",
  /** La bulle d'un lien (le curseur dedans, ou une page citée sélectionnée), et son formulaire. */
  bulleDuLien: "Lien",
  ouvrir: "Ouvrir",
  modifier: "Modifier",
  retirer: "Retirer",
  copier: "Copier",
  copie: "Copié",
  texteDuLien: "Texte",
  cheminDeLaPage: "Chemin de la page",
  nouveauLien: "Nouveau lien",
  texteRefuse: "Le texte d'un lien ne peut pas être vide.",
  cheminRefuse: "Le chemin d'une page ne peut pas être vide.",
  /** La coupe et le collage de blocs que le presse-papiers ne porte pas partout (`blocs-colles.ts`). */
  appelCoupe: "Un appel d'outil a été coupé : il ne se recolle que dans cette page, tant qu'elle reste ouverte.",
  exterieursRetenus: (nombre: number) =>
    nombre === 1
      ? "Une image ou un cadre d'un autre site n'a pas été collé : ce site verrait qui lit la page."
      : `${nombre} images ou cadres d'autres sites n'ont pas été collés : ces sites verraient qui lit la page.`,
  collerQuandMeme: "Coller quand même",
  blocsNonColles: (nombre: number) =>
    nombre === 1
      ? "Un bloc n'a pas été collé : il ne se recolle que dans sa page d'origine, tant qu'elle reste ouverte."
      : `${nombre} blocs n'ont pas été collés : ils ne se recollent que dans leur page d'origine, tant qu'elle reste ouverte.`,
  imagesNonCollees: (nombre: number) => (nombre === 1 ? "Une image du texte collé n'a pas été collée." : `${nombre} images du texte collé n'ont pas été collées.`),
  vueNonCollee: "Le contenu cité a été collé sans ses réglages d'affichage.",
  /** La poignée d'un bloc (étape 5), nommée comme dans l'éditeur actuel. */
  actionsSurLeBloc: (mots: string) => `Actions sur ce bloc — ${mots}`,
} as const
