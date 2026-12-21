---
"prwitness": minor
---

`visit: api` measures an HTTP endpoint without a browser: one request on a new connection, timed to headers (`ttfb_ms`) and to the end of the body (`ready_ms`), with SQL counted as for pages. `method`, `headers` and `body` set the request, with `${ENV}` values for secrets. It works for servers in any language. A run of only API flows never starts Chromium, and Next.js `route.ts` handlers are found by impact analysis.
