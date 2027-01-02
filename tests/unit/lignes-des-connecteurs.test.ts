import { describe, expect, it } from "vitest"
import type { AccountView, ConnectorAccountForm, OrgConnector } from "@otomata_tech/oto_platform/schemas"
import { etatDuCompte, formulaireDuCompte } from "../../packages/plateforme/ui/admin/connecteurs/etat-du-compte"
import { adresseDeLaVue, comptesAuxPartagesLus, lignesDesConnecteurs, niveauARedemander, partagesVusDuProprietaire, vueDesConnecteurs, type VueDesConnecteurs } from "../../packages/plateforme/ui/admin/connecteurs/lignes-des-connecteurs"
import { ACCOUNT_LEVELS, accountLevelOf, callerOf } from "../../packages/plateforme/server/access-levels"
import { accountRuleFact, ACCOUNTS, identityOf, ORG, TEAMS, teamOf } from "../helpers/reference-org"

// L'état d'un compte et les lignes de la liste de l'écran Connecteurs : fonctions pures, sur des comptes en mémoire.

const MOI = "0b6f1f0e-1c1a-4a8e-9a51-0d7c1a2b3c01"
const PAUL = "0b6f1f0e-1c1a-4a8e-9a51-0d7c1a2b3c02"
const ICI = "/admin/connectors"

const CLE: ConnectorAccountForm = { connector: "crm", label: "Crm Pro", ownerKinds: ["org", "team", "user"], probe: { available: true, balance: false }, fields: [{ name: "api_key", label: "Clé d'API", secret: true }], settings: [] }
const CONSENTEMENT: ConnectorAccountForm = { connector: "microsoft", label: "Microsoft 365", consent: true, ownerKinds: ["user"], probe: { available: false, balance: false }, fields: [], settings: [] }
const RATTACHE: ConnectorAccountForm = { connector: "reseau", label: "Réseau", hosted: { ready: true }, ownerKinds: ["user"], probe: { available: false, balance: false }, fields: [], settings: [] }

let rang = 0
function compte(champs: Partial<AccountView>): AccountView {
  rang += 1
  return { id: `00000000-0000-4000-8000-${String(rang).padStart(12, "0")}`, label: `Compte ${rang}`, connector: "crm", owner: { kind: "org" }, mode: "reel", status: "active", secret: { fields: ["api_key"], updatedAt: "2026-11-02T09:00:00.000Z" }, viewerLevel: "manage", description: null, lastProbe: null, ...champs }
}

const A_MOI: AccountView["owner"] = { kind: "user", userId: MOI, userName: "Léa Bernard" }
const A_PAUL: AccountView["owner"] = { kind: "user", userId: PAUL, userName: "Paul Durand" }

describe("niveauARedemander, the access level a reconnection asks for", () => {
  const A_NIVEAUX: ConnectorAccountForm = { ...CONSENTEMENT, levels: ["read", "full"] }

  it("should ask again for the kept level, full without one, nothing without levels, and leave the choice when the level is no longer offered", () => {
    expect([
      niveauARedemander(compte({ accessLevel: "read" }), A_NIVEAUX),
      niveauARedemander(compte({}), A_NIVEAUX),
      niveauARedemander(compte({ accessLevel: "full" }), CONSENTEMENT),
      niveauARedemander(compte({ accessLevel: "support" }), A_NIVEAUX),
    ]).toEqual(["read", "full", undefined, null])
  })
})

