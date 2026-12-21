import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { isNode, LineCounter, parseDocument } from "yaml";
import { z } from "zod";

export const CONFIG_DIR = ".prwitness";
export const CONFIG_FILE = join(CONFIG_DIR, "config.yaml");

export class UserError extends Error {}

/** Fewer rounds per arm than this is too few for the noise rules in stats.ts. Shared by the config schema and the CLI. */
export const MIN_ROUNDS = 5;

/** Parse the CLI `--rounds` value, enforcing the same minimum as `runs.rounds` in config.yaml. */
export function parseRounds(value: string): number {
  const rounds = Number(value);
  if (!Number.isInteger(rounds) || rounds < MIN_ROUNDS) throw new UserError(`--rounds must be a whole number of at least ${MIN_ROUNDS}`);
  return rounds;
}

// ---------- config ----------

const STEP_ACTIONS = ["goto", "click", "fill", "press", "wait"] as const;
const ENV_REF = /\$\{(\w+)\}/g;

const StepSchema = z
  .strictObject({
    goto: z.string().startsWith("/").optional(),
    click: z.string().optional(),
    fill: z.string().optional(),
    value: z.string().optional(),
    press: z.string().optional(),
    key: z.string().optional(),
    wait: z.string().optional(),
  })
  .superRefine((s, ctx) => {
    if (STEP_ACTIONS.filter((a) => s[a] !== undefined).length !== 1)
      ctx.addIssue({ code: "custom", message: `a step needs exactly one of: ${STEP_ACTIONS.join(", ")}` });
    if ((s.fill === undefined) !== (s.value === undefined))
      ctx.addIssue({ code: "custom", message: "'fill' and 'value' go together", path: [s.fill === undefined ? "value" : "fill"] });
    if ((s.press === undefined) !== (s.key === undefined))
      ctx.addIssue({ code: "custom", message: "'press' and 'key' go together", path: [s.press === undefined ? "key" : "press"] });
    missingEnv(s.value, ["value"], ctx);
  });

/** Secrets stay out of the YAML. A missing variable would silently send an empty password or token. */
function missingEnv(text: string | undefined, path: (string | number)[], ctx: z.RefinementCtx): void {
  for (const name of [...(text ?? "").matchAll(ENV_REF)].map((m) => m[1]!))
    if (process.env[name] === undefined) ctx.addIssue({ code: "custom", message: `environment variable ${name} is not set`, path });
}

const withEnv = (text: string) => text.replace(ENV_REF, (_, name: string) => process.env[name] ?? "");

const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;
const BROWSER_ONLY = ["ready", "empty", "before", "from", "link", "prefetch"] as const;
const API_ONLY = ["method", "headers", "body"] as const;

const FlowSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "use lowercase letters, digits and dashes"),
    path: z.string().startsWith("/"),
    ready: z.string().optional(),
    empty: z.string().optional(),
    entry: z.array(z.string()).optional(),
    visit: z.enum(["first", "repeat", "navigate", "api"]).optional(),
    from: z.string().startsWith("/").optional(),
    link: z.string().optional(),
    prefetch: z.boolean().optional(),
    before: z.array(StepSchema).optional(),
    method: z.enum(HTTP_METHODS).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.string().optional(),
  })
  .superRefine((f, ctx) => {
    if (f.visit === "api") {
      for (const key of BROWSER_ONLY)
        if (f[key] !== undefined) ctx.addIssue({ code: "custom", message: `'${key}' needs a browser, so it doesn't apply to visit: api` });
      for (const [name, value] of Object.entries(f.headers ?? {})) missingEnv(value, ["headers", name], ctx);
      missingEnv(f.body, ["body"], ctx);
      return;
    }
    for (const key of API_ONLY) if (f[key] !== undefined) ctx.addIssue({ code: "custom", message: `'${key}' only applies to visit: api` });
    if (f.visit === "navigate" && !f.from && !f.before?.length)
      ctx.addIssue({ code: "custom", message: "visit: navigate needs 'from', the page to click from (or 'before' steps that end there)" });
    if (f.visit !== "navigate")
      for (const key of ["from", "link", "prefetch"] as const)
        if (f[key] !== undefined) ctx.addIssue({ code: "custom", message: `'${key}' only applies to visit: navigate` });
  });

