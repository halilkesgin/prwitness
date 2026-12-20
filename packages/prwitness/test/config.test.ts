import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, loadIntent, parseRounds, UserError } from "../src/config.js";
import { makeRepo } from "./fixtures.js";

describe("loadConfig", () => {
  it("fills in defaults", () => {
    const { dir } = makeRepo({ ".prwitness/config.yaml": "version: 1\napp: {}\nflows:\n  - id: home\n    path: /\n" });
    const config = loadConfig(dir);
    expect(config).toMatchObject({ defaultBase: "main", rounds: 15, warmup: 2, minMs: 5 });
    expect(config.app.install).toBe("npm ci");
    expect(config.flows[0]?.ready).toBe('[data-prwitness-ready="true"]');
  });
  it("explains a missing config", () => {
    const { dir } = makeRepo({ "a.txt": "" });
    expect(() => loadConfig(dir)).toThrow(/prwitness init/);
  });
  it("reports unknown keys with a line number", () => {
    const { dir } = makeRepo({ ".prwitness/config.yaml": "version: 1\napp:\n  buld: x\nflows:\n  - id: home\n    path: /\n" });
    expect(() => loadConfig(dir)).toThrow(/config\.yaml:3 app: Unrecognized key: "buld"/);
  });
  const withFlow = (flow: string) => {
    const { dir } = makeRepo({ ".prwitness/config.yaml": `version: 1\napp: {}\nflows:\n${flow}` });
    return loadConfig(dir);
  };
  it("defaults a navigation's link and prefetch", () => {
    const [flow] = withFlow("  - id: nav\n    path: /events\n    visit: navigate\n    from: /\n").flows;
    expect(flow).toMatchObject({ visit: "navigate", from: "/", link: 'a[href="/events"]', prefetch: true });
    expect(withFlow("  - id: home\n    path: /\n").flows[0]?.visit).toBe("first");
  });
  it("needs 'from' for a navigation and rejects it elsewhere", () => {
    expect(() => withFlow("  - id: nav\n    path: /events\n    visit: navigate\n")).toThrow(/needs 'from'/);
    expect(() => withFlow("  - id: home\n    path: /\n    prefetch: false\n")).toThrow(/'prefetch' only applies to visit: navigate/);
  });
});

describe("parseRounds", () => {
  it("accepts the minimum and above", () => {
    expect(parseRounds("5")).toBe(5);
    expect(parseRounds("15")).toBe(15);
  });
  it("rejects non-numbers, fractions and values below the minimum", () => {
    for (const value of ["abc", "2", "4.5", "5abc", ""]) {
      expect(() => parseRounds(value)).toThrow(UserError);
      expect(() => parseRounds(value)).toThrow("--rounds must be a whole number of at least 5");
    }
  });
});

describe("loadIntent", () => {
  const load = (yaml: string) => {
    const { dir } = makeRepo({ "i.yaml": yaml });
    return loadIntent(join(dir, "i.yaml"), dir);
  };
  it("parses metric, request and note rules", () => {
    const intent = load(
      "change: x\nexpect:\n  - flow: a\n    metric: sql_queries\n    change: decrease\n  - flow: a\n    request: GET /api\n    change: added\n  - note: looks right\nmust_not_change: [b]\n",
    );
    expect(intent.expect).toHaveLength(3);
    expect(intent.mustNotChange).toEqual(["b"]);
  });
  it("names typos", () => {
    expect(() => load("change: x\nexpect:\n  - flow: a\n    metrc: ready_ms\n    change: none\n")).toThrow(/i\.yaml:3 .*"metrc"/);
  });
  it("rejects a change value that doesn't fit the rule", () => {
    expect(() => load("change: x\nexpect:\n  - flow: a\n    request: GET /x\n    change: increase\n")).toThrow(UserError);
  });
});

describe("chromiumError", () => {
  it("tells a missing browser apart from one the OS won't start", async () => {
    const { chromiumError } = await import("../src/measure.js");
    expect(chromiumError("browserType.launch: Executable doesn't exist at /x\n...")).toMatch(/not installed. Run: npx playwright install/);
    expect(chromiumError("browserType.launch: Target page, context or browser has been closed")).toMatch(/could not start.*sandbox/);
  });
});
