"use client"

// L'inscription d'une organisation (E12-S01, ADR-023) : l'îlot que la page de l'hôte monte dans
// `EcranDAuthentification`, sous sa `CoquilleOto`, pour une personne connectée qui n'appartient à aucune organisation.
// Un seul champ, le nom : l'adresse (slug) et le préfixe des outils s'en déduisent sans champ à l'écran, et ne
// redeviennent saisissables que s'il le faut. Pris, ils cèdent la place à la variante libre que le serveur a essayée
// (`atelier-nord-2`), sans rien demander ; sans variante, ou pour une valeur saisie à la main, seul le champ en cause
// revient. Un nom dont on ne tire rien de valide rend les deux. Le nom
// se juge à la sortie de son champ ou à Entrée, jamais pendant la frappe : un nom en cours donne une adresse trop
// courte, et les champs clignoteraient. L'adresse
// que l'hôte donnera se lit sous le champ au fil de la frappe : après une pause, l'aperçu de `POST /api/platform/signup`
// (sans `confirm`, rien n'est écrit) la rend, ou dit qu'elle est prise ; un seul bouton, « Créer l'organisation », envoie
// la confirmation, puis la personne part à l'adresse de sa nouvelle organisation dès que celle-ci répond
// (`DepartVersLOrganisation`). Les champs se contrôlent sur le schéma de l'API
// (`signupSchema`). Sans lui, l'hôte recréerait le formulaire et ses règles.
import { useLayoutEffect, useRef, useState, type FormEvent } from "react"
import { signupSchema, type SignupInput } from "../../schemas"
import { signupConflictSchema, type SignupConflict } from "../../schemas/admin"
import { appelerPlateforme, type ErreurPlateforme } from "../api/client"
import { messageDErreur } from "../api/messages"
import { IlotDAuthentification } from "../authentification/ilot-d-authentification"
import { LIEN } from "../components/classes"
import { useFocusRendu } from "../components/focus-rendu"
import { RepliDiscret } from "../components/repli-discret"
import { Checkbox } from "../ds/react/checkbox"
import { Field, Input } from "../ds/react/forms"
import { Button } from "../ds/react/primitives"
import { dansCombien } from "../format/dates"
import { DepartVersLOrganisation } from "./depart-vers-l-organisation"

/** Ce que rend la route : l'aperçu (adresses), ou l'organisation créée et ses adresses. */
type Apercu = { created: false; addresses: { hosts: string[] } }
type Creee = { created: true; hosts: string[] }

const MESSAGES = {
  invalid_arguments: "Vérifiez le nom, l'adresse et le préfixe.",
} as const

/** Dit quand le nom ne donne ni adresse ni préfixe valides (nom tout en chiffres, caractères non latins). */
const A_CHOISIR = "Ce nom ne donne pas d'adresse ou de préfixe valide : choisissez-les."

/** Une adresse compte au moins deux caractères (`orgSlugSchema`) : en dessous, c'est le nom qui est trop court. */
const NOM_MIN = 2
const TROP_COURT = `Le nom doit compter au moins ${NOM_MIN} caractères.`

/** L'aperçu de l'adresse part après une courte pause de frappe (`forms-patterns.md § Validation asynchrone`). */
const PAUSE_MS = 400

/** Ce que vaut le nom une fois saisi : trop court, sans adresse ni préfixe à en tirer, ou bon (`null`). */
type Verdict = "court" | "a_choisir" | null

function verdictDuNom(nom: string): Verdict {
  const saisi = nom.trim()
  if (saisi === "") return null
  if (saisi.length < NOM_MIN) return "court"
  const slug = slugPropose(saisi)
  return deduits(slug, prefixePropose(slug)) ? null : "a_choisir"
}

/** L'adresse et le préfixe passent-ils les règles de l'API (`signupSchema`) ? */
function deduits(slug: string, prefixe: string): boolean {
  return signupSchema.shape.org.safeParse(slug).success && signupSchema.shape.prefix.safeParse(prefixe).success
}

/** Le nom réduit en étiquette d'adresse : minuscules sans accents, tirets, 40 caractères, comme `orgSlugSchema`. */
export function slugPropose(nom: string): string {
  return nom
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "")
}

/** Le préfixe des outils tiré de l'adresse : lettres et chiffres, une lettre d'abord, 12 au plus, comme `toolPrefixSchema`. */
export function prefixePropose(slug: string): string {
  const lettres = slug.replace(/[^a-z0-9]/g, "").replace(/^[0-9]+/, "")
  return lettres.slice(0, 12)
}

/** Le champ pris et sa variante ; `null` pour tout autre refus, un interblocage compris : il ne dit rien du nom. */
function conflitDit(erreur: ErreurPlateforme): SignupConflict | null {
  return erreur.code === "conflict" ? (signupConflictSchema.safeParse(erreur.details).data ?? null) : null
}

