// « Connecteurs » du tableau de bord : les outils que l'assistant de la personne peut utiliser. Un seul objet à l'écran,
// le connecteur, et une seule vue, la même pour un administrateur et pour un membre : chaque compte que la personne voit
// (les siens, ceux de ses équipes, de l'organisation, ceux qu'un autre partage avec elle), avec son accès, son état en
// un mot et le geste qui le répare ; des filtres et une recherche tenus par l'adresse ; le détail d'un connecteur dans
// un tiroir, ouvert par l'adresse (`detail-du-connecteur.tsx`) ; « Ajouter un connecteur » (`ajout-d-un-connecteur.tsx`) ;
// l'issue du retour d'un consentement ; les sièges des services payés par l'application (`sieges-du-connecteur.tsx`) ;
// pour un administrateur, l'application OAuth des connecteurs privés où chacun connecte son compte
// (`application-du-connecteur.tsx`) et celle de l'organisation chez un tiers (`application-de-l-organisation.tsx`).
// Sans connecteur, un état vide qui apprend à s'en servir : trois étapes, un mur de logos, le même pour un
// administrateur. La gouvernance d'un administrateur est un geste sur l'outil, là où il apparaît : bloquer ou débloquer
// un outil pour toute l'organisation, dans le catalogue de l'ajout et dans le détail. Server Component : il calcule les
// lignes (`lignes-des-connecteurs.ts`) et le catalogue de l'ajout (`catalogue-des-connecteurs.ts`), et ne passe à ses
// îlots clients que des données.
//
// Les mots « activation », « compte » et « secret » ne s'écrivent pas pour un membre (`connecteurs-et-comptes.md`
// § Écran Connecteurs). L'écran masque un geste, le service le décide.
import type { ReactNode } from "react"
import { Plug } from "@phosphor-icons/react/dist/ssr/Plug"
import type { AccountOwnerChoices, AccountView, ConnectorAccountForm, DeactivationImpact, OrgConnector, OrgConnectorApplication, OrgConnectorSeats, OrgLimitsView, OrgOauthApplication, PrivateConnectorSummary, UnsharedAccountView } from "../../../schemas"
import type { Resultat } from "../../api/resultat"
import { ErreurDeLecture } from "../../components/erreur-de-lecture"
import { Island, IslandBody } from "../../ds/react/island"
import { Alert } from "../../ds/react/primitives"
import { Skeleton } from "../../ds/react/skeleton"
import type { SujetsDeRegle } from "../../equipes/types"
import { EnTeteDAdministration } from "../en-tete"
import type { FilDeLEcran, LienDeLAdministration } from "../types"
import { Applications } from "./applications-oauth"
import { AjoutDUnConnecteur } from "./ajout-d-un-connecteur"
import { outilsAAjouter, type CompteExistant, type MonConnecteur } from "./catalogue-des-connecteurs"
import { ComptesJamaisPartages } from "./comptes-jamais-partages"
import { DetailDuConnecteur } from "./detail-du-connecteur"
import { estAMoi, etatDuCompte, fonctionne, formulaireDuCompte, sansAcces } from "./etat-du-compte"
import { adresseDeLaVue, bloquePar, fonctionsDe, libelleDuConnecteur, lignesDesConnecteurs, logoDe, type PartagesDuCompte, type VueDesConnecteurs } from "./lignes-des-connecteurs"
import { ListeDesConnecteurs } from "./liste-des-connecteurs"
import { PartageAuRetour } from "./partage-au-retour"
import { APPLICATION_EN_ATTENTE, CONNEXION_NON_CONFIGUREE, ECHEC_DU_TIERS, SANS_SIEGE } from "./refus-des-connecteurs"
import { ConnecteursPersonnalises } from "./personnalise/connecteurs-personnalises"
import { siegesAMontrer, type SiegesAdministres } from "./sieges-administres"
import { MesSieges, SiegesDuConnecteur } from "./sieges-du-connecteur"

