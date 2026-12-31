### Hosts
- A key is entered for the address it goes to: when a setting changes the scheme, host or port (a server address, a region, an environment), `setAccountSecret` asks for the secret fields again with it (`invalid_arguments`, `details.reason: "key_for_new_address"`, `details.fields`) and writes nothing. Another path, or an identifier after the host, keeps the key.
