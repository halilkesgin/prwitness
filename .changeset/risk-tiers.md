---
"prwitness": minor
---

Risk tiers: run records get a `risk` field (`low`, `medium` or `high`, with one sentence per reason), and the Markdown report gets a **Risk** line. The rules read the last 1,000 commits before the base: a changed source file changes often, took part in a revert or hotfix, or usually changes with a file that is missing from this change, or AI wrote at least 80% of the change. Only source files count, in any language. Risk is context and never changes the result.