/** Ce que la page lit pour l'écran : les comptes que la personne voit, le catalogue, leurs partages, et à qui partager. */
export type DonneesDesConnecteurs = {
  /** Chaque compte que la personne voit au niveau lecture au moins (`listOrgAccounts`). */
  accounts: AccountView[]
  /** Le catalogue et son état dans l'organisation : les fonctions de chaque connecteur (`listConnectorsForOrg`). */
  connectors: OrgConnector[]
  /** Le formulaire de compte de chaque connecteur réel déclaré (`connectorAccountForms`) ; absents : comptes simulés seuls. */
  formulaires?: ConnectorAccountForm[]
  /** Par compte dont la page a lu les règles (`comptesAuxPartagesLus`, `listAccountRules`) : ses partages. */
  partages: Partial<Record<string, PartagesDuCompte>>
  /** Les équipes et les personnes de l'organisation, à qui partager un connecteur. */
  sujets: SujetsDeRegle
  /** Pour qui la personne peut ajouter un connecteur (`accountOwnerChoices`) : elle-même, l'organisation, ses équipes. */
  proprietaires: AccountOwnerChoices
  /** Les capacités de l'organisation (`orgLimitsView`), pour tout membre : le plafond de connecteurs d'un outil par propriétaire ; absentes, aucun geste grisé. */
  limites?: OrgLimitsView
  /**
   * Pour qui administre l'organisation : ce que le blocage de chaque outil ouvert arrête (`deactivationImpacts`, une
   * lecture pour tous), ouvert par défaut compris. Absent pour un membre. `limites` n'est plus lu : le nombre d'outils
   * n'est plus limité (`connectors_max` déprécié), rien n'est grisé ; gardé pour les hôtes.
   */
  administration?: { impacts: Partial<Record<string, DeactivationImpact>>; limites?: OrgLimitsView }
  /** Le nom de l'organisation : le nom proposé d'un connecteur d'organisation (« Pennylane · Mortier & Co ») ; absent, « de l'organisation ». */
  organisation?: string
  /**
   * Les connecteurs à sièges dont l'hôte rend un plafond (`orgConnectorSeats`) : leurs sièges pour qui administre, ceux
   * d'un connecteur désactivé ou jamais adopté compris, et pour un membre seulement s'il en a un. Absents, ou vides : pas de bloc
   * des sièges.
   */
  sieges?: OrgConnectorSeats[]
  /**
   * L'application OAuth de chaque connecteur privé où chacun connecte son compte (`orgConnectorApplications`), posée ou
   * non : vide pour qui n'administre pas. Absente : aucun îlot, et personne ne peut l'enregistrer.
   */
  applications?: OrgConnectorApplication[]
  /**
   * L'application OAuth de l'organisation chez chaque tiers où elle en a une, ou où un connecteur lui est ouvert par la
   * sienne (`orgOauthApplications`) : vide pour qui n'administre pas. Absente : aucun îlot.
   */
  applicationsDeLOrganisation?: OrgOauthApplication[]
  /**
   * Pour qui administre : les comptes des autres pour les connecteurs dont les comptes ne se partagent jamais
   * (`listUnsharedAccounts`), qu'il voit et débranche. Absents, ou vides : pas de bloc.
   */
  jamaisPartages?: UnsharedAccountView[]
  /**
   * Pour l'équipe plateforme seule : les connecteurs personnalisés de l'organisation (`platformPrivateConnectors`), servis
   * ou retirés, une liste vide comprise. Absents, ou `null` : ni « Connecteur personnalisé » à l'ajout, ni leur îlot.
   */
  personnalises?: PrivateConnectorSummary[] | null
}

/**
 * L'issue d'un consentement, lue dans l'adresse où le tiers ramène la personne (`issueDuConsentement`). Réussie, sans le
 * nom du compte : l'adresse le porte, mais un lien forgé y écrirait n'importe quel texte.
 */
export type IssueDuConsentement = { issue: "connected" } | { issue: "failed"; raison: string }

export type EcranConnecteursProps = {
  resultat: Resultat<DonneesDesConnecteurs>
  /** L'identifiant de qui regarde : ses comptes personnels sont « À moi ». */
  moi: string
  /** Ce que l'adresse demande : le filtre, la recherche et le détail ouvert (`vueDesConnecteurs(query)`). */
  vue: VueDesConnecteurs
  Lien: LienDeLAdministration
  /** L'adresse de l'écran dans l'hôte : « Réessayer » d'une lecture en échec y ramène, un consentement y revient. */
  ici: string
  /**
   * Le fil de l'en-tête, que l'hôte passe à chaque écran d'administration. Connecteurs n'est rangé sous aucun groupe du
   * menu de l'entreprise (au pied du rail) : son fil est toujours vide, et l'écran ne le pose pas, sans quoi le rang vide
   * du fil empêcherait l'en-tête empilé.
   */
  fil?: FilDeLEcran
  /** L'issue du consentement dont la personne revient ; absente hors d'un retour. */
  consentement?: IssueDuConsentement
}

