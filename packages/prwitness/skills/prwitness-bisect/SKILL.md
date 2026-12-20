---
name: prwitness-bisect
description: Find the commit that introduced a runtime regression, such as a page that got slower, more SQL queries, new requests or new errors. Binary-searches the commits between a good and a bad version and measures each candidate with PRWitness. Use when a PRWitness finding spans several commits, or when asked "when did this get slower?" or "which commit broke this?".
---

# Find the commit behind a regression

You need a **finding to chase** (a flow, a metric and a direction, such as `events sql_queries` increased), a **good** ref where it's absent, and a **bad** ref where it's present. Usually the good ref is the base of a failed `prwitness verify`, the bad ref is its head, and the finding comes from `npx prwitness show <ID>`.

1. **Confirm the endpoints once.** Run the check below with the bad ref as the candidate. If the finding doesn't reproduce, stop and tell the user. A regression that doesn't reproduce can't be bisected.
2. **List the candidates**, oldest first:

   ```bash
   git rev-list --reverse --first-parent <good>..<bad>
   ```

   For a single commit, that commit is the answer.
3. **Binary-search.** Take the middle candidate and run the check. Present: the regression is at or before it, so it becomes the new bad. Absent: it's after it, so it becomes the new good. Repeat until good and bad are adjacent. The answer is the bad one. This takes about log₂(n) checks, roughly 1–2 minutes each.
4. **The check.** Always measure against the original good ref, so the base build is reused:

   ```bash
   npx prwitness verify --base <good> --head <candidate> --flows <flow> --rounds 10 --format agent
   ```

   - **Present:** exit code 1, and a `⚠` or `❌` line for the same flow and metric moving in the same direction. A smaller size counts too.
   - **Absent:** exit code 0, or findings only about other metrics.
   - **Untestable:** exit code 2 (the build failed, for example). Try a neighbouring candidate instead and say which commits were skipped. Never count an untestable commit as good or bad.
5. **Report.** Give the commit (`git show --stat <sha>`), the measured change from the check that found it, and any skipped commits. If the change spreads over several commits, each adding part of it, say so rather than naming just one.

## Rules

- Don't check out, reset or rebase the user's branch. `verify` builds each candidate in its own worktree.
- Use the same `--rounds` for every check, and don't lower it below 10 to go faster. Too few rounds turn noise into wrong answers.
- Don't fix the regression as part of the bisect. Report the commit first; fixing it is a separate step (use the `prwitness-verify` skill).
