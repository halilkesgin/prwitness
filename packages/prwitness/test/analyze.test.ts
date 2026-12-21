import { describe, expect, it } from "vitest";
import { analyzeFlow, applyIntent, assignIds, type FlowSamples } from "../src/analyze.js";
import type { Intent } from "../src/config.js";
import type { Sample } from "../src/measure.js";

const flow = { id: "events", path: "/events", ready: "main" };

function sample(
  readyMs: number,
  sqlQueries: number,
  requests: string[] = ["GET /events"],
  interactiveMs: number | null = readyMs + 20,
): Sample {
  return {
    status: "ok",
    readyMs,
    interactiveMs,
    ttfbMs: readyMs / 2,
    sqlQueries,
    sqlTop: [{ calls: sqlQueries, query: "select 1" }],
    requests,
    errors: [],
  };
}
const arm = (n: number, make: (i: number) => Sample) => Array.from({ length: n }, (_, i) => make(i));

function samples(head: (i: number) => Sample): FlowSamples {
  return { A: arm(15, (i) => sample(8 + (i % 3) * 0.1, 1)), B: arm(15, (i) => sample(8 + (i % 4) * 0.1, 1)), H: arm(15, head) };
}

describe("analyzeFlow", () => {
  it("doesn't compare TTFB or hydration for in-app navigation", () => {
    const nav = { ...flow, visit: "navigate" as const, from: "/" };
    const findings = analyzeFlow(
      nav,
      samples((i) => sample(8 + (i % 3) * 0.1, 1)),
      5,
      null,
    );
    for (const metric of ["ttfb_ms", "hydration_ms"])
      expect(findings.find((f) => f.metric === metric)).toMatchObject({ verdict: "n/a", note: "not measured for in-app navigation" });
    expect(findings.find((f) => f.metric === "ready_ms")?.verdict).toBe("unchanged");
  });

  it("doesn't compare hydration or console errors for an API flow, and still catches more SQL", () => {
    const api = { ...flow, visit: "api" as const };
    const apiSample = (sql: number) => ({ ...sample(8, sql, []), interactiveMs: null });
    const findings = analyzeFlow(
      api,
      samples(() => apiSample(51)),
      5,
      null,
    );
    for (const metric of ["hydration_ms", "console_errors"])
      expect(findings.find((f) => f.metric === metric)).toMatchObject({ verdict: "n/a", note: "no browser in an API flow" });
    expect(findings.find((f) => f.metric === "sql_queries")).toMatchObject({ verdict: "changed", base: 1, head: 51 });
  });

  it("says so when head shows the empty state instead of content", () => {
    const s = samples(() => ({ ...sample(8, 1), status: "empty", readyMs: null, detail: "empty state shown" }));
    const f = analyzeFlow({ ...flow, empty: '[data-prwitness-ready="empty"]' }, s, 5, null).find((x) => x.kind === "failures");
    expect(f).toMatchObject({ verdict: "review", changed: true });
    expect(f?.note).toBe('15/15 head runs showed the empty state ([data-prwitness-ready="empty"]) instead of content');
  });

  it("flags slower hydration even when content appears at the same time", () => {
    const findings = analyzeFlow(
      flow,
      samples((i) => sample(8 + (i % 3) * 0.1, 1, ["GET /events"], 180 + (i % 3) * 0.1)),
      5,
      null,
    );
    const changed = findings.filter((f) => f.changed).map((f) => f.metric);
    expect(changed).toEqual(["hydration_ms"]);
  });

  it("reports hydration_ms as N/A on pages without React", () => {
    const noReact = (i: number) => sample(8 + (i % 3) * 0.1, 1, ["GET /events"], null);
    const s: FlowSamples = { A: arm(15, noReact), B: arm(15, noReact), H: arm(15, noReact) };
    const f = analyzeFlow(flow, s, 5, null).find((x) => x.metric === "hydration_ms");
    expect(f).toMatchObject({ verdict: "n/a", note: "no React hydration detected" });
  });

  it("finds nothing when head equals base", () => {
    const findings = analyzeFlow(
      flow,
      samples((i) => sample(8 + (i % 3) * 0.1, 1)),
      5,
      null,
    );
    expect(findings.filter((f) => f.changed)).toEqual([]);
  });

  it("flags slower pages and extra queries", () => {
    const findings = analyzeFlow(
      flow,
      samples((i) => sample(160 + (i % 3) * 0.1, 51)),
      5,
      null,
    );
    const changed = findings.filter((f) => f.changed).map((f) => f.metric);
    expect(changed).toEqual(expect.arrayContaining(["ready_ms", "sql_queries"]));
  });

  it("ignores requests that vary between runs but flags stable new ones", () => {
    const s = samples((i) => sample(8, 1, ["GET /events", "GET /api/extra", ...(i % 2 ? ["GET /prefetch"] : [])]));
    const findings = analyzeFlow(flow, s, 5, null);
    const requests = findings.filter((f) => f.kind === "request");
    expect(requests.find((f) => f.request === "GET /api/extra")?.direction).toBe("added");
    expect(requests.find((f) => f.request === "GET /prefetch")).toBeUndefined();
    expect(requests.find((f) => f.request === "(variable requests)")?.note).toContain("1 requests vary");
  });

  it("reports SQL as N/A with a reason when it can't be measured", () => {
    const findings = analyzeFlow(
      flow,
      samples(() => sample(8, 1)),
      5,
      "no database configured",
    );
    expect(findings.find((f) => f.metric === "sql_queries")).toMatchObject({ verdict: "n/a", note: "no database configured" });
  });

  it("surfaces failed head runs", () => {
    const s = samples(() => ({ ...sample(8, 1), status: "timeout", detail: "ready selector main not found within 20s" }));
    const failures = analyzeFlow(flow, s, 5, null).find((f) => f.kind === "failures");
    expect(failures).toMatchObject({ verdict: "review", head: 15 });
  });
});