/**
 * L'issue d'un consentement ou d'un branchement hébergé lue dans la query de l'écran (`?consent=connected&account=…`
 * ou `?consent=failed&reason=<code>` ; `hosted=` de même, posée par l'adresse de retour du paquet) ; `undefined` hors
 * d'un retour. `account` n'est pas lu : son texte vient de l'adresse.
 */
export function issueDuConsentement(query: Readonly<Record<string, string | string[] | undefined>>): IssueDuConsentement | undefined {
  const lu = (nom: string) => {
    const valeur = query[nom]
    return typeof valeur === "string" ? valeur : undefined
  }
  const issue = lu("consent") ?? lu("hosted")
  if (issue === "connected") return { issue: "connected" }
  if (issue === "failed") return { issue: "failed", raison: lu("reason") ?? "" }
  return undefined
}

/** Ce que dit l'échec d'un consentement ou d'un branchement, par le code du refus ou sa raison. */
const ECHECS_DU_CONSENTEMENT: Readonly<Record<string, string>> = {
  invalid_arguments: "La connexion n'a pas abouti : refusée, annulée, expirée ou déjà servie. Recommencez.",
  upstream_error: ECHEC_DU_TIERS,
  not_enabled: CONNEXION_NON_CONFIGUREE,
  conflict: "Un autre connecteur de l'organisation porte déjà ce nom.",
  // Un interblocage (`reason=deadlock`), jamais un nom pris : la connexion se rejoue.
  deadlock: "Une autre modification a eu lieu au même moment ; rien n'a été rangé. Recommencez.",
  not_found: "Cette demande de connexion est inconnue ou déjà servie. Recommencez.",
  expired: "Cette demande de connexion a expiré. Recommencez.",
  no_candidate: "Aucun compte connecté pendant cette demande n'a été trouvé. Recommencez.",
  candidates_dead: "La session de ce compte chez le service tiers est déconnectée. Recommencez.",
  ambiguous_candidates: "Plusieurs comptes pourraient correspondre à cette demande ; rien n'a été rangé. Recommencez dans quelques minutes.",
  forbidden: "Ce connecteur ne peut pas être connecté par vous.",
  seat_required: SANS_SIEGE,
  terms_required: "Un texte est à accepter avant de connecter ce compte ; rien n'a été rangé. Recommencez.",
  // Un connecteur privé : son application OAuth, ou ses adresses, ont bougé avant ou pendant la connexion.
  ...APPLICATION_EN_ATTENTE,
  application_changed: "L'application OAuth de cet outil a été remplacée pendant la connexion ; rien n'a été rangé. Recommencez.",
  definition_changed: "Une adresse de cet outil a changé pendant la connexion ; rien n'a été rangé. Recommencez.",
  // L'application d'une organisation chez un tiers où chacune a son adresse : le tiers a pu garder l'autorisation donnée.
  provider_host: "Cet outil n'a pas répondu pour l'adresse saisie par votre organisation ; rien n'a été rangé. L'autorisation que vous venez de donner peut y rester active : retirez-la dans les réglages de votre compte, puis demandez à un administrateur de vérifier l'adresse.",
  provider_organization: "Ce compte n'est pas de l'organisation à laquelle la vôtre est connectée dans cet outil ; rien n'a été rangé. L'autorisation que vous venez de donner peut y rester active : retirez-la dans les réglages de votre compte, puis recommencez avec un compte de la bonne organisation.",
  provider_organizations: "Ce compte appartient à plusieurs organisations dans cet outil, et rien ne dit laquelle choisir ; rien n'a été rangé. L'autorisation que vous venez de donner peut y rester active : retirez-la dans les réglages de votre compte, puis recommencez avec un compte d'une seule organisation.",
  granted_scopes: "Cet outil a accordé moins de droits que demandé ; rien n'a été rangé. L'autorisation que vous venez de donner peut y rester active : retirez-la dans les réglages de votre compte, puis recommencez en acceptant tous les droits, ou demandez à l'administrateur de cet outil de les permettre.",
}