describe("etatDuCompte, an account its private connector no longer serves, or whose OAuth application is not ready", () => {
  const PRIVE_A_CLE: ConnectorAccountForm = { ...CLE, connector: "custom_0a1b2c3d", label: "ERP" }
  const PRIVE: ConnectorAccountForm = { ...CONSENTEMENT, connector: "custom_0a1b2c3d", label: "ERP", application: "ready" }

  it("should say what replaces it, who registers the application, or what to enter again, before what its last test or its row says", () => {
    const sain = { at: "2026-11-03T09:00:00.000Z", healthy: true, code: null, reason: null, balance: null }
    const cas: [string, AccountView, ConnectorAccountForm][] = [
      ["clé d'avant, gérée", compte({ outdated: "mode", lastProbe: sain }), PRIVE],
      ["clé d'avant, lue", compte({ outdated: "mode", viewerLevel: "read" }), PRIVE],
      ["clé d'avant, application absente", compte({ outdated: "mode" }), { ...PRIVE, application: "missing" }],
      ["connecté, application retirée", compte({ owner: A_MOI, lastProbe: sain }), { ...PRIVE, application: "missing" }],
      ["adresse changée, application à ressaisir", compte({ owner: A_MOI, outdated: "origin" }), { ...PRIVE, application: "stale" }],
      ["adresse changée, application ressaisie, à moi", compte({ owner: A_MOI, outdated: "origin" }), PRIVE],
      ["adresse changée, application ressaisie, à un autre", compte({ owner: A_PAUL, outdated: "origin", viewerLevel: "read" }), PRIVE],
      ["consentement d'avant, géré", compte({ owner: A_MOI, outdated: "mode" }), PRIVE_A_CLE],
      ["clé posée pour une autre adresse, gérée", compte({ outdated: "origin", lastProbe: sain }), PRIVE_A_CLE],
      ["clé posée pour une autre adresse, lue", compte({ outdated: "origin", viewerLevel: "read" }), PRIVE_A_CLE],
      ["prêt et à jour", compte({ owner: A_MOI, lastProbe: sain }), PRIVE],
      ["désactivé", compte({ status: "disabled", outdated: "mode" }), PRIVE],
    ]
    expect(cas.map(([nom, un, formulaire]) => {
      const { mot, precision, geste } = etatDuCompte(un, formulaire, MOI)
      return [nom, mot, precision, geste]
    })).toEqual([
      ["clé d'avant, gérée", "À remplacer", "Cet outil se connecte maintenant avec le compte de chacun : connectez le vôtre, puis désactivez celui-ci.", null],
      ["clé d'avant, lue", "À remplacer", "Cet outil se connecte maintenant avec le compte de chacun : connectez le vôtre.", null],
      ["clé d'avant, application absente", "À remplacer", "Cet outil se connecte maintenant avec le compte de chacun : connectez le vôtre, puis désactivez celui-ci.", null],
      ["connecté, application retirée", "Suspendu", "Un administrateur doit d'abord enregistrer l'application OAuth de cet outil.", null],
      ["adresse changée, application à ressaisir", "Suspendu", "Un administrateur doit enregistrer de nouveau l'application OAuth de cet outil.", null],
      ["adresse changée, application ressaisie, à moi", "À reconnecter", "Une adresse de cet outil a changé : la connexion est à refaire.", "reconnecter"],
      ["adresse changée, application ressaisie, à un autre", "À reconnecter", "Demandez à Paul Durand de le reconnecter.", null],
      ["consentement d'avant, géré", "À reconnecter", "Cet outil se connecte maintenant avec une clé.", "remplacer"],
      ["clé posée pour une autre adresse, gérée", "À reconnecter", "Une adresse de cet outil a changé : la clé est à saisir de nouveau.", "remplacer"],
      ["clé posée pour une autre adresse, lue", "À reconnecter", "Demandez à qui le gère de le reconnecter.", null],
      ["prêt et à jour", "Connecté", "Testé le 3 novembre 2026.", null],
      ["désactivé", "Désactivé", null, null],
    ])
    expect(etatDuCompte(compte({ outdated: "mode" }), PRIVE, MOI, { bloquePar: { userId: null, name: null } }).mot).toBe("Bloqué par un administrateur")
  })
})

