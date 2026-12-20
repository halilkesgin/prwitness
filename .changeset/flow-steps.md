---
"prwitness": minor
---

Flow steps: `before` runs unmeasured browser steps (`goto`, `click`, `fill` + `value`, `press` + `key`, `wait`) ahead of each visit, so pages behind a login or a form can be measured. Cookies are kept and a first visit still gets a cold HTTP cache. Values can come from `${ENV_VAR}`, and a missing variable is a config error with its line. A failing step fails the visit and names the step without printing its value. Pages the steps open count toward impact analysis. `visit: navigate` can leave out `from` when the steps end on the start page. The example app has a login and an `account` flow.
