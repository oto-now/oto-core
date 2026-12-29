// Une paire de clés OpenPGP jetable et l'ouverture d'une archive d'`org export` avec elle, par le `gpg` et le `tar` du
// système, comme le fera son destinataire. Le dossier de clés est neuf et court (la prise de l'agent y vit).
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

// Sous Windows, le `gpg` livré avec Git prend `C:\…` pour un chemin relatif : le dossier temporaire, d'où viennent tous les
// chemins qu'il reçoit, s'y dit depuis le dossier courant.
export const WINDOWS = process.platform === "win32"
if (WINDOWS) process.env.TEMP = path.relative(process.cwd(), os.tmpdir())

export function openpgpKey() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pgp-"))
  const gpg = (...args: string[]) => execFileSync("gpg", ["--homedir", home, "--batch", "--quiet", "--pinentry-mode", "loopback", "--passphrase", "", ...args], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 30 })
  gpg("--quick-gen-key", "essai@example.invalid", "future-default", "default", "never")
  const publicKey = path.join(home, "cle-publique.asc")
  const privateKey = path.join(home, "cle-privee.asc")
  fs.writeFileSync(publicKey, gpg("--armor", "--export"))
  fs.writeFileSync(privateKey, gpg("--armor", "--export-secret-keys"))
  return {
    publicKey,
    privateKey,
    /** Le dossier clair d'une archive, dans un dossier neuf. */
    open(archive: string): string {
      const dir = fs.mkdtempSync(path.join(home, "clair-"))
      execFileSync("tar", ["-x", "-C", dir], { input: gpg("--decrypt", archive), stdio: ["pipe", "ignore", "inherit"] })
      return dir
    },
    close(): void {
      execFileSync("gpgconf", ["--homedir", home, "--kill", "all"])
      fs.rmSync(home, { recursive: true, force: true })
    },
  }
}

/** Chaque fichier d'un dossier, par son chemin, avec ses octets. */
export function filesOf(dir: string): Record<string, Buffer> {
  const names = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
  return Object.fromEntries(names.map((entry) => [path.relative(dir, path.join(entry.parentPath, entry.name)).replaceAll(path.sep, "/"), fs.readFileSync(path.join(entry.parentPath, entry.name))]))
}