describe("etatDuCompte, a sign-in whose OAuth application the host does not give", () => {
  const FERME: ConnectorAccountForm = { ...CONSENTEMENT, ready: false }
  const jamais = { fields: [], updatedAt: null }
  const refus = { reason: "credential_rejected", at: "2026-11-05T09:00:00.000Z" } as const
  const dit = (champs: Partial<AccountView>) => {
    const { mot, precision, geste } = etatDuCompte(compte({ connector: "microsoft", ...champs }), FERME, MOI)
    return [mot, precision, geste]
  }
  const INDISPONIBLE = "La connexion à cet outil n'est pas disponible pour le moment."

  it("should offer no gesture on an account to reconnect, its owner's or another's", () => {
    expect(dit({ owner: A_MOI, status: "error" })).toEqual(["À reconnecter", INDISPONIBLE, null])
    expect(dit({ owner: A_MOI, mark: refus })).toEqual(["À reconnecter", INDISPONIBLE, null])
    expect(dit({ owner: A_PAUL, status: "error", viewerLevel: "read" })).toEqual(["À reconnecter", INDISPONIBLE, null])
  })

  it("should offer no gesture on an account never connected, its owner's or another's", () => {
    expect(dit({ owner: A_MOI, secret: jamais })).toEqual(["À terminer", INDISPONIBLE, null])
    expect(dit({ owner: A_PAUL, secret: jamais, viewerLevel: "read" })).toEqual(["À terminer", INDISPONIBLE, null])
  })

  it("should leave as it is an account that has nothing to repair", () => {
    const sain = { at: "2026-11-03T09:00:00.000Z", healthy: true, code: null, reason: null, balance: null }
    expect(dit({ owner: A_MOI, lastProbe: sain })).toEqual(["Connecté", "Testé le 3 novembre 2026.", null])
    expect(dit({ owner: A_MOI })).toEqual(["Non testé", null, null])
  })
})

