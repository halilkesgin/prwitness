---
"prwitness": patch
---

`prwitness verify --rounds` now validates its value: a non-number, a fraction, or fewer than 5 rounds stops with `--rounds must be a whole number of at least 5` (exit code 2), matching the `runs.rounds` minimum in config.yaml.
