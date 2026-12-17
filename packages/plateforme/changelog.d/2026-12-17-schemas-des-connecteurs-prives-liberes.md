### Hosts
- Server: checking or serving a private connector no longer leaves its compiled input schemas in memory for the life of the process (about 10 KiB per function each time), and the kept token-exchange findings past their expiry are dropped.