/**
 * Ce que dit l'échec d'un consentement ou d'un branchement dont la raison est lue dans l'adresse : une raison connue
 * seule, jamais le texte de l'adresse, qu'un lien forgé écrirait ; une autre, la phrase générique.
 */
export function echecDuConsentement(raison: string): string {
  return Object.hasOwn(ECHECS_DU_CONSENTEMENT, raison) ? ECHECS_DU_CONSENTEMENT[raison] : "La connexion a échoué. Réessayez."
}

function AnnonceDuConsentement({ consentement }: { consentement: IssueDuConsentement }) {
  if (consentement.issue === "connected") return <Alert tone="ok" title="Le compte est connecté." />
  return <Alert tone="fail" title={echecDuConsentement(consentement.raison)} />
}

/** Les connecteurs personnels de la personne, outil par outil, et ceux qui servent : « Connecté » au catalogue. */
function mesConnecteurs(donnees: DonneesDesConnecteurs, moi: string): MonConnecteur[] {
  const formulaires = donnees.formulaires ?? []
  return donnees.accounts
    .filter((compte) => estAMoi(compte, moi))
    .map((compte) => ({
      id: compte.id,
      connecteur: compte.connector,
      libelle: compte.label,
      acces: compte.access,
      niveau: compte.accessLevel,
      fonctionne: fonctionne(etatDuCompte(compte, formulaireDuCompte(formulaires, compte), moi, { bloquePar: bloquePar(compte.connector, donnees.connectors), sansSonAcces: sansAcces(formulaires, compte) })),
    }))
}

/** Les connecteurs que la personne voit, par propriétaire : les siens, ceux de l'organisation, ceux de chaque équipe. */
function comptesExistants(donnees: DonneesDesConnecteurs, moi: string): CompteExistant[] {
  return donnees.accounts.flatMap(({ connector, label, owner, access, status, outdated }) => {
    const reste = { ...(access === undefined ? {} : { acces: access }), ...(status === "disabled" || outdated === "mode" ? { horsPlafond: true as const } : {}) }
    if (owner.kind === "user") return owner.userId === moi ? [{ connecteur: connector, libelle: label, proprietaire: "user", ...reste }] : []
    if (owner.kind === "org") return [{ connecteur: connector, libelle: label, proprietaire: "org", ...reste }]
    return [{ connecteur: connector, libelle: label, proprietaire: `team:${owner.teamName ?? ""}`, equipe: owner.teamId, ...reste }]
  })
}

type AjoutProps = { donnees: DonneesDesConnecteurs; moi: string; ici: string; vide?: ReactNode }

/** Le nom lisible d'un connecteur à sièges. */
const outilAuxSieges = (donnees: DonneesDesConnecteurs, connecteur: string) => donnees.connectors.find((candidat) => candidat.connector === connecteur)?.label ?? connecteur

/** Les sièges qu'un administrateur configure, par connecteur ; vide pour un membre. */
function siegesAdministres(donnees: DonneesDesConnecteurs, moi: string): SiegesAdministres[] {
  return (donnees.sieges ?? []).flatMap(({ connector, seats, active, adopted }) => {
    if (!seats || !siegesAMontrer({ sieges: seats, actif: active })) return []
    return [{ connecteur: connector, outil: outilAuxSieges(donnees, connector), sieges: seats, actif: active, adopte: adopted, personnes: donnees.sujets.personnes, moi }]
  })
}

/** Les outils que « Ajouter un connecteur » offre à la personne. */
const outilsOfferts = (donnees: DonneesDesConnecteurs, moi: string) =>
  outilsAAjouter(donnees.connectors, donnees.formulaires ?? [], donnees.proprietaires, mesConnecteurs(donnees, moi))

