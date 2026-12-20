---
"prwitness": minor
---

Authorship in reports: run records get a `provenance` field, and the Markdown report gets an **Authorship** line. It shows how many commits AI wrote and which agents, read from commit trailers (`Co-authored-by` and similar) and Git AI notes (`refs/notes/ai`, with added-line counts when every commit has a note). Agent Trace isn't read, because its spec defines no storage location. Authorship never changes the result.
