### Hosts
- Server: the spreadsheet reader keeps its 256 MB heap when Node runs with `--max-old-space-size` (`NODE_OPTIONS` included); your setting is put back as soon as its worker has started.
- Server: a failed file reader is logged as `file <id>, format <extension>, cause <code>`, and a storage failure by a code, without file name, part name or error message; a log filter on the former text must change.
