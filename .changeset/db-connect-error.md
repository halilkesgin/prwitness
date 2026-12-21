---
"prwitness": patch
---

When Postgres isn't reachable, `verify` stops before installing and building, and says which server and setting it tried (`could not connect to Postgres at localhost:54329 (database.admin_url in .prwitness/config.yaml): … Is it running?`). Errors with an empty message no longer print as a bare `prwitness:`.
