---
"prwitness": patch
---

Fix: removing the coverage map's temporary files could fail the whole run with `ENOTEMPTY`, because a stopped server was still writing coverage as it exited. PRWitness now retries the removal, and a leftover temporary directory never fails the run.
