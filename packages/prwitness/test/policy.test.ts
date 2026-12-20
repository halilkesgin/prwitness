import { describe, expect, it } from "vitest";
import { loadPolicy } from "../src/config.js";
import { describeRisk } from "../src/report.js";
import { makeRepo } from "./fixtures.js";

const withPolicy = (yaml: string) => loadPolicy(makeRepo({ ".prwitness/policy.yaml": yaml }).dir);

describe("loadPolicy", () => {
  it("is optional", () => {
    expect(loadPolicy(makeRepo({ "a.txt": "" }).dir)).toBeNull();
  });
  it("reads evidence per tier", () => {
    expect(withPolicy("version: 1\ntiers:\n  medium: { rounds: 20 }\n  high: { rounds: 30, all_flows: true }\n")).toEqual({
      medium: { rounds: 20, allFlows: undefined },
      high: { rounds: 30, allFlows: true },
    });
  });
  it("reports mistakes with a line number", () => {
    expect(() => withPolicy("version: 1\ntiers:\n  critical: { rounds: 30 }\n")).toThrow(/policy\.yaml:3 .*Unrecognized key: "critical"/);
    expect(() => withPolicy("version: 1\ntiers:\n  high:\n    rounds: 2\n")).toThrow(/policy\.yaml:4/);
  });
});

describe("describeRisk", () => {
  it("says what the policy added", () => {
    expect(describeRisk({ tier: "high", reasons: ["a", "b"], window: 10, policy: "30 rounds, all flows" })).toBe(
      "high: a; b → policy.yaml: 30 rounds, all flows",
    );
    expect(describeRisk({ tier: "low", reasons: [], window: 10 })).toBe("low (no history rule fired in the last 10 commits)");
  });
});
