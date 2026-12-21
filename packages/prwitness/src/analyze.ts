import { type Flow, type Intent, type Metric, UserError } from "./config.js";
import { diffUnified0 } from "./git.js";
import { isTestFile } from "./impact.js";
import type { Sample } from "./measure.js";
import { compare, median } from "./stats.js";

export type Arm = "A" | "B" | "H";
export type FlowSamples = Record<Arm, Sample[]>;

import type { Finding, Verdict } from "./schema.js";

export type { Finding, Verdict };

export const FLAGGED: Verdict[] = ["changed", "unexpected", "contradicts", "missing", "review"];

// hydration_ms is measured from "visible" to "interactive", so a slower server shows up once, in ready_ms, not twice.
const hydrationMs = (x: Sample) => (x.interactiveMs === null || x.readyMs === null ? null : Math.max(0, x.interactiveMs - x.readyMs));

const METRIC_DEFS: Array<{ metric: Metric; value: (x: Sample) => number | null; unit: string; floorKey: "ms" | "count" }> = [
  { metric: "ready_ms", value: (x) => x.readyMs, unit: "ms", floorKey: "ms" },
  { metric: "hydration_ms", value: hydrationMs, unit: "ms", floorKey: "ms" },
  { metric: "ttfb_ms", value: (x) => x.ttfbMs, unit: "ms", floorKey: "ms" },
  { metric: "sql_queries", value: (x) => x.sqlQueries, unit: "queries", floorKey: "count" },
  { metric: "console_errors", value: (x) => x.errors.length, unit: "errors", floorKey: "count" },
];

export function analyzeFlow(flow: Flow, s: FlowSamples, minMs: number, sqlUnavailable: string | null): Omit<Finding, "id">[] {
  const findings: Omit<Finding, "id">[] = [];
  const ok = (arm: Arm) => s[arm].filter((x) => x.status === "ok");

  const failed = (arm: Arm) => s[arm].length - ok(arm).length;
  const baseFailed = failed("A") + failed("B");
  const headFailed = failed("H");
  const headDetail = s.H.find((x) => x.status !== "ok")?.detail;
  const headEmpty = s.H.filter((x) => x.status === "empty").length;
  if (baseFailed || headFailed) {
    findings.push({
      kind: "failures",
      flow: flow.id,
      base: baseFailed,
      head: headFailed,
      changed: headFailed > 0,
      verdict: headFailed > 0 ? "review" : "unchanged",
      note:
        headEmpty === headFailed && headEmpty > 0
          ? `${headEmpty}/${s.H.length} head runs showed the empty state (${flow.empty}) instead of content`
          : headFailed
            ? `${headFailed}/${s.H.length} head runs failed: ${headDetail}`
            : `${baseFailed} base runs failed`,
    });
  }

  for (const def of METRIC_DEFS) {
    if (def.metric === "sql_queries" && sqlUnavailable) {
      findings.push({
        kind: "metric",
        flow: flow.id,
        metric: def.metric,
        unit: def.unit,
        changed: false,
        verdict: "n/a",
        note: sqlUnavailable,
      });
      continue;
    }
    const values = (arm: Arm) =>
      ok(arm)
        .map(def.value)
        .filter((v): v is number => typeof v === "number");
    const unmeasured = notMeasured(flow, def.metric);
    if (unmeasured) {
      findings.push({
        kind: "metric",
        flow: flow.id,
        metric: def.metric,
        unit: def.unit,
        changed: false,
        verdict: "n/a",
        note: unmeasured,
      });
      continue;
    }
    if (def.metric === "hydration_ms" && ok("H").length && !(["A", "B", "H"] as Arm[]).some((arm) => values(arm).length)) {
      findings.push({
        kind: "metric",
        flow: flow.id,
        metric: def.metric,
        unit: def.unit,
        changed: false,
        verdict: "n/a",
        note: "no React hydration detected",
      });
      continue;
    }
    const c = compare(values("A"), values("B"), values("H"), def.floorKey === "ms" ? minMs : 0.5);
    if (!c) {
      findings.push({
        kind: "metric",
        flow: flow.id,
        metric: def.metric,
        unit: def.unit,
        changed: false,
        verdict: "n/a",
        note: "no successful runs",
      });
      continue;
    }
    findings.push({
      kind: "metric",
      flow: flow.id,
      metric: def.metric,
      unit: def.unit,
      baseA: c.baseA,
      baseB: c.baseB,
      base: c.base,
      head: c.head,
      delta: c.delta,
      band: c.band,
      p: c.pBaseHead,
      changed: c.changed,
      direction: c.changed ? (c.delta > 0 ? "increase" : "decrease") : undefined,
      verdict: c.changed ? "changed" : "unchanged",
      evidence: evidenceFor(def.metric, s),
    });
  }

  // Requests: compare only requests every run makes the same number of times. The rest is noise (e.g. link prefetch).
  const countRequests = (requests: string[]) => {
    const c: Record<string, number> = {};
    for (const r of requests) c[r] = (c[r] ?? 0) + 1;
    return c;
  };
  const counts = (arm: Arm) => ok(arm).map((x) => countRequests(x.requests));
  const stable = (arm: Arm, key: string): number | null => {
    const xs = counts(arm).map((c) => c[key] ?? 0);
    return xs.length && xs.every((x) => x === xs[0]) ? xs[0]! : null;
  };
  const keys = [...new Set((["A", "B", "H"] as Arm[]).flatMap((arm) => counts(arm).flatMap(Object.keys)))].sort();
  const variable: string[] = [];
  for (const key of keys) {
    const a = stable("A", key);
    const b = stable("B", key);
    const h = stable("H", key);
    if (a === null || b === null || h === null || a !== b) {
      variable.push(key);
      continue;
    }
    if (a === h) continue;
    findings.push({
      kind: "request",
      flow: flow.id,
      request: key,
      base: a,
      head: h,
      delta: h - a,
      changed: true,
      direction: h > a ? "added" : "removed",
      verdict: "changed",
    });
  }
  if (variable.length) {
    findings.push({
      kind: "request",
      flow: flow.id,
      request: "(variable requests)",
      changed: false,
      verdict: "unchanged",
      note: `${variable.length} requests vary between runs and are not compared`,
      evidence: { variable },
    });
  }
  return findings;
}

