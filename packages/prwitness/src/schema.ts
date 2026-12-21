import { z } from "zod";
import { METRICS } from "./config.js";

// The run record is the contract other tools read (.prwitness/runs/*.json, `report --format json`).
// The TypeScript types are inferred from these schemas, so the published JSON Schema can't drift from the code.

export const RUN_SCHEMA = "prwitness/run@1";

const ms = z.number().nullable();

export const SampleSchema = z.object({
  status: z.enum(["ok", "empty", "timeout", "http-error", "error"]),
  detail: z.string().optional(),
  readyMs: ms.describe("ms from navigation start until the ready selector matched outside any aria-busy region"),
  interactiveMs: ms.describe("ms until React committed the hydrated ready element; null without React"),
  ttfbMs: ms,
  sqlQueries: z.number().nullable(),
  sqlTop: z.array(z.object({ calls: z.number(), query: z.string() })),
  requests: z.array(z.string()).describe("normalized 'METHOD /path' per request"),
  errors: z.array(z.string()).describe("console and page errors, secrets masked"),
});

// unchanged: no change, no intent rule · ok: matches intent · changed: changed, no intent given
// expected: changed as the intent said · unexpected: changed, intent says nothing about it
// contradicts: changed against the intent · missing: intent expected a change that didn't happen
// review: needs a human look (e.g. edited test assertions)
export const VerdictSchema = z.enum(["unchanged", "ok", "changed", "expected", "unexpected", "contradicts", "missing", "review", "n/a"]);

export const FindingSchema = z.object({
  id: z.string(),
  kind: z.enum(["metric", "request", "failures", "tests"]),
  flow: z.string().nullable(),
  metric: z.enum(METRICS).optional(),
  request: z.string().optional(),
  unit: z.string().optional(),
  baseA: z.number().optional(),
  baseB: z.number().optional(),
  base: z.number().optional(),
  head: z.number().optional(),
  delta: z.number().optional(),
  band: z.number().optional().describe("noise band: the base A vs base B difference"),
  p: z.number().optional(),
  changed: z.boolean(),
  direction: z.enum(["increase", "decrease", "added", "removed"]).optional(),
  verdict: VerdictSchema,
  note: z.string().optional(),
  evidence: z.record(z.string(), z.unknown()).optional(),
});

export const ImpactSchema = z.object({
  flows: z.array(z.string()),
  reason: z.record(z.string(), z.string()),
  allFlows: z.boolean(),
  why: z.string(),
});

export const ProvenanceSchema = z
  .object({
    commits: z.number().describe("commits between base and head, not counting PRWitness's working-tree snapshot"),
    aiCommits: z.number().describe("commits with an AI trailer (Co-authored-by and similar) or AI lines in a Git AI note"),
    agents: z.array(z.string()),
    addedLines: z.number(),
    aiLines: z.number().nullable().describe("added lines attributed to AI by Git AI notes; null unless every commit has a note"),
    note: z.string().describe("which sources were read"),
  })
  .describe("AI authorship read from git; nothing is inferred from the code");

export const RiskSchema = z
  .object({
    tier: z.enum(["low", "medium", "high"]),
    reasons: z.array(z.string()).describe("one sentence per rule that fired; the tier is how many fired"),
    window: z.number().describe("commits of history read before the base"),
    policy: z.string().nullable().optional().describe("what .prwitness/policy.yaml added for this tier, e.g. '30 rounds, all flows'"),
  })
  .describe("how much attention the change needs, from git history and authorship");

const lockHash = z.string().nullable().describe("first 16 hex chars of the lockfile's sha256; null without a lockfile or when nothing ran");

export const RunRecordSchema = z.object({
  schema: z.literal(RUN_SCHEMA),
  id: z.string(),
  createdAt: z.string(),
  result: z.enum(["pass", "fail"]),
  base: z.object({ label: z.string(), sha: z.string(), buildMs: z.number().nullable(), lockHash }),
  head: z.object({ label: z.string(), sha: z.string(), snapshot: z.boolean(), buildMs: z.number().nullable(), lockHash }),
  settings: z.object({ rounds: z.number(), warmup: z.number(), minMs: z.number() }),
  changedFiles: z.array(z.string()),
  impact: ImpactSchema.extend({ ran: z.array(z.string()), skipped: z.array(z.string()) }),
  intent: z.object({ file: z.string(), change: z.string(), notes: z.array(z.string()) }).nullable(),
  provenance: ProvenanceSchema.nullable().optional(),
  risk: RiskSchema.nullable().optional(),
  env: z.object({
    node: z.string(),
    platform: z.string(),
    arch: z.string(),
    cpus: z.number(),
    browser: z.string(),
    postgres: z.string().nullable(),
    database: z.string().nullable().optional().describe('database server and version, e.g. "mysql 8.4.3"'),
    sqlSource: z
      .enum(["pg_stat_statements", "performance_schema", "opentelemetry"])
      .nullable()
      .optional()
      .describe("where sql_queries came from; opentelemetry counts the app's database spans"),
  }),
  findings: z.array(FindingSchema),
  samples: z
    .record(z.string(), z.object({ A: z.array(SampleSchema), B: z.array(SampleSchema), H: z.array(SampleSchema) }))
    .describe("raw samples per flow: base A, base B (noise) and head"),
});

export type Sample = z.infer<typeof SampleSchema>;
export type Verdict = z.infer<typeof VerdictSchema>;
export type Finding = z.infer<typeof FindingSchema>;
export type Impact = z.infer<typeof ImpactSchema>;
export type RunRecord = z.infer<typeof RunRecordSchema>;
export type Provenance = z.infer<typeof ProvenanceSchema>;
export type Risk = z.infer<typeof RiskSchema>;

export const SCHEMA_URL = "https://raw.githubusercontent.com/halilkesgin/prwitness/main/packages/prwitness/schema/run.schema.json";

export function runJsonSchema(): Record<string, unknown> {
  return {
    ...z.toJSONSchema(RunRecordSchema, { target: "draft-2020-12" }),
    $id: SCHEMA_URL,
    title: "PRWitness run record",
  };
}