describe("applyIntent", () => {
  const changed = analyzeFlow(
    flow,
    samples((i) => sample(160 + (i % 3) * 0.1, 51)),
    5,
    null,
  );
  const intent = (partial: Partial<Intent>): Intent => ({ file: "intent.yaml", change: "x", expect: [], mustNotChange: [], ...partial });

  it("marks unlisted changes as unexpected", () => {
    const out = applyIntent(changed, intent({}));
    expect(out.find((f) => f.metric === "sql_queries")?.verdict).toBe("unexpected");
  });

  it("marks matching changes as expected and wrong directions as contradicting", () => {
    const out = applyIntent(
      changed,
      intent({
        expect: [
          { flow: "events", metric: "sql_queries", change: "increase" },
          { flow: "events", metric: "ready_ms", change: "decrease" },
        ],
      }),
    );
    expect(out.find((f) => f.metric === "sql_queries")?.verdict).toBe("expected");
    expect(out.find((f) => f.metric === "ready_ms")?.verdict).toBe("contradicts");
  });

  it("reports expected changes that never happened as missing", () => {
    const unchanged = analyzeFlow(
      flow,
      samples(() => sample(8, 1)),
      5,
      null,
    );
    const out = applyIntent(
      unchanged,
      intent({
        expect: [
          { flow: "events", metric: "sql_queries", change: "decrease" },
          { flow: "events", request: "GET /api/events", change: "added" },
        ],
      }),
    );
    expect(out.find((f) => f.metric === "sql_queries")?.verdict).toBe("missing");
    expect(out.find((f) => f.request === "GET /api/events")?.verdict).toBe("missing");
  });

  it("treats any change in a protected flow as contradicting", () => {
    const out = applyIntent(changed, intent({ mustNotChange: ["events"] }));
    expect(out.filter((f) => f.changed).every((f) => f.verdict === "contradicts")).toBe(true);
  });

  it("numbers flagged findings first", () => {
    const ids = assignIds(applyIntent(changed, intent({})));
    expect(ids[0]).toMatchObject({ id: "F1", verdict: "unexpected" });
  });
});