const ConfigSchema = z.strictObject({
  version: z.literal(1),
  default_base: z.string().optional(),
  app: z.strictObject({
    install: z.string().optional(),
    build: z.string().optional(),
    start: z.string().optional(),
    health_path: z.string().optional(),
    env: z.record(z.string(), z.string()).optional(),
  }),
  database: z
    .strictObject({
      kind: z.enum(["postgres", "mysql"]),
      admin_url: z.string(),
      url_env: z.string().optional(),
      seed: z.string().optional(),
    })
    .optional(),
  flows: z.array(FlowSchema).min(1),
  probes: z.strictObject({ otel: z.boolean().optional() }).optional(),
  runs: z.strictObject({ rounds: z.number().int().min(MIN_ROUNDS).optional(), warmup: z.number().int().min(0).optional() }).optional(),
  thresholds: z.strictObject({ min_ms: z.number().min(0).optional() }).optional(),
});

/** One unmeasured browser action, such as signing in. `value` and `key` belong to fill and press. */
export type Step = { action: (typeof STEP_ACTIONS)[number]; target: string; value?: string };

/**
 * `empty` matches the page's empty state (no data). A visit that ends there is not a measurement of real content.
 * `visit`: first = fresh browser, direct load · repeat = second load in the same browser (warm caches) ·
 * navigate = load `from`, click `link`, time from the click. `prefetch: false` blocks Next.js router prefetches.
 * `before` steps run first in the same browser (a login, a filled form) and are never part of the measurement.
 * api = one HTTP request, no browser: for JSON APIs and backends in any language. `method`, `headers` and `body`
 * belong to it.
 */
export type Flow = {
  before: Step[];
  id: string;
  path: string;
  ready: string;
  empty: string;
  entry?: string[];
  visit: "first" | "repeat" | "navigate" | "api";
  from?: string;
  link?: string;
  prefetch?: boolean;
  request?: { method: (typeof HTTP_METHODS)[number]; headers: Record<string, string>; body?: string };
};

export type Config = {
  defaultBase: string;
  app: { install: string; build: string; start: string; healthPath: string; env: Record<string, string> };
  database?: { kind: "postgres" | "mysql"; adminUrl: string; urlEnv: string; seed?: string };
  flows: Flow[];
  /** Receive the app's OpenTelemetry traces and count database spans when pg_stat_statements can't. */
  otel: boolean;
  rounds: number;
  warmup: number;
  minMs: number;
};

export const DEFAULT_READY = '[data-prwitness-ready="true"]';
export const DEFAULT_EMPTY = '[data-prwitness-ready="empty"]';

export function loadConfig(repo: string): Config {
  const file = join(repo, CONFIG_FILE);
  if (!existsSync(file)) throw new UserError(`${CONFIG_FILE} not found. Run: prwitness init`);
  const raw = parseYaml(file, ConfigSchema, repo);
  return {
    defaultBase: raw.default_base ?? "main",
    app: {
      install: raw.app.install ?? "npm ci",
      build: raw.app.build ?? "npm run build",
      start: raw.app.start ?? "npm run start -- -p $PORT",
      healthPath: raw.app.health_path ?? "/",
      env: raw.app.env ?? {},
    },
    database: raw.database && {
      kind: raw.database.kind,
      adminUrl: raw.database.admin_url,
      urlEnv: raw.database.url_env ?? "DATABASE_URL",
      seed: raw.database.seed,
    },
    flows: raw.flows.map(({ method, headers, body, ...f }) => ({
      ...f,
      before: (f.before ?? []).map(toStep),
      ready: f.ready ?? DEFAULT_READY,
      empty: f.empty ?? DEFAULT_EMPTY,
      visit: f.visit ?? "first",
      ...(f.visit === "navigate" ? { link: f.link ?? `a[href="${f.path}"]`, prefetch: f.prefetch ?? true } : {}),
      ...(f.visit === "api"
        ? {
            request: {
              method: method ?? "GET",
              headers: Object.fromEntries(Object.entries(headers ?? {}).map(([k, v]) => [k, withEnv(v)])),
              ...(body === undefined ? {} : { body: withEnv(body) }),
            },
          }
        : {}),
    })),
    otel: raw.probes?.otel ?? false,
    rounds: raw.runs?.rounds ?? 15,
    warmup: raw.runs?.warmup ?? 2,
    minMs: raw.thresholds?.min_ms ?? 5,
  };
}

function toStep(s: z.infer<typeof StepSchema>): Step {
  const action = STEP_ACTIONS.find((a) => s[a] !== undefined)!;
  const value = (s.value === undefined ? undefined : withEnv(s.value)) ?? s.key;
  return { action, target: s[action]!, ...(value === undefined ? {} : { value }) };
}

// ---------- policy ----------

export const POLICY_FILE = join(CONFIG_DIR, "policy.yaml");
const TIERS = ["low", "medium", "high"] as const;