/** Metrics a kind of visit cannot observe, with the reason shown instead of a number. */
function notMeasured(flow: Flow, metric: Metric): string | null {
  if (flow.visit === "navigate" && (metric === "ttfb_ms" || metric === "hydration_ms")) return "not measured for in-app navigation";
  if (flow.visit === "api" && (metric === "hydration_ms" || metric === "console_errors")) return "no browser in an API flow";
  return null;
}

function evidenceFor(metric: Metric, s: FlowSamples): Record<string, unknown> {
  const ok = (arm: Arm) => s[arm].filter((x) => x.status === "ok");
  const round = (xs: Array<number | null>) => xs.filter((v): v is number => v !== null).map((v) => Math.round(v * 10) / 10);
  if (metric === "sql_queries") {
    const pick = (arm: Arm) => {
      const xs = ok(arm);
      const m = median(xs.map((x) => x.sqlQueries ?? 0));
      return (xs.find((x) => x.sqlQueries === m) ?? xs[0])?.sqlTop ?? [];
    };
    const base = new Map(pick("A").map((q) => [q.query, q.calls]));
    const head = new Map(pick("H").map((q) => [q.query, q.calls]));
    const diff = (from: Map<string, number>, to: Map<string, number>) =>
      [...to]
        .map(([query, calls]) => ({ calls: calls - (from.get(query) ?? 0), query }))
        .filter((q) => q.calls > 0)
        .sort((a, b) => b.calls - a.calls)
        .slice(0, 5);
    return { sqlAdded: diff(base, head), sqlRemoved: diff(head, base) };
  }
  if (metric === "console_errors") {
    const uniq = (arm: Arm) => [...new Set(ok(arm).flatMap((x) => x.errors))].slice(0, 5);
    return { baseErrors: uniq("A"), headErrors: uniq("H") };
  }
  const def = METRIC_DEFS.find((d) => d.metric === metric)!;
  return { baseA: round(ok("A").map(def.value)), baseB: round(ok("B").map(def.value)), head: round(ok("H").map(def.value)) };
}