/** La variante à reprendre : jamais à la place d'une valeur que la personne a saisie. */
function varianteARetenir({ field, suggestion }: SignupConflict, saisis: { org: boolean; prefix: boolean }) {
  return suggestion && !saisis[field] ? suggestion : null
}

/** La phrase d'un conflit nomme le champ pris, l'adresse telle qu'elle serait servie. */
function phraseDuConflit({ field, host }: SignupConflict, prefixe: string, variante: SignupConflict["suggestion"] | null): string {
  if (field === "prefix") return `Le préfixe des outils « ${prefixe} » est déjà pris : ${variante ? `« ${variante.prefix} » est proposé` : "choisissez-en un autre"}.`
  return `${host ? `L'adresse ${host}` : "Cette adresse"} est déjà prise : ${variante ? "une adresse libre est proposée" : "choisissez-en une autre"}.`
}

/** La variante reprise, et ce qu'elle remplace : dit à l'aperçu, rien à l'envoi, dont le refus le dit déjà. */
type Variante = NonNullable<SignupConflict["suggestion"]> & { dit?: { org?: string; prefix?: string } }

/** Ce que l'aperçu remplace : l'adresse, le préfixe des outils, ou les deux, avec la valeur adoptée. */
function varianteDite(saisi: SignupInput, libre: NonNullable<SignupConflict["suggestion"]>, host: string | undefined): Variante {
  const org = libre.org === saisi.org ? undefined : `${host ? `L'adresse ${host}` : "Cette adresse"} est déjà prise.`
  const prefix = libre.prefix === saisi.prefix ? undefined : `Le préfixe des outils « ${saisi.prefix} » est déjà pris : vos outils porteront « ${libre.prefix} ».`
  return { ...libre, dit: { org, prefix } }
}

/** Ce qui est pris et remplacé, puis l'adresse servie ; une valeur reprise à la main ne s'annonce plus. */
function AdresseServie({ variante, saisis, adresse }: { variante: Variante | null; saisis: { org: boolean; prefix: boolean }; adresse: string | null }) {
  return (
    <p aria-live="polite" className="text-sm text-ink">
      {!saisis.org && variante?.dit?.org && <span>{variante.dit.org} </span>}
      {adresse && <span>Votre organisation sera servie à {adresse}.</span>}
      {!saisis.prefix && variante?.dit?.prefix && <span> {variante.dit.prefix}</span>}
    </p>
  )
}

/** La borne des aperçus atteinte : quand réessayer, lu dans le refus. */
function phraseDeLaBorne(details: ErreurPlateforme["details"]): string {
  const attente = details?.retry_after_s
  return `Trop d'essais en peu de temps : réessayez ${typeof attente === "number" ? dansCombien(attente) : "dans un instant"}.`
}

/** Un refus dit en français ; le texte du contrôle d'abus de l'hôte, dans sa langue, tel quel. */
function refusDit(erreur: ErreurPlateforme): string {
  const texteDeLHote = erreur.details?.text
  if (erreur.raison === "signup_refused" && typeof texteDeLHote === "string") return texteDeLHote
  return messageDErreur(erreur, { ...MESSAGES, rate_limited: phraseDeLaBorne(erreur.details) })
}

type ChampProps = { valeur: string; erreur?: string; onSaisie: (valeur: string) => void }

function ChampAdresse({ valeur, erreur, onSaisie, onSortie }: ChampProps & { onSortie: () => void }) {
  return (
    <Field label="Adresse" hint="Lettres minuscules, chiffres et tirets." error={erreur}>
      <Input type="text" autoComplete="off" value={valeur} maxLength={40} onChange={(e) => onSaisie(e.target.value.toLowerCase())} onBlur={onSortie} />
    </Field>
  )
}

/** Le préfixe, terme technique, sous un repli ; ouvert, puisqu'il ne se montre que s'il faut le choisir. */
function ChampPrefixe({ valeur, erreur, onSaisie }: ChampProps) {
  return (
    <RepliDiscret resume="Options avancées" ouvert>
      <Field label="Préfixe des outils" hint="Le nom sous lequel vos assistants IA voient vos outils. Il ne changera plus." error={erreur}>
        <Input type="text" autoComplete="off" value={valeur} maxLength={12} onChange={(e) => onSaisie(e.target.value.toLowerCase())} />
      </Field>
    </RepliDiscret>
  )
}

type CaseDesConditionsProps = { conditions: NonNullable<FormulaireDInscriptionProps["conditions"]>; cochee: boolean; onChange: (cochee: boolean) => void }

