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

  const login = (value: string) =>
    `  - id: account\n    path: /account\n    before:\n      - goto: /login\n      - fill: "#password"\n        value: ${value}\n      - press: "#password"\n        key: Enter\n      - wait: main\n`;
  it("reads before steps in order", () => {
    const [flow] = withFlow(login("demo")).flows;
    expect(flow?.before).toEqual([
      { action: "goto", target: "/login" },
      { action: "fill", target: "#password", value: "demo" },
      { action: "press", target: "#password", value: "Enter" },
      { action: "wait", target: "main" },
    ]);
    expect(withFlow("  - id: home\n    path: /\n").flows[0]?.before).toEqual([]);
  });
  it("fills values from environment variables", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal ${VAR} syntax of config.yaml is what is tested
    const ref = "${PRWITNESS_TEST_PASSWORD}";
    process.env.PRWITNESS_TEST_PASSWORD = "s3cret";
    try {
      expect(withFlow(login(ref)).flows[0]?.before[1]?.value).toBe("s3cret");
    } finally {
      delete process.env.PRWITNESS_TEST_PASSWORD;
    }
    expect(() => withFlow(login(ref))).toThrow(/config\.yaml:9 .*environment variable PRWITNESS_TEST_PASSWORD is not set/);
  });
  it("rejects malformed steps", () => {
    const step = (yaml: string) => withFlow(`  - id: a\n    path: /\n    before:\n      - ${yaml}\n`);
    expect(() => step("{ click: a, wait: b }")).toThrow(/exactly one of: goto, click, fill, press, wait/);
    expect(() => step('{ fill: "#q" }')).toThrow(/'fill' and 'value' go together/);
    expect(() => step("{ click: a, key: Enter }")).toThrow(/'press' and 'key' go together/);
    expect(() => step("{ goto: login }")).toThrow(UserError);
    expect(() => step("{ hover: a }")).toThrow(/Unrecognized key: "hover"/);
  });
  it("lets before steps stand in for a navigation's 'from'", () => {
    const [flow] = withFlow(
      '  - id: search\n    path: /results\n    visit: navigate\n    link: button\n    before:\n      - goto: /search\n      - fill: "#q"\n        value: x\n',
    ).flows;
    expect(flow).toMatchObject({ visit: "navigate", link: "button" });
    expect(flow?.from).toBeUndefined();
  });

  it("reads an API flow's request, with headers from the environment", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal ${VAR} syntax of config.yaml is what is tested
    const ref = "${PRWITNESS_TEST_TOKEN}";
    const api = `  - id: api\n    path: /api/events\n    visit: api\n    method: POST\n    headers:\n      authorization: Bearer ${ref}\n    body: '{"n":1}'\n`;
    process.env.PRWITNESS_TEST_TOKEN = "t0k";
    try {
      expect(withFlow(api).flows[0]?.request).toEqual({ method: "POST", headers: { authorization: "Bearer t0k" }, body: '{"n":1}' });
    } finally {
      delete process.env.PRWITNESS_TEST_TOKEN;
    }
    expect(() => withFlow(api)).toThrow(/headers\.authorization: environment variable PRWITNESS_TEST_TOKEN is not set/);
    expect(withFlow("  - id: api\n    path: /api\n    visit: api\n").flows[0]?.request).toEqual({ method: "GET", headers: {} });
    expect(withFlow("  - id: home\n    path: /\n").flows[0]?.request).toBeUndefined();
  });
  it("keeps browser and API keys apart", () => {
    expect(() => withFlow("  - id: api\n    path: /api\n    visit: api\n    ready: main\n")).toThrow(/'ready' needs a browser/);
    expect(() => withFlow("  - id: api\n    path: /api\n    visit: api\n    before:\n      - goto: /login\n")).toThrow(
      /'before' needs a browser/,
    );
    expect(() => withFlow("  - id: home\n    path: /\n    method: POST\n")).toThrow(/'method' only applies to visit: api/);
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
