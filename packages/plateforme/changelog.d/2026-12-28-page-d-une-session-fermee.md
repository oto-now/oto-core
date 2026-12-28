### Hosts
- Server: a `session_login` connector can declare `closedPage`, a fixed text that tells the page of a closed session within its first 300 bytes; another HTML page is then read as the document, and a `.txt` may be announced as `text/html` (it is still kept and served as `text/plain`).
- Server: a refusal of a function whose output is the body of the answer can declare `body: { text }`: when the whole body is that text, the call answers the named refusal and keeps no file.
