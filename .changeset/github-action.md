---
"prwitness": minor
---

GitHub Action (`uses: halilkesgin/prwitness@main`) that runs `prwitness verify` on a pull request and comments the Markdown report, updated in place on later pushes. A run that could not complete is commented with its error. Inputs for the version, base, head, intent, extra arguments and working directory. Outputs `result` and `report`.
