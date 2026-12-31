// Les cas communs de l'hôte d'un réglage `url` : ceux de `connectors/_cases/setting_host.yaml` (dépôt `connectors`), recopiés
// tant que la version épinglée ne les exporte pas. Joués contre la règle du paquet et contre la contrainte de la base.
export const ACCEPTED_ADDRESSES = [
  "https://acme.my.salesforce.com",
  "https://acme-group-2.my.salesforce.com",
  "https://acme--dev.sandbox.my.salesforce.com",
  ...["develop", "scratch", "demo", "patch", "free", "trailblaze"].map((partition) => `https://acme.${partition}.my.salesforce.com`),
]

export const REFUSED_ADDRESSES: Record<string, string> = {
  "the common login host": "https://login.salesforce.com",
  "the common sandbox login host": "https://test.salesforce.com",
  "another host of the vendor": "https://help.salesforce.com",
  "the bare suffix": "https://my.salesforce.com",
  "the suffix continued": "https://x.my.salesforce.com.exemple.fr",
  "the suffix glued": "https://acme.notmy.salesforce.com",
  "an unknown partition": "https://acme.other.my.salesforce.com",
  "two partitions": "https://acme.demo.sandbox.my.salesforce.com",
  "another top domain": "https://acme.my.salesforce.mil",
  "a port": "https://acme.my.salesforce.com:8443",
  "an account": "https://person@acme.my.salesforce.com",
  "an account that looks like the host": "https://acme.my.salesforce.com@example.com",
  uppercase: "https://Acme.my.salesforce.com",
  "non ASCII": "https://acmé.my.salesforce.com",
  "a trailing dot": "https://acme.my.salesforce.com.",
  "a trailing slash": "https://acme.my.salesforce.com/",
  "a path": "https://acme.my.salesforce.com/services",
  "a query": "https://acme.my.salesforce.com?a=b",
  "a fragment": "https://acme.my.salesforce.com#a",
  "a line break": "https://acme.my.salesforce.com\n",
  "a leading hyphen": "https://-acme.my.salesforce.com",
  "http": "http://acme.my.salesforce.com",
  "no scheme": "acme.my.salesforce.com",
  "a name of 64 characters": `https://${"a".repeat(64)}.my.salesforce.com`,
}
