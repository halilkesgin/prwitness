---
"prwitness": minor
---

`.prwitness/policy.yaml` sets how much evidence to measure per risk tier: `rounds` and `all_flows` for `low`, `medium` and `high`. Riskier changes get more rounds or every flow instead of only the ones impact analysis picks. Command-line flags still win, mistakes are reported with `file:line`, and the report's Risk line says what the policy added.