/** Les applications OAuth que la fiche d'ajout saisit, avec les connecteurs que chacune ouvre. */
const applicationsASaisir = ({ applications = [], applicationsDeLOrganisation = [], formulaires = [] }: DonneesDesConnecteurs) => ({
  privees: applications,
  organisation: applicationsDeLOrganisation.map((application) => ({ application, outils: application.connectors.map((connecteur) => libelleDuConnecteur(connecteur, formulaires)) })),
})

/** « Ajouter un connecteur » : le catalogue de la personne, les équipes qu'elle peut doter, et ce qu'elle a déjà. */
function Ajout({ donnees, moi, ici, vide }: AjoutProps) {
  const max = donnees.limites?.accountsPerOwnerMax
  return (
    <AjoutDUnConnecteur
      outils={outilsOfferts(donnees, moi)}
      sieges={siegesAdministres(donnees, moi)}
      equipes={donnees.proprietaires.teams}
      comptes={comptesExistants(donnees, moi)}
      plafond={max === undefined ? undefined : { max, lien: donnees.limites?.raiseUrl ?? null }}
      organisation={donnees.organisation ?? null}
      ici={ici}
      moi={moi}
      gouvernance={donnees.administration}
      sujets={donnees.sujets}
      personnalise={donnees.personnalises ? { applications: (donnees.applications ?? []).map(({ connector }) => connector) } : undefined}
      applications={donnees.administration ? applicationsASaisir(donnees) : undefined}
      vide={vide}
    />
  )
}

/** Les trois étapes de l'état vide : ce qu'on fait, dans l'ordre, et un exemple de demande. */
const ETAPES = [
  { titre: "Choisissez un outil", texte: "Votre messagerie, votre CRM, votre comptabilité…" },
  { titre: "Connectez votre compte", texte: "Autorisez l'accès chez l'outil, ou collez une clé. Une minute." },
  { titre: "Demandez à votre assistant IA", texte: "« Cherche dans mes mails ceux du fournisseur de la semaine dernière. »" },
]

/**
 * Sans connecteur : ce qu'est un connecteur, les trois étapes, puis (dans l'îlot de l'ajout) le bouton et le mur de logos.
 * Les rôles de l'état vide du DS (`oto-empty-title`, `oto-empty-text`) sans `EmptyState`, qui centre tout et n'accepte
 * qu'une phrase : les étapes et le mur en colonnes à côté ne s'y logent pas.
 */
function EtatVide() {
  return (
    <>
      <div className="flex flex-col gap-2">
        <h2 className="oto-empty-title">Votre assistant IA n&apos;a encore accès à aucun outil</h2>
        <p className="oto-empty-text">Ajoutez un connecteur avec votre propre compte de l&apos;outil. Il reste privé tant que vous ne le partagez pas.</p>
      </div>
      <ol className="oto-stepper m-0 list-none p-0" data-orientation="vertical">
        {ETAPES.map(({ titre, texte }, rang) => (
          <li key={titre} className="oto-step" data-state="upcoming">
            <span aria-hidden="true" className="oto-step-marker">
              {rang + 1}
            </span>
            <span className="oto-step-body">
              <span className="oto-step-title">{titre}</span>
              <span className="oto-step-desc">{texte}</span>
            </span>
          </li>
        ))}
      </ol>
    </>
  )
}

type VueProps = { donnees: DonneesDesConnecteurs; moi: string; vue: VueDesConnecteurs; ici: string }

/** L'adresse de la recherche, sans `q` : le filtre de la vue y reste. */
function recherche(vue: VueDesConnecteurs, ici: string): { chemin: string; parametres: [string, string][] } {
  return { chemin: ici, parametres: vue.filtre === "all" ? [] : [["filter", vue.filtre]] }
}