describe("etatDuCompte", () => {
  it("should say each state in one word, with the gesture that repairs it for whoever may make it, and none for the others", () => {
    const marque = { reason: "credential_rejected", at: "2026-11-05T09:00:00.000Z" } as const
    const cas: [string, AccountView, ConnectorAccountForm | undefined][] = [
      ["sain", compte({}), CLE],
      ["simulé", compte({ connector: "mail", mode: "simule", secret: { fields: [], updatedAt: null } }), undefined],
      ["sans clé, géré", compte({ secret: { fields: [], updatedAt: null } }), CLE],
      ["sans clé, lu", compte({ secret: { fields: [], updatedAt: null }, viewerLevel: "write" }), CLE],
      ["jamais connecté, à moi", compte({ connector: "microsoft", owner: A_MOI, secret: { fields: [], updatedAt: null } }), CONSENTEMENT],
      ["jamais connecté, à un autre", compte({ connector: "microsoft", owner: A_PAUL, secret: { fields: [], updatedAt: null }, viewerLevel: "read" }), CONSENTEMENT],
      ["à reconnecter, à moi", compte({ connector: "microsoft", owner: A_MOI, status: "error" }), CONSENTEMENT],
      ["à reconnecter, à un autre", compte({ connector: "microsoft", owner: A_PAUL, status: "error", viewerLevel: "read" }), CONSENTEMENT],
      ["à reconnecter, rattaché", compte({ connector: "reseau", owner: A_MOI, status: "error" }), RATTACHE],
      ["à reconnecter, rattaché sans port", compte({ connector: "reseau", owner: A_MOI, status: "error" }), { ...RATTACHE, hosted: { ready: false } }],
      ["à reconnecter, à clé, géré", compte({ status: "error" }), CLE],
      ["à reconnecter, à clé, lu", compte({ status: "error", viewerLevel: "read" }), CLE],
      ["clé refusée, géré", compte({ mark: marque }), CLE],
      ["clé refusée, lu", compte({ mark: marque, viewerLevel: "sensitive" }), CLE],
      ["refusé, à consentement", compte({ connector: "microsoft", owner: A_MOI, mark: marque }), CONSENTEMENT],
      ["refusé puis reconnecté", compte({ connector: "microsoft", owner: A_MOI, mark: marque, secret: { fields: [], updatedAt: "2026-11-05T09:00:01.000Z" } }), CONSENTEMENT],
      ["clé refusée puis remplacée", compte({ mark: marque, secret: { fields: ["api_key"], updatedAt: "2026-11-05T09:00:01.000Z" } }), CLE],
      ["clé refusée à l'instant de sa saisie", compte({ mark: marque, secret: { fields: ["api_key"], updatedAt: marque.at } }), CLE],
      ["crédits épuisés", compte({ mark: { reason: "quota_exhausted", at: "2026-11-05T09:00:00.000Z" } }), CLE],
      ["testé, sain, avec un solde", compte({ lastProbe: { at: "2026-11-03T09:00:00.000Z", healthy: true, code: null, reason: null, balance: { value: 1200, unit: "crédits", min: 10 } } }), CLE],
      ["testé, en échec", compte({ lastProbe: { at: "2026-11-03T09:00:00.000Z", healthy: false, code: "unreachable", reason: "Crm is unreachable.", balance: null } }), CLE],
      ["refusé, puis testé", compte({ mark: marque, lastProbe: { at: "2026-11-05T09:00:00.000Z", healthy: false, code: "credential_rejected", reason: "Crm refused the key.", balance: null } }), CLE],
      ["réel sans formulaire, sans clé", compte({ connector: "interne", secret: { fields: [], updatedAt: null } }), undefined],
      ["désactivé", compte({ status: "disabled", mark: marque }), CLE],
    ]
    const lus = cas.map(([nom, un, formulaire]) => {
      const { mot, precision, geste, demandeUnGeste } = etatDuCompte(un, formulaire, MOI)
      return [nom, mot, precision, geste, demandeUnGeste]
    })
    expect(lus).toEqual([
      ["sain", "Non testé", null, null, false],
      ["simulé", "Non testé", "Connecteur simulé : rien ne sort du serveur.", null, false],
      ["sans clé, géré", "À terminer", "Aucune clé saisie.", "saisir", true],
      ["sans clé, lu", "À terminer", "Aucune clé saisie.", null, true],
      ["jamais connecté, à moi", "À terminer", "Pas encore connecté au service.", "connecter", true],
      ["jamais connecté, à un autre", "À terminer", "Pas encore connecté au service.", null, true],
      ["à reconnecter, à moi", "À reconnecter", "La connexion au service est à refaire.", "reconnecter", true],
      ["à reconnecter, à un autre", "À reconnecter", "Demandez à Paul Durand de le reconnecter.", null, true],
      ["à reconnecter, rattaché", "À reconnecter", "La connexion au service est à refaire.", "reconnecter", true],
      ["à reconnecter, rattaché sans port", "À reconnecter", "La connexion au service est à refaire.", null, true],
      ["à reconnecter, à clé, géré", "À reconnecter", "La connexion au service est à refaire.", "remplacer", true],
      ["à reconnecter, à clé, lu", "À reconnecter", "Demandez à qui le gère de le reconnecter.", null, true],
      ["clé refusée, géré", "Clé refusée", "Refusée par le service le 5 novembre 2026.", "remplacer", true],
      ["clé refusée, lu", "Clé refusée", "Refusée par le service le 5 novembre 2026.", null, true],
      ["refusé, à consentement", "À reconnecter", "La connexion au service est à refaire.", "reconnecter", true],
      ["refusé puis reconnecté", "Non testé", null, null, false],
      ["clé refusée puis remplacée", "Non testé", null, null, false],
      ["clé refusée à l'instant de sa saisie", "Clé refusée", "Refusée par le service le 5 novembre 2026.", "remplacer", true],
      ["crédits épuisés", "Crédits épuisés", "Depuis le 5 novembre 2026. La clé reste bonne.", null, true],
      ["testé, sain, avec un solde", "Connecté", "Testé le 3 novembre 2026. Solde : 1\u202f200 crédits.", null, false],
      ["testé, en échec", "Test en échec", "Le service est injoignable. Testé le 3 novembre 2026.", null, true],
      ["refusé, puis testé", "Clé refusée", "Refusée par le service le 5 novembre 2026.", "remplacer", true],
      ["réel sans formulaire, sans clé", "Non testé", null, null, false],
      ["désactivé", "Désactivé", null, null, false],
    ])
  })

  it("should say an account whose tool an administrator blocked, by whom, without a gesture, even in error; a disabled one stays disabled", () => {
    const parClaire = { userId: "0b6f1f0e-1c1a-4a8e-9a51-0d7c1a2b3c09", name: "Claire Morel" }
    const lus = [
      etatDuCompte(compte({ owner: A_MOI, status: "error" }), CLE, MOI, { bloquePar: parClaire }),
      etatDuCompte(compte({ owner: A_MOI }), CLE, MOI, { bloquePar: { userId: MOI, name: "Léa Bernard" } }),
      etatDuCompte(compte({}), CLE, MOI, { bloquePar: { userId: null, name: null } }),
      etatDuCompte(compte({ status: "disabled" }), CLE, MOI, { bloquePar: parClaire }),
    ].map(({ code, mot, precision, geste }) => [code, mot, precision, geste])
    expect(lus).toEqual([
      ["bloque", "Bloqué par un administrateur", "Par Claire Morel. Plus aucun assistant ne s'en sert ; rien n'est effacé.", null],
      ["bloque", "Bloqué par un administrateur", "Par vous. Plus aucun assistant ne s'en sert ; rien n'est effacé.", null],
      ["bloque", "Bloqué par un administrateur", "Par un administrateur. Plus aucun assistant ne s'en sert ; rien n'est effacé.", null],
      ["desactive", "Désactivé", null, null],
    ])
  })

  it("should say an account without access of a tool that now connects in several ways is to replace, without a gesture, after disabled and blocked, before any other state", () => {
    const lus = [
      etatDuCompte(compte({ status: "error", mark: { reason: "credential_rejected", at: "2026-11-05T09:00:00.000Z" } }), undefined, MOI, { sansSonAcces: true }),
      etatDuCompte(compte({ owner: A_PAUL, viewerLevel: "read" }), undefined, MOI, { sansSonAcces: true }),
      etatDuCompte(compte({ viewerLevel: "write" }), undefined, MOI, { sansSonAcces: true }),
      etatDuCompte(compte({}), undefined, MOI, { bloquePar: { userId: null, name: null }, sansSonAcces: true }),
      etatDuCompte(compte({ status: "disabled" }), undefined, MOI, { sansSonAcces: true }),
    ].map(({ code, precision, point, geste, demandeUnGeste }) => [code, precision, point, geste, demandeUnGeste])
    expect(lus).toEqual([
      ["a_remplacer", "Cet outil se connecte maintenant de plusieurs façons : ajoutez-en un nouveau, puis désactivez celui-ci.", "failed", null, true],
      ["a_remplacer", "Cet outil se connecte maintenant de plusieurs façons : demandez à Paul Durand d'en ajouter un nouveau.", "failed", null, true],
      ["a_remplacer", "Cet outil se connecte maintenant de plusieurs façons : demandez à qui le gère d'en ajouter un nouveau.", "failed", null, true],
      ["bloque", "Par un administrateur. Plus aucun assistant ne s'en sert ; rien n'est effacé.", "paused", null, false],
      ["desactive", null, "paused", null, false],
    ])
  })
})

