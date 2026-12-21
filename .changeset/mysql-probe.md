---
"prwitness": minor
---

`database.kind: mysql` measures apps on MySQL 8+: each version gets its own database, and statements are counted from `performance_schema` (on by default), with MySQL's normalized statement text as evidence. `init` detects MySQL from `mysql2`, `mysql` or a Prisma `mysql` datasource. SQLite is counted through the OpenTelemetry probe. The run record gains `env.database` (for example `mysql 8.4.3`).