const EvidenceSchema = z.strictObject({ rounds: z.number().int().min(MIN_ROUNDS).optional(), all_flows: z.boolean().optional() });
const PolicySchema = z.strictObject({
  version: z.literal(1),
  tiers: z.strictObject({ low: EvidenceSchema.optional(), medium: EvidenceSchema.optional(), high: EvidenceSchema.optional() }),
});

/** How much to measure for a change of a given risk tier. Command-line flags always win. */
export type Evidence = { rounds?: number; allFlows?: boolean };
export type Policy = Partial<Record<(typeof TIERS)[number], Evidence>>;

/** Optional: without .prwitness/policy.yaml every tier gets the config's rounds and impact analysis. */
export function loadPolicy(repo: string): Policy | null {
  const file = join(repo, POLICY_FILE);
  if (!existsSync(file)) return null;
  const raw = parseYaml(file, PolicySchema, repo);
  return Object.fromEntries(
    TIERS.flatMap((t) => (raw.tiers[t] ? [[t, { rounds: raw.tiers[t].rounds, allFlows: raw.tiers[t].all_flows }]] : [])),
  ) as Policy;
}

// ---------- intent ----------

const MetricChange = z.enum(["increase", "decrease", "none", "any"]);
export const METRICS = ["ready_ms", "hydration_ms", "ttfb_ms", "sql_queries", "console_errors"] as const;
export type Metric = (typeof METRICS)[number];

// One strict object (not a union) so a typo like `metrc:` is reported by name.
const IntentRuleSchema = z
  .strictObject({
    flow: z.string().optional(),
    metric: z.enum(METRICS).optional(),
    request: z.string().optional(),
    change: z.string().optional(),
    note: z.string().optional(),
  })
  .superRefine((r, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: "custom", message });
    if (r.note !== undefined) {
      if (r.flow ?? r.metric ?? r.request ?? r.change) fail("a 'note' rule can't have other keys");
      return;
    }
    if (!r.flow) return fail("needs 'flow' (or use 'note' for something that can't be measured)");
    if (!!r.metric === !!r.request) return fail("needs exactly one of 'metric' or 'request'");
    const allowed = r.metric ? MetricChange.options : RequestChange.options;
    if (!r.change || !(allowed as readonly string[]).includes(r.change)) fail(`'change' must be one of: ${allowed.join(", ")}`);
  });

const RequestChange = z.enum(["added", "removed", "none"]);

const IntentSchema = z.strictObject({
  change: z.string(),
  expect: z.array(IntentRuleSchema).optional(),
  must_not_change: z.array(z.string()).optional(),
});

export type IntentRule =
  | { flow: string; metric: Metric; change: "increase" | "decrease" | "none" | "any" }
  | { flow: string; request: string; change: "added" | "removed" | "none" }
  | { note: string };

export type Intent = { file: string; change: string; expect: IntentRule[]; mustNotChange: string[] };

export function loadIntent(file: string, repo: string): Intent {
  if (!existsSync(file)) throw new UserError(`intent file not found: ${relative(repo, file)}`);
  const raw = parseYaml(file, IntentSchema, repo);
  return {
    file: relative(repo, file),
    change: raw.change,
    expect: (raw.expect ?? []) as IntentRule[],
    mustNotChange: raw.must_not_change ?? [],
  };
}

// ---------- YAML with short, line-numbered errors ----------

function parseYaml<T>(file: string, schema: z.ZodType<T>, repo: string): T {
  const name = relative(repo, file);
  const lineCounter = new LineCounter();
  const doc = parseDocument(readFileSync(file, "utf8"), { lineCounter });
  if (doc.errors.length) {
    const e = doc.errors[0]!;
    throw new UserError(`${name}:${e.linePos?.[0].line ?? "?"} ${e.message.split("\n")[0]}`);
  }
  const result = schema.safeParse(doc.toJS());
  if (result.success) return result.data;
  const lines = result.error.issues.slice(0, 3).map((issue) => {
    const path = issue.path as (string | number)[];
    let line: number | string = "?";
    for (let depth = path.length; depth >= 0; depth--) {
      const node = depth === 0 ? doc.contents : doc.getIn(path.slice(0, depth), true);
      if (isNode(node) && node.range) {
        line = lineCounter.linePos(node.range[0]).line;
        break;
      }
    }
    const where = path.length ? path.join(".") : "(root)";
    return `${name}:${line} ${where}: ${issue.message}`;
  });
  throw new UserError(lines.join("\n"));
}