// ---------- intent ----------

export function intentFlows(intent: Intent, known: Flow[]): string[] {
  const ids = new Set(known.map((f) => f.id));
  const referenced = [...intent.mustNotChange, ...intent.expect.flatMap((r) => ("flow" in r ? [r.flow] : []))];
  for (const id of referenced) {
    if (!ids.has(id)) throw new UserError(`${intent.file}: unknown flow '${id}'. Known flows: ${[...ids].join(", ")}`);
  }
  return [...new Set(referenced)];
}

/** Classify every finding against the intent, and add findings for expected changes that never happened. */
export function applyIntent(findings: Omit<Finding, "id">[], intent: Intent | null): Omit<Finding, "id">[] {
  if (!intent) return findings;
  const out = [...findings];
  for (const f of out) {
    if (f.verdict === "n/a" || f.kind === "tests" || f.kind === "failures") continue;
    if (f.kind === "request" && f.request === "(variable requests)") continue;

    if (f.flow && intent.mustNotChange.includes(f.flow)) {
      f.verdict = f.changed ? "contradicts" : "ok";
      if (f.changed) f.note = `intent: ${f.flow} must not change`;
      continue;
    }
    const rule = intent.expect.find(
      (r) =>
        "flow" in r &&
        r.flow === f.flow &&
        (("metric" in r && r.metric === f.metric) || ("request" in r && f.request !== undefined && sameRequest(r.request, f.request))),
    );
    if (!rule || !("change" in rule)) {
      f.verdict = f.changed ? "unexpected" : "unchanged";
      continue;
    }
    const observed = f.changed ? f.direction! : "none";
    const matches = rule.change === "any" || rule.change === observed;
    f.verdict = matches ? (f.changed ? "expected" : "ok") : f.changed ? "contradicts" : "missing";
    if (!matches) f.note = `intent expected ${rule.change}, observed ${observed}`;
  }

  // Request rules expecting "added"/"removed" with no matching request finding.
  for (const rule of intent.expect) {
    if (!("request" in rule) || rule.change === "none") continue;
    const seen = out.some((f) => f.kind === "request" && f.flow === rule.flow && f.request && sameRequest(rule.request, f.request));
    if (!seen) {
      out.push({
        kind: "request",
        flow: rule.flow,
        request: rule.request,
        changed: false,
        verdict: "missing",
        note: `intent expected request ${rule.change}, observed none`,
      });
    }
  }
  return out;
}

function sameRequest(rule: string, actual: string): boolean {
  const norm = (s: string) => s.replace(/\?.*$/, "").trim().toUpperCase();
  return norm(actual) === norm(rule);
}

// ---------- edited test assertions ----------

const ASSERTION = /\b(expect|assert|toBe|toEqual|toMatch|toHaveLength|toStrictEqual|toMatchSnapshot|toThrow|should)\b/;

export function testEditFindings(repo: string, base: string, head: string, changed: string[]): Omit<Finding, "id">[] {
  const findings: Omit<Finding, "id">[] = [];
  for (const file of changed.filter(isTestFile)) {
    const diff = diffUnified0(repo, base, head, file).split("\n");
    const removed = diff.filter((l) => l.startsWith("-") && !l.startsWith("---") && ASSERTION.test(l));
    if (!removed.length) continue;
    findings.push({
      kind: "tests",
      flow: null,
      changed: true,
      verdict: "review",
      note: `${removed.length} assertion line${removed.length > 1 ? "s" : ""} changed or removed in ${file}`,
      evidence: { file, removed: removed.slice(0, 10).map((l) => l.slice(1).trim().slice(0, 200)) },
    });
  }
  return findings;
}

export function assignIds(findings: Omit<Finding, "id">[]): Finding[] {
  const flagged = findings.filter((f) => FLAGGED.includes(f.verdict));
  const rest = findings.filter((f) => !FLAGGED.includes(f.verdict));
  return [...flagged, ...rest].map((f, i) => ({ id: `F${i + 1}`, ...f }));
}