/** La liste, ses filtres et sa recherche ; sans aucun compte visible, l'état vide. */
function Liste({ donnees, moi, vue, ici }: VueProps) {
  if (donnees.accounts.length === 0) {
    return (
      <>
        <Island aria-label="Connecteurs">
          <IslandBody>
            <Ajout donnees={donnees} moi={moi} ici={ici} vide={<EtatVide />} />
          </IslandBody>
        </Island>
        <p className="oto-caption">Ces connecteurs servent votre assistant IA à travers Oto, dans toutes vos conversations. Ils n&apos;apparaissent pas dans ses réglages.</p>
      </>
    )
  }
  const sources = { comptes: donnees.accounts, connecteurs: donnees.connectors, formulaires: donnees.formulaires ?? [], partages: donnees.partages, moi, ici }
  const { lignes, comptes } = lignesDesConnecteurs(sources, vue)
  const filtres = [
    { valeur: "all", libelle: `Tous · ${comptes.tous}`, adresse: adresseDeLaVue(ici, { ...vue, filtre: "all", compte: null }) },
    { valeur: "mine", libelle: `À moi · ${comptes.moi}`, adresse: adresseDeLaVue(ici, { ...vue, filtre: "mine", compte: null }) },
    { valeur: "shared", libelle: `Partagés avec moi · ${comptes.partages}`, adresse: adresseDeLaVue(ici, { ...vue, filtre: "shared", compte: null }) },
  ]
  return <ListeDesConnecteurs lignes={lignes} filtres={filtres} filtre={vue.filtre} q={vue.q} recherche={recherche(vue, ici)} ici={ici} />
}

/** Le détail du compte que l'adresse ouvre, s'il est de ceux que la personne voit ; sinon rien. */
function Detail({ donnees, moi, vue, ici }: VueProps) {
  const compte = donnees.accounts.find((candidat) => candidat.id === vue.compte)
  if (!compte) return null
  const formulaires = donnees.formulaires ?? []
  const { administration } = donnees
  const actif = donnees.connectors.some((connecteur) => connecteur.connector === compte.connector && connecteur.state === "active")
  return (
    <DetailDuConnecteur
      // Une instance par compte : le tiroir refermé d'un compte ne sert jamais, encore fermé, à un autre.
      key={compte.id}
      compte={compte}
      formulaire={formulaireDuCompte(formulaires, compte)}
      outil={libelleDuConnecteur(compte.connector, formulaires)}
      logo={logoDe(compte.connector, donnees.connectors)}
      fonctions={fonctionsDe(compte.connector, donnees.connectors)}
      bloquePar={bloquePar(compte.connector, donnees.connectors)}
      prestataire={donnees.connectors.find(({ connector }) => connector === compte.connector)?.provider}
      sansSonAcces={sansAcces(formulaires, compte)}
      gouvernance={administration ? { impact: administration.impacts[compte.connector], actif } : undefined}
      partages={donnees.partages[compte.id]}
      sujets={donnees.sujets}
      moi={moi}
      ici={ici}
      fermer={adresseDeLaVue(ici, { filtre: vue.filtre, q: vue.q, compte: null })}
      sieges={siegesAdministres(donnees, moi).find(({ connecteur }) => connecteur === compte.connector)}
      partagerDAbord={vue.partager === true}
    />
  )
}

/**
 * Les sièges hors de la configuration d'un connecteur : pour qui administre, un îlot par connecteur que la fenêtre d'ajout
 * n'offre pas (désactivé, jamais adopté, bloqué), les autres se configurent dans leur fiche et leur détail ; pour un
 * membre, un seul îlot, qui dit s'il a un siège de chacun. Le service a décidé qui lit quoi.
 */
function Sieges({ donnees, moi }: { donnees: DonneesDesConnecteurs; moi: string }) {
  const lus = donnees.sieges ?? []
  if (lus.length === 0) return null
  if (lus.every((lu) => lu.seats === null)) return <MesSieges sieges={lus.map((lu) => ({ ...lu, outil: outilAuxSieges(donnees, lu.connector) }))} />
  const offerts = new Set(outilsOfferts(donnees, moi).flatMap((outil) => (outil.bloquePar === null && !outil.aAdopter ? [outil.connecteur] : [])))
  return siegesAdministres(donnees, moi)
    .filter((sieges) => !sieges.actif || !offerts.has(sieges.connecteur))
    .map((sieges) => <SiegesDuConnecteur key={sieges.connecteur} {...sieges} />)
}

/** Les comptes jamais partagés des autres, pour qui administre ; rien sans aucun. */
function JamaisPartages({ donnees }: { donnees: DonneesDesConnecteurs }) {
  const comptes = (donnees.jamaisPartages ?? []).map((compte) => ({ ...compte, outil: donnees.connectors.find((candidat) => candidat.connector === compte.connector)?.label ?? compte.connector }))
  return comptes.length > 0 ? <ComptesJamaisPartages comptes={comptes} /> : null
}

