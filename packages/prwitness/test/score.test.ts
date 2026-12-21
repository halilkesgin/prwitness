import { describe, expect, it } from "vitest";
import { analyzeFlow, applyIntent, assignIds, type FlowSamples } from "../src/analyze.js";
import type { Intent } from "../src/config.js";
import type { RunRecord } from "../src/schema.js";
import { renderScore, scoreRun } from "../src/score.js";
import { arm, run } from "./run-fixture.js";

const flow = { id: "events", path: "/events", ready: "main" };

/** A run of one flow where head has the given ready_ms and SQL count, judged against `intent`. */
function attempt(head: [number, number], intent: Intent | null, extra: RunRecord["findings"] = []): RunRecord {
  const findings = analyzeFlow(flow as never, { A: arm(8, 1), B: arm(8, 1), H: arm(...head) } as FlowSamples, 5, null);
  const r = run([8, 1]);
  r.findings = assignIds([...applyIntent(findings, intent), ...extra]);
  r.impact.ran = ["events"];
  r.intent = intent && { file: intent.file, change: intent.change, notes: [] };
  return r;
}
const intent = (expect: Intent["expect"], mustNotChange: string[] = []): Intent => ({ file: "i.yaml", change: "x", expect, mustNotChange });
const faster: Intent["expect"] = [{ flow: "events", metric: "sql_queries", change: "decrease" }];

describe("scoreRun", () => {
  it("is verified when the expected change happened and nothing else moved", () => {
    const s = scoreRun(attempt([8, 0], intent([{ flow: "events", metric: "sql_queries", change: "decrease" }])));
    expect(s).toMatchObject({ outcome: "verified", intentMet: 1, intent: { expected: 1, missing: 0 }, unexpected: 0 });
  });
  it("is incomplete when the expected change didn't happen", () => {
    const s = scoreRun(attempt([8, 1], intent(faster)));
    expect(s).toMatchObject({ outcome: "incomplete", intentMet: 0, intent: { missing: 1 } });
  });
  it("is regressed by a change the intent didn't mention, even if the intended one happened", () => {
    const s = scoreRun(attempt([170, 0], intent(faster)));
    expect(s.outcome).toBe("regressed");
    expect(s.unexpected).toBeGreaterThan(0);
    expect(renderScore(s)).toMatch(/^regressed · intent 100% met · \d unexpected/);
  });
  it("is regressed when a protected flow changed", () => {
    const s = scoreRun(attempt([8, 51], intent([], ["events"])));
    expect(s).toMatchObject({ outcome: "regressed", intent: { contradicted: 1 } });
  });
  it("is regressed by edited test assertions", () => {
    const tests = {
      id: "",
      kind: "tests" as const,
      flow: null,
      changed: true,
      verdict: "review" as const,
      note: "1 assertion line changed",
    };
    expect(scoreRun(attempt([8, 0], intent(faster), [tests])).testEdits).toBe(1);
    expect(scoreRun(attempt([8, 0], intent(faster), [tests])).outcome).toBe("regressed");
  });
  it("is unverified without an intent, and says so", () => {
    const s = scoreRun(attempt([8, 0], null));
    expect(s).toMatchObject({ outcome: "unverified", intentMet: null });
    expect(renderScore(s)).toMatch(/^unverified · no intent/);
  });
  it("is the same for the same run", () => {
    const r = attempt([8, 0], intent(faster));
    expect(scoreRun(r)).toEqual(scoreRun(r));
  });
});
