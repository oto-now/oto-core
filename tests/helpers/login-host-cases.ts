// Les cas communs de l'hôte d'un réglage `url` (`@otomata_tech/connectors/setting-host-cases`), sous la forme que lisent
// les essais. Joués contre la règle du paquet et contre la contrainte de la base ; l'adresse
// vide n'y est pas : le schéma du service la refuse avant la règle de l'hôte, ce qu'un essai à part vérifie.
import { settingHostCases } from "@otomata_tech/connectors/setting-host-cases"

export const ACCEPTED_ADDRESSES = settingHostCases.accepted.map(({ value }) => value)

export const REFUSED_ADDRESSES: Record<string, string> = Object.fromEntries(settingHostCases.refused.filter(({ value }) => value !== "").map(({ name, value }) => [name, value]))
