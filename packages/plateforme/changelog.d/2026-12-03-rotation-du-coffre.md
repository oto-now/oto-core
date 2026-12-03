### Hosts
- Vault: `PLATFORM_VAULT_KEY_PREVIOUS`, the previous vault key, decrypts what it sealed during a rotation; everything is sealed and signed under `PLATFORM_VAULT_KEY` only.
- CLI: `oto-platform accounts reseal [--yes]` reseals under the current key the account secrets and tokens and the job arguments and outcomes still under the previous key; without `--yes` it writes nothing.
- CLI: `accounts reseal` prints how many values it resealed, found under the current key or left; a left value (no key opens it, or a v1 secret under the previous key, to set again) is named by its row and exits 1.
- CLI: `accounts secret` opens the secret in place with the previous key as well, and seals under the current key.
- Rotation: set the new key and the old one in `PLATFORM_VAULT_KEY_PREVIOUS`, deploy, run `accounts reseal --yes`, then remove `PLATFORM_VAULT_KEY_PREVIOUS` once `accounts reseal` has nothing left.
- Rotation: confirmation tokens (one hour) and a pending consent are signed by the current key and are simply issued again after the switch.
