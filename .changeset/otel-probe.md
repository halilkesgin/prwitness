---
"prwitness": minor
---

`probes: { otel: true }` counts `sql_queries` from the app's own OpenTelemetry traces, for any language and any database (MySQL, SQLite, MongoDB…). PRWitness runs an OTLP/HTTP receiver per server (protobuf or JSON, gzip or not) and sets the standard `OTEL_*` variables. Postgres with `pg_stat_statements` is still preferred when configured; `env.sqlSource` says which was used. Impact analysis now treats source files in any language (Python, Go, Ruby, templates…) as code, so changing them no longer reports "no app code changed", and recognizes Python, Go and Ruby test files.
