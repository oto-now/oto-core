### Hosts
- CLI: `oto-platform migrations check` reads a migration file in CRLF line endings (a Windows checkout with `core.autocrlf`) as in LF: its `-- retrait:` mentions are read again, where the check used to miss them and report the operations they cover (`set-not-null`, `drop-column`…). Nothing changes for a file in LF.
