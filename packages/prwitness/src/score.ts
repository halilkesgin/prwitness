import type { RunRecord } from "./schema.js";

/**
 * One agent attempt, judged from a run record: did the behavior change the way the intent said, and nothing else?
 * Deterministic: the same run always gets the same score, so labs can compare agents and repeat an evaluation.
 *
 * verified   intent given, every expected change happened, nothing else changed, nothing failed, no test edits
 * incomplete as verified, but an expected change did not happen
 * regressed  a change the intent forbids or didn't mention, failed runs on head, or edited test assertions
 * unverified no intent, or nothing was measured: there is nothing to judge the attempt against
 */
export type Outcome = "verified" | "incomplete" | "regressed" | "unverified";

export type Score = {
  schema: "prwitness/score@1";
  run: string;
  head: string;
  outcome: Outcome;
  /** Share of intent rules the evidence satisfies, 0–1; null without intent rules. */
  intentMet: number | null;
  intent: { expected: number; held: number; missing: number; contradicted: number };
  /** Measured changes the intent didn't mention. */
  unexpected: number;
  /** Flows with failed head runs (errors, timeouts, empty states). */
  failures: number;
  /** Test files whose assertions were changed or removed. */
  testEdits: number;
  /** Finding ids behind every count above, for `prwitness show`. */
  findings: string[];
};

export function scoreRun(run: RunRecord): Score {
  const count = (pred: (f: RunRecord["findings"][number]) => boolean) => run.findings.filter(pred);
  const expected = count((f) => f.verdict === "expected");
  const held = count((f) => f.verdict === "ok");
  const missing = count((f) => f.verdict === "missing");
  const contradicted = count((f) => f.verdict === "contradicts");
  const unexpected = count((f) => f.verdict === "unexpected");
  const failures = count((f) => f.kind === "failures" && f.verdict === "review");
  const testEdits = count((f) => f.kind === "tests");

  const rules = expected.length + held.length + missing.length + contradicted.length;
  const measured = run.impact.ran.length > 0;
  const outcome: Outcome =
    contradicted.length || unexpected.length || failures.length || testEdits.length
      ? "regressed"
      : !run.intent || !measured
        ? "unverified"
        : missing.length
          ? "incomplete"
          : "verified";
  const behind = [...contradicted, ...unexpected, ...failures, ...testEdits, ...missing, ...expected];
  return {
    schema: "prwitness/score@1",
    run: run.id,
    head: run.head.sha,
    outcome,
    intentMet: run.intent && rules ? round((expected.length + held.length) / rules) : null,
    intent: { expected: expected.length, held: held.length, missing: missing.length, contradicted: contradicted.length },
    unexpected: unexpected.length,
    failures: failures.length,
    testEdits: testEdits.length,
    findings: behind.map((f) => f.id),
  };
}

const round = (x: number) => Math.round(x * 1000) / 1000;

/** One line per run: the outcome first, then only the counts that explain it. */
export function renderScore(s: Score): string {
  const parts = [
    s.intentMet === null ? "no intent" : `intent ${Math.round(s.intentMet * 100)}% met`,
    ...(s.intent.missing ? [`${s.intent.missing} expected change${s.intent.missing > 1 ? "s" : ""} missing`] : []),
    ...(s.intent.contradicted ? [`${s.intent.contradicted} contradicting`] : []),
    ...(s.unexpected ? [`${s.unexpected} unexpected`] : []),
    ...(s.failures ? [`${s.failures} failing flow${s.failures > 1 ? "s" : ""}`] : []),
    ...(s.testEdits ? [`${s.testEdits} edited test file${s.testEdits > 1 ? "s" : ""}`] : []),
  ];
  return `${s.outcome} · ${parts.join(" · ")} · ${s.head.slice(0, 7)} (${s.run})${s.findings.length ? ` · ${s.findings.join(" ")}` : ""}`;
}