describe("lignesDesConnecteurs", () => {
  const prive = compte({ label: "Écritures", owner: A_MOI })
  const partage = compte({ label: "Banque", owner: A_MOI })
  const dePaul = compte({ label: "Agenda de Paul", owner: A_PAUL, viewerLevel: "read" })
  const dEquipe = compte({ label: "Zoho Ventes", owner: { kind: "team", teamName: "Ventes" }, viewerLevel: "write" })
  const dOrganisation = compte({ label: "Annuaire", owner: { kind: "org" }, viewerLevel: "sensitive" })
  const aTerminer = compte({ label: "Zèbre", owner: { kind: "org" }, secret: { fields: [], updatedAt: null } })
  const desactive = compte({ label: "Ancien", owner: A_MOI, status: "disabled" })
  // Écrits hors de l'ordre attendu : le tri, pas la lecture, range la liste.
  const comptes = [dOrganisation, desactive, aTerminer, prive, dEquipe, partage, dePaul]
  const partages = {
    [partage.id]: {
      general: { id: "r0", level: "read" as const },
      rules: [
        { id: "r1", subject: { kind: "team" as const, id: "t1", name: "Finance" }, level: "read" as const },
        { id: "r2", subject: { kind: "user" as const, id: PAUL, name: "Paul Durand" }, level: "write" as const },
      ],
    },
    [prive.id]: { general: null, rules: [] },
  }
  // Seul « crm » a un logo (déclaré, ou le favicon de son domaine) : ses lignes portent l'adresse de son logo.
  const CRM: OrgConnector = { connector: "crm", label: "Crm Pro", hasLogo: true, state: "active", activatedAt: null, activatedBy: null, functions: [], closedBy: null, accountModes: ["reel"] }
  const MICROSOFT: OrgConnector = { connector: "microsoft", label: "Microsoft 365", state: "active", activatedAt: null, activatedBy: null, functions: [], closedBy: null, accountModes: ["reel"] }
  const sources = { comptes, connecteurs: [CRM, MICROSOFT], formulaires: [CLE], partages, moi: MOI, ici: ICI }
  const vue = (champs: Partial<VueDesConnecteurs> = {}): VueDesConnecteurs => ({ filtre: "all", q: "", compte: null, ...champs })
  const libelles = (une: VueDesConnecteurs) => lignesDesConnecteurs(sources, une).lignes.map((ligne) => ligne.libelle)

  it("should give the lines of a connector that has a logo the address of its logo, and none to the others", () => {
    const comptesDeDeuxOutils = [compte({ label: "Banque" }), compte({ label: "Agenda", connector: "microsoft" })]
    const lignes = lignesDesConnecteurs({ ...sources, comptes: comptesDeDeuxOutils }, vue()).lignes
    expect(lignes.map((ligne) => [ligne.libelle, ligne.logo])).toEqual([
      ["Agenda", null],
      ["Banque", "/api/platform/connectors/crm/logo"],
    ])
  })

  it("should put first the accounts waiting for a gesture, then the others by label, the disabled ones and those of a blocked tool last", () => {
    expect(libelles(vue())).toEqual(["Zèbre", "Agenda de Paul", "Annuaire", "Banque", "Écritures", "Zoho Ventes", "Ancien"])
    // L'outil de « Agenda de Paul » bloqué : la ligne part en dernier, avec les désactivées, et se grise.
    const bloque = { ...MICROSOFT, state: "inactive" as const, closedBy: { userId: PAUL, name: "Paul Durand" } }
    const agenda = compte({ label: "Agenda", connector: "microsoft", owner: A_MOI })
    const lignes = lignesDesConnecteurs({ ...sources, comptes: [...comptes, agenda], connecteurs: [CRM, bloque] }, vue()).lignes
    expect(lignes.map((ligne) => [ligne.libelle, ligne.desactive])).toEqual([
      ["Zèbre", false],
      ["Agenda de Paul", false],
      ["Annuaire", false],
      ["Banque", false],
      ["Écritures", false],
      ["Zoho Ventes", false],
      ["Agenda", true],
      ["Ancien", true],
    ])
  })

  it("should keep the person's own accounts under « À moi », every other under « Partagés avec moi », and count each filter before the search", () => {
    expect(libelles(vue({ filtre: "mine" }))).toEqual(["Banque", "Écritures", "Ancien"])
    expect(libelles(vue({ filtre: "shared" }))).toEqual(["Zèbre", "Agenda de Paul", "Annuaire", "Zoho Ventes"])
    expect(lignesDesConnecteurs(sources, vue({ filtre: "mine", q: "banque" })).comptes).toEqual({ tous: 7, moi: 3, partages: 4 })
  })

  it("should search the label and the readable name of the tool, without case nor accent", () => {
    expect(libelles(vue({ q: "ecrit" }))).toEqual(["Écritures"])
    expect(libelles(vue({ q: "ZÈBRE" }))).toEqual(["Zèbre"])
    expect(libelles(vue({ q: "crm pro" }))).toHaveLength(7)
    expect(libelles(vue({ q: "introuvable" }))).toEqual([])
  })

  it("should say who has access: private, the first subject then the count, who shares it, the team or the whole organisation, with the person's level", () => {
    const acces = Object.fromEntries(lignesDesConnecteurs(sources, vue()).lignes.map((ligne) => [ligne.libelle, [ligne.acces, ligne.niveau]]))
    expect(acces).toEqual({
      Écritures: ["Privé", "Non partagé"],
      Banque: ["Toute l'organisation +2", "Partagé par vous"],
      Ancien: ["Privé", "Non partagé"],
      "Agenda de Paul": ["Partagé par Paul Durand", "Lire"],
      "Zoho Ventes": ["Équipe Ventes", "Lire et modifier"],
      Annuaire: ["Toute l'organisation", "Tout, avec accord"],
      Zèbre: ["Toute l'organisation", "Gestion"],
    })
  })

  it("should give a line the readable name of its tool, one gesture at most, and the address that opens its detail with the view kept", () => {
    const [premiere, ...autres] = lignesDesConnecteurs(sources, vue({ filtre: "shared", q: "z" })).lignes
    expect(premiere).toMatchObject({ libelle: "Zèbre", outil: "Crm Pro", geste: { genre: "detail", libelle: "Saisir la clé" }, ouverture: `${ICI}?filter=shared&q=z&connector=${aTerminer.id}` })
    expect(autres.map((ligne) => ligne.geste)).toEqual([null])
  })
})