// `data-entete-empile`, posé sur la phrase : elle passe sous le titre, et sous 640 px le titre, la phrase et le bouton
// s'empilent (variante opt-in de `product.css`, sans effet avec un fil d'Ariane).
/**
 * Au retour de chez le tiers, réussi ou non : le partage choisi avant de partir est repris et effacé ; réussi, il se pose
 * sur le seul connecteur de la personne apparu depuis le départ (`PartageAuRetour`).
 */
function Retour({ donnees, moi, ici, issue }: { donnees: DonneesDesConnecteurs; moi: string; ici: string; issue: IssueDuConsentement["issue"] }) {
  const miens = donnees.accounts.filter((compte) => estAMoi(compte, moi)).map(({ id, connector, ownerOnlyShare }) => ({ id, connector, ownerOnlyShare }))
  return <PartageAuRetour issue={issue} miens={miens} ici={ici} />
}

const SOUS_TITRE = "Les outils que votre assistant IA (Claude, ChatGPT, Mistral…) peut utiliser pour vous."

export function EcranConnecteurs({ resultat, moi, vue, Lien, ici, consentement }: EcranConnecteursProps) {
  // Une lecture nourrit tout l'écran : son échec se dit une fois, sans « Ajouter », qui a besoin d'elle.
  const lu = resultat.error === undefined ? resultat.data : null
  // « Ajouter un connecteur » : dans l'en-tête quand la liste a des lignes, dans l'état vide sinon, jamais deux fois.
  const ajout = lu && lu.accounts.length > 0 ? <Ajout donnees={lu} moi={moi} ici={ici} /> : undefined
  return (
    <>
      <EnTeteDAdministration courant="connecteurs" titre="Connecteurs" glyphe={Plug} meta={<span data-entete-empile="">{SOUS_TITRE}</span>} actions={ajout} />
      {consentement && <AnnonceDuConsentement consentement={consentement} />}
      {consentement && lu && <Retour donnees={lu} moi={moi} ici={ici} issue={consentement.issue} />}
      {lu ? (
        <div className="flex flex-col gap-6">
          <Liste donnees={lu} moi={moi} vue={vue} ici={ici} />
          <Sieges donnees={lu} moi={moi} />
          <JamaisPartages donnees={lu} />
          <Applications organisation={lu.applicationsDeLOrganisation} privees={lu.applications} formulaires={lu.formulaires} />
          {(lu.personnalises ?? []).length > 0 && <ConnecteursPersonnalises connecteurs={lu.personnalises ?? []} />}
          <Detail donnees={lu} moi={moi} vue={vue} ici={ici} />
        </div>
      ) : (
        <ErreurDeLecture titre="Les connecteurs n'ont pas pu être lus." message={resultat.error ?? ""} href={ici} Lien={Lien} />
      )}
    </>
  )
}

/** L'état de chargement, rendu par le `loading.tsx` de l'hôte (AC12). */
// Trois lignes de connecteur : la tuile, le nom et sa ligne fine, l'état. Largeurs en propriété du squelette : la règle du
// design system, hors couche, l'emporterait sur un utilitaire.
const LIGNES_DU_SQUELETTE = [
  ["34%", "22%", "18%"],
  ["28%", "16%", "22%"],
  ["38%", "20%", "16%"],
]

export function EcranConnecteursChargement() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-6">
      <span className="oto-sr-only">Chargement des connecteurs…</span>
      <Skeleton width="16rem" height="1.75rem" />
      <Island>
        <IslandBody>
          <ul className="flex flex-col gap-4">
            {LIGNES_DU_SQUELETTE.map(([nom, sous, etat], rang) => (
              // Aucune donnée n'existe encore : le rang est l'identité de la ligne, qui ne se réordonne jamais.
              <li key={rang} className="flex items-center gap-3">
                <Skeleton shape="card" width="2.5rem" height="2.5rem" />
                <span className="flex flex-1 flex-col gap-1.5">
                  <Skeleton width={nom} />
                  <Skeleton width={sous} height="0.625rem" />
                </span>
                <Skeleton width={etat} />
              </li>
            ))}
          </ul>
        </IslandBody>
      </Island>
    </div>
  )
}
