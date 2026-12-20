import { describe, expect, it } from "vitest";
import { assessRisk, riskFromHistory } from "../src/risk.js";
import type { Provenance } from "../src/schema.js";
import { makeRepo } from "./fixtures.js";

const commit = (subject: string, ...files: string[]) => ({ subject, files });
const filler = (n: number) => Array.from({ length: n }, (_, i) => commit(`chore ${i}`, `other/${i}.ts`));
const always = () => true;
const ai = (p: Partial<Provenance>): Provenance => ({
  commits: 2,
  aiCommits: 0,
  agents: [],
  addedLines: 10,
  aiLines: null,
  note: "",
  ...p,
});

describe("riskFromHistory", () => {
  it("is low when no rule fires", () => {
    expect(riskFromHistory(filler(50), ["lib/new.ts"], null, always)).toEqual({ tier: "low", reasons: [], window: 50 });
  });

  it("flags files that change often, but not docs", () => {
    const history = [...filler(40), ...Array.from({ length: 6 }, (_, i) => commit(`fix ${i}`, "lib/events.ts", "README.md"))];
    const risk = riskFromHistory(history, ["lib/events.ts", "README.md"], null, always);
    expect(risk.reasons).toEqual(["lib/events.ts (6) changed often in the last 46 commits"]);
    expect(riskFromHistory(history, ["README.md"], null, always).tier).toBe("low");
  });

  it("flags past reverts and hotfixes", () => {
    const risk = riskFromHistory([...filler(50), commit('Revert "feat: cache"', "lib/cache.ts")], ["lib/cache.ts"], null, always);
    expect(risk).toMatchObject({ tier: "medium", reasons: ["lib/cache.ts took part in a revert or hotfix before"] });
  });

  it("flags a usual partner that this change leaves out, if it still exists", () => {
    const pairs = Array.from({ length: 5 }, (_, i) => commit(`feat ${i}`, "lib/events.ts", "lib/venues.ts"));
    const history = [...filler(300), ...pairs];
    expect(riskFromHistory(history, ["lib/events.ts"], null, always).reasons).toEqual([
      "when lib/events.ts changes, lib/venues.ts changes too (100%), but not in this change",
    ]);
    expect(riskFromHistory(history, ["lib/events.ts", "lib/venues.ts"], null, always).tier).toBe("low");
    expect(riskFromHistory(history, ["lib/events.ts"], null, () => false).tier).toBe("low");
  });

  it("raises the tier when AI wrote most of the change, preferring line counts", () => {
    expect(riskFromHistory(filler(50), ["a.ts"], ai({ aiCommits: 2 }), always).reasons).toEqual(["AI wrote 100% of the commits"]);
    expect(riskFromHistory(filler(50), ["a.ts"], ai({ aiCommits: 2, aiLines: 3 }), always).tier).toBe("low");
    expect(riskFromHistory(filler(50), ["a.ts"], ai({ aiLines: 9 }), always).reasons).toEqual(["AI wrote 90% of the added lines"]);
  });

  it("is high when two rules fire", () => {
    const history = [...filler(50), commit("hotfix: crash", "lib/pay.ts")];
    expect(riskFromHistory(history, ["lib/pay.ts"], ai({ aiCommits: 2 }), always).tier).toBe("high");
  });
});

describe("assessRisk", () => {
  it("reads history up to the base", () => {
    const repo = makeRepo({ "lib/a.ts": "0" });
    repo.commit({ "lib/a.ts": "1" }, "hotfix: a");
    const base = repo.commit({ "lib/b.ts": "1" }, "feat: b");
    expect(assessRisk(repo.dir, base, ["lib/a.ts"], null)).toMatchObject({ tier: "medium", window: 3 });
  });
});