describe("vueDesConnecteurs", () => {
  it("should read the filter, the search and the open account from the query, and fall back on an unknown value", () => {
    expect(vueDesConnecteurs({ filter: "mine", q: "  crm ", connector: "abc" })).toEqual({ filtre: "mine", q: "crm", compte: "abc" })
    expect(vueDesConnecteurs({ filter: "autre", q: ["a", "b"] })).toEqual({ filtre: "all", q: "", compte: null })
    expect(adresseDeLaVue(ICI, { filtre: "all", q: "", compte: null })).toBe(ICI)
  })

  it("should read the shares of the person's own accounts and of the open account they manage, never of another", () => {
    const mien = compte({ owner: A_MOI })
    const gere = compte({ owner: { kind: "org" } })
    const lu = compte({ owner: A_PAUL, viewerLevel: "read" })
    const ids = (ouvert: string | null) => comptesAuxPartagesLus([mien, gere, lu], MOI, ouvert).map((un) => un.id)
    expect(ids(null)).toEqual([mien.id])
    expect(ids(gere.id)).toEqual([mien.id, gere.id])
    expect(ids(lu.id)).toEqual([mien.id])
    // Un compte jamais partagé : ses règles, sans effet, ne se lisent pas.
    expect(comptesAuxPartagesLus([{ ...mien, neverShared: true }], MOI, mien.id)).toEqual([])
  })
})

