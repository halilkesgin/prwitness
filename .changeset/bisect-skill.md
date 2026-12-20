---
"prwitness": minor
---

`prwitness-bisect` skill: finds the commit that introduced a runtime regression. The agent confirms the finding on the bad ref, binary-searches the commits in between with `prwitness verify --flows <flow>` against the original good ref, so its build is reused, skips commits that can't be built, and reports the commit with its measured change. `init` installs it with the other skills.
