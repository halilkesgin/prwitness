---
"prwitness": minor
---

Risk can weigh how busy the affected pages are. Export page views per path from PostHog, an OpenTelemetry backend or logs to `.prwitness/usage.csv` (or `usage.json`); when the pages a change reaches get at least 20% of all views, the risk tier gains a reason such as "the affected pages get 80% of page views (/events)". PRWitness only reads the file and never calls those services.