describe("formulaireDuCompte et lignes d'un connecteur à plusieurs accès", () => {
  const CLE_DE_SERVICE: ConnectorAccountForm = { ...CLE, connector: "console", label: "Search Console", access: { name: "service_account", label: "Compte de service" } }
  const CONNEXION: ConnectorAccountForm = { ...CONSENTEMENT, connector: "console", label: "Search Console", access: { name: "google_account", label: "Compte Google" } }
  const formulaires = [CLE, CLE_DE_SERVICE, CONNEXION]

  it("should take the form of the access the account retains, and the single form of a connector with one access", () => {
    expect([
      formulaireDuCompte(formulaires, { connector: "console", access: "google_account" }),
      formulaireDuCompte(formulaires, { connector: "console", access: "service_account" }),
      formulaireDuCompte(formulaires, { connector: "console" }),
      formulaireDuCompte(formulaires, { connector: "crm" }),
    ]).toEqual([CONNEXION, CLE_DE_SERVICE, undefined, CLE])
  })

  it("should say after the tool the way of each account, put first an account without access to replace, and say nothing more for a tool with one way", () => {
    const comptes = [
      compte({ label: "Console A", connector: "console", access: "service_account" }),
      compte({ label: "Console B", connector: "console", access: "google_account", owner: A_MOI, lastProbe: { at: "2026-11-03T09:00:00.000Z", healthy: true, code: null, reason: null, balance: null } }),
      compte({ label: "Console C", connector: "console", lastProbe: { at: "2026-11-03T09:00:00.000Z", healthy: true, code: null, reason: null, balance: null } }),
      compte({ label: "Banque" }),
    ]
    const { lignes } = lignesDesConnecteurs({ comptes, connecteurs: [], formulaires, partages: {}, moi: MOI, ici: ICI }, { filtre: "all", q: "", compte: null })
    expect(lignes.map((ligne) => [ligne.libelle, ligne.outil, ligne.facon, ligne.etat.mot, ligne.geste])).toEqual([
      ["Console C", "Search Console", null, "À remplacer", null],
      ["Banque", "Crm Pro", null, "Non testé", null],
      ["Console A", "Search Console", "clé", "Non testé", null],
      ["Console B", "Search Console", "connexion au service", "Connecté", null],
    ])
  })

  it("should reconnect a person's account by the access it retains", () => {
    const aReconnecter = compte({ connector: "console", access: "google_account", owner: A_MOI, status: "error" })
    const [ligne] = lignesDesConnecteurs({ comptes: [aReconnecter], connecteurs: [], formulaires, partages: {}, moi: MOI, ici: ICI }, { filtre: "all", q: "", compte: null }).lignes
    expect(ligne.geste).toEqual({ genre: "connexion", libelle: "Reconnecter", ressource: "connector-consent", connecteur: "console", acces: "google_account" })
  })
})