/** La case obligatoire des conditions de l'hôte, avec leur lien. */
function CaseDesConditions({ conditions, cochee, onChange }: CaseDesConditionsProps) {
  return (
    <Checkbox
      required
      checked={cochee}
      onChange={(e) => onChange(e.target.checked)}
      label={
        <>
          {"J'accepte les "}
          <a href={conditions.url} target="_blank" rel="noreferrer" className={LIEN}>
            {conditions.libelle}
          </a>
        </>
      }
    />
  )
}

/**
 * `conditions` : les conditions de l'hôte (libellé et adresse) ; posées, une case obligatoire, cochée avant tout envoi,
 * part en `accepted_terms` vers `admit`, qui en garde la preuve. Sans elles, aucune case.
 */
export type FormulaireDInscriptionProps = { conditions?: { libelle: string; url: string } }

export function FormulaireDInscription({ conditions }: FormulaireDInscriptionProps = {}) {
  const [nom, setNom] = useState("")
  const [acceptees, setAcceptees] = useState(false)
  const [slug, setSlug] = useState<string | null>(null)
  const [prefixe, setPrefixe] = useState<string | null>(null)
  const [adresse, setAdresse] = useState<string | null>(null)
  const [erreur, setErreur] = useState<string | null>(null)
  const [envoi, setEnvoi] = useState(false)
  // La variante libre reprise à la place de ce que le nom donne ; elle part avec lui.
  const [variante, setVariante] = useState<Variante | null>(null)
  const [rouvert, setRouvert] = useState<SignupConflict["field"] | null>(null)
  const [verdict, setVerdict] = useState<Verdict>(null)
  // Le champ pris, sans variante : en erreur jusqu'à la prochaine saisie. Vu par l'aperçu pendant que le nom se tape, il
  // ne vient qu'à la sortie du nom.
  const [enCause, setEnCause] = useState<SignupConflict["field"] | null>(null)
  const retenirLeFocus = useFocusRendu(envoi)
  const [creee, setCreee] = useState<string | null>(null)
  const nomActif = useRef(false)
  const minuterie = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // Le rang de la dernière demande : la réponse d'un aperçu dépassé (frappe ou envoi depuis) est ignorée.
  const demande = useRef(0)

  // Tant que la personne ne les touche pas, adresse et préfixe suivent le nom.
  const slugVu = slug ?? variante?.org ?? slugPropose(nom)
  const prefixeVu = prefixe ?? variante?.prefix ?? prefixePropose(slugVu)
  const slugSaisi = slug !== null
  const prefixeSaisi = prefixe !== null
  // Un champ ne se montre que s'il le faut : il est en cause, le nom jugé ne donne rien de valide, ou la personne l'a
  // déjà repris en main (il ne disparaît pas sous la frappe).
  const inexploitable = verdict === "a_choisir"
  const adresseMontree = rouvert === "org" || inexploitable || slugSaisi
  const prefixeMontre = rouvert === "prefix" || inexploitable || prefixeSaisi
  const tropCourt = verdict === "court" && nom.trim().length < NOM_MIN
  const saisie: SignupInput = { name: nom.trim(), org: slugVu, prefix: prefixeVu, ...(conditions ? { accepted_terms: acceptees } : {}) }
  const apercevable = signupSchema.safeParse(saisie).success
  const valide = apercevable && (!conditions || acceptees)
  const cle = JSON.stringify(saisie)

  // L'aperçu : rien n'est écrit. Un conflit se dit, la borne des aperçus aussi ; tout autre refus se tait ici et se dira à l'envoi (le contrôle
  // d'abus de l'hôte peut refuser tant que ses conditions ne sont pas cochées).
  // `useLayoutEffect` : la minuterie est posée avant que le rendu reçoive un clic, donc `envoyer` l'annule toujours. Posée
  // après lui, elle enverrait un aperçu à la suite de la création et ferait ignorer le refus de celle-ci.
  useLayoutEffect(() => {
    if (!apercevable) return
    const rang = ++demande.current
    const saisi: SignupInput = JSON.parse(cle)
    minuterie.current = setTimeout(() => {
      void appelerPlateforme<Apercu | Creee>({ methode: "POST", ressource: "signup", corps: { ...saisi, confirm: false } }).then((reponse) => {
        if (demande.current !== rang) return
        if (reponse.erreur) {
          const conflit = conflitDit(reponse.erreur)
          if (!conflit) return void (reponse.erreur.code === "rate_limited" && setErreur(refusDit(reponse.erreur)))
          const libre = varianteARetenir(conflit, { org: slugSaisi, prefix: prefixeSaisi })
          setAdresse(libre?.host ?? null)
          if (libre) return void setVariante(varianteDite(saisi, libre, conflit.host))
          setErreur(phraseDuConflit(conflit, saisi.prefix, null))
          setEnCause(conflit.field)
          if (!nomActif.current) setRouvert(conflit.field)
          return
        }
        if (!reponse.data.created) setAdresse(reponse.data.addresses.hosts[0] ?? null)
      })
    }, PAUSE_MS)
    return () => {
      clearTimeout(minuterie.current)
      // La saisie a changé : la réponse en route ne vaut plus, sa variante serait celle d'un autre nom.
      demande.current += 1
    }
  }, [cle, apercevable, slugSaisi, prefixeSaisi])

  /** `gardee` : la variante qui reste après ce geste ; aucune, sauf quand seul le préfixe change. */
  function changer(action: () => void, gardee: typeof variante = null) {
    action()
    setVariante(gardee)
    setAdresse(null)
    setErreur(null)
    setEnCause(null)
  }

  function quitterLeNom() {
    nomActif.current = false
    setVerdict(verdictDuNom(nom))
    if (enCause) setRouvert(enCause)
  }

  /** Une adresse valide dont on ne tire aucun préfixe (toute en chiffres) : sans le demander, le bouton resterait bloqué. */
  function quitterLAdresse() {
    if (!prefixeMontre && signupSchema.shape.org.safeParse(slugVu).success && !deduits(slugVu, prefixeVu)) setRouvert("prefix")
  }

  async function envoyer(evenement: FormEvent) {
    evenement.preventDefault()
    if (!valide || envoi) return
    // L'envoi dépasse tout aperçu en attente ou en route.
    clearTimeout(minuterie.current)
    const rang = ++demande.current
    retenirLeFocus()
    setEnvoi(true)
    setErreur(null)
    const reponse = await appelerPlateforme<Apercu | Creee>({ methode: "POST", ressource: "signup", corps: { ...saisie, confirm: true } })
    if (reponse.erreur) {
      setEnvoi(false)
      const conflit = conflitDit(reponse.erreur)
      if (!conflit) return void setErreur(refusDit(reponse.erreur))
      // La saisie a changé pendant l'envoi : le conflit est celui d'une autre, l'aperçu dira la sienne.
      if (demande.current !== rang) return
      const libre = varianteARetenir(conflit, { org: slugSaisi, prefix: prefixeSaisi })
      setAdresse(libre?.host ?? null)
      setErreur(phraseDuConflit(conflit, saisie.prefix, libre))
      if (libre) return void setVariante(libre)
      setEnCause(conflit.field)
      return void setRouvert(conflit.field)
    }
    const hote = reponse.data.created ? reponse.data.hosts[0] : undefined
    if (hote) setCreee(`${window.location.protocol}//${hote}/`)
    else setEnvoi(false)
  }

  if (creee) return <DepartVersLOrganisation adresse={creee} />

  const pied = (
    <Button type="submit" form="inscription" variant="primary" block disabled={!valide || envoi} aria-busy={envoi}>
      {envoi ? "Envoi…" : "Créer l'organisation"}
    </Button>
  )

  return (
    <IlotDAuthentification titre="Créer votre organisation" pied={pied}>
      <form id="inscription" noValidate onSubmit={(evenement) => void envoyer(evenement)} className="flex flex-col gap-3">
        <Field label="Nom de l'organisation">
          <Input
            type="text"
            autoComplete="organization"
            value={nom}
            maxLength={80}
            onChange={(e) => changer(() => setNom(e.target.value))}
            onFocus={() => {
              nomActif.current = true
            }}
            onBlur={quitterLeNom}
            onKeyDown={(e) => {
              if (e.key === "Enter") setVerdict(verdictDuNom(nom))
            }}
          />
        </Field>
        {tropCourt && <p className="text-sm text-ink">{TROP_COURT}</p>}
        {inexploitable && !rouvert && <p className="text-sm text-ink">{A_CHOISIR}</p>}
        {adresseMontree && <ChampAdresse valeur={slugVu} erreur={enCause === "org" ? "Déjà prise." : undefined} onSaisie={(valeur) => changer(() => setSlug(valeur))} onSortie={quitterLAdresse} />}
        {prefixeMontre && <ChampPrefixe valeur={prefixeVu} erreur={enCause === "prefix" ? "Déjà pris." : undefined} onSaisie={(valeur) => changer(() => setPrefixe(valeur), variante)} />}
        {conditions && (
          <CaseDesConditions
            conditions={conditions}
            cochee={acceptees}
            onChange={(cochee) => {
              setAcceptees(cochee)
              setErreur(null)
            }}
          />
        )}
        <AdresseServie variante={variante} saisis={{ org: slugSaisi, prefix: prefixeSaisi }} adresse={adresse} />
        {erreur && (
          <p role="alert" className="text-sm text-ink">
            {erreur}
          </p>
        )}
      </form>
    </IlotDAuthentification>
  )
}