describe("partagesVusDuProprietaire, for a member of two teams", () => {
  // Le compte de l'équipe Ventes, partagé en « Lire » à Support ; Léa est membre des deux. La ligne de l'équipe
  // propriétaire dit le niveau de ses membres : le moteur (`accountLevelOf`) doit le lui servir.
  const lea = callerOf(identityOf("lea", { teams: [teamOf("ventes", "lea"), teamOf("support", "lea")] }))
  const DE_VENTES: AccountView["owner"] = { kind: "team", teamId: TEAMS.ventes.id, teamName: TEAMS.ventes.name }
  const regle = (team: "ventes" | "support", level: "read" | "sensitive") => ({
    fait: accountRuleFact({ account: "ventes", team, level }),
    vue: { id: `regle:${team}`, subject: { kind: "team" as const, id: TEAMS[team].id, name: TEAMS[team].name }, level },
  })
  const niveaux = (regles: ReturnType<typeof regle>[]) => ({
    effectif: accountLevelOf(lea, { account: { id: ACCOUNTS.ventes.id, orgId: ORG.id, connector: "mail", owner: ACCOUNTS.ventes.owner }, rules: regles.map(({ fait }) => fait) }),
    ligne: partagesVusDuProprietaire(DE_VENTES, { general: null, rules: regles.map(({ vue }) => vue) }).proprietaire?.niveau,
  })

  it("should serve her the level said on the owner team's line, the rule of the owner team kept at its default", () => {
    const aSupport = regle("support", "read")
    // La règle de Ventes à son défaut, que la fiche d'ajout pose toujours et que le retour au défaut réécrit.
    expect(niveaux([regle("ventes", "sensitive"), aSupport])).toEqual({ effectif: ACCOUNT_LEVELS.sensitive, ligne: "sensitive" })
    // Sans elle, les règles précises décident et le défaut n'est plus lu : Léa n'aurait que « Lire ».
    expect(niveaux([aSupport]).effectif).toBe(ACCOUNT_LEVELS.read)
  })
})
