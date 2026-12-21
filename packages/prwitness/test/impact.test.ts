import { describe, expect, it } from "vitest";
import { analyzeImpact, nextAppRouterEntries, stripJsonComments } from "../src/impact.js";
import { makeRepo } from "./fixtures.js";

const app = {
  "tsconfig.json": `{
    // comment
    "compilerOptions": { "paths": { "@/*": ["./*"] } }, /* block */
    "include": ["**/*.ts", "**/*.tsx"],
  }`,
  "app/layout.tsx": "export default function L() {}",
  "app/page.tsx": `import Link from "next/link";`,
  "app/events/page.tsx": `import { getEvents } from "@/lib/events";`,
  "app/events/[id]/page.tsx": `import { getEvent } from "../../../lib/events";`,
  "app/(marketing)/about/page.tsx": `import { Hero } from "@/components/hero";`,
  "components/hero.tsx": `export const Hero = 1;`,
  "lib/events.ts": `import { pool } from "./db";`,
  "lib/db.ts": `export const pool = 1;`,
  "lib/unused.ts": `export const x = 1;`,
};
const flows = [
  { id: "home", path: "/", ready: "main" },
  { id: "events", path: "/events", ready: "main" },
  { id: "event-detail", path: "/events/42", ready: "main" },
  { id: "about", path: "/about", ready: "main" },
];

describe("stripJsonComments", () => {
  it("keeps glob strings that look like comments", () => {
    expect(JSON.parse(stripJsonComments(`{"a": "**/*.ts", // x\n "b": /* y */ 1}`))).toEqual({ a: "**/*.ts", b: 1 });
  });
});

describe("nextAppRouterEntries", () => {
  const { dir } = makeRepo(app);
  it("resolves dynamic segments, route groups and layouts", () => {
    expect(nextAppRouterEntries(dir, "/events/42")).toEqual(["app/events/[id]/page.tsx", "app/layout.tsx"]);
    expect(nextAppRouterEntries(dir, "/about")).toEqual(["app/(marketing)/about/page.tsx", "app/layout.tsx"]);
    expect(nextAppRouterEntries(dir, "/missing")).toEqual([]);
  });
  it("resolves a route handler without layouts", () => {
    const { dir: api } = makeRepo({ "app/layout.tsx": "", "app/api/events/[id]/route.ts": "export function GET() {}" });
    expect(nextAppRouterEntries(api, "/api/events/7")).toEqual(["app/api/events/[id]/route.ts"]);
  });
});

describe("analyzeImpact", () => {
  const { dir } = makeRepo(app);
  it("counts pages that before steps open, like a login page", () => {
    const { dir } = makeRepo({ ...app, "app/login/page.tsx": `import { Hero } from "@/components/hero";` });
    const account = [{ id: "account", path: "/events", ready: "main", before: [{ action: "goto", target: "/login" }] }];
    expect(analyzeImpact(dir, account as never, ["components/hero.tsx"]).flows).toEqual(["account"]);
  });
  it("follows alias and relative imports transitively", () => {
    const impact = analyzeImpact(dir, flows, ["lib/db.ts"]);
    expect(impact.flows).toEqual(["events", "event-detail"]);
    expect(impact.allFlows).toBe(false);
  });
  it("treats source in any language as code, never as 'no app code changed'", () => {
    const { dir: py } = makeRepo({ "app.py": "", "templates/events.html": "", "README.md": "" });
    const api = [{ id: "events-api", path: "/api/events", visit: "api", entry: ["app.py"], before: [] }];
    expect(analyzeImpact(py, api as never, ["app.py"]).flows).toEqual(["events-api"]);
    expect(analyzeImpact(py, api as never, ["templates/events.html"]).allFlows).toBe(true);
    expect(analyzeImpact(py, api as never, ["README.md", "test_app.py", "handler_test.go"]).why).toBe("no app code changed");
  });
  it("runs every flow for global files", () => {
    expect(analyzeImpact(dir, flows, ["package.json"]).allFlows).toBe(true);
    expect(analyzeImpact(dir, flows, ["next.config.mjs"]).allFlows).toBe(true);
  });
  it("runs every flow when a code file can't be traced (conservative)", () => {
    expect(analyzeImpact(dir, flows, ["lib/unused.ts"]).allFlows).toBe(true);
  });
  it("runs nothing for docs and tests only", () => {
    expect(analyzeImpact(dir, flows, ["README.md", "lib/events.test.ts"]).flows).toEqual([]);
  });
  it("uses explicit entries when given", () => {
    const custom = [{ id: "x", path: "/x", ready: "main", entry: ["components/hero.tsx"] }];
    expect(analyzeImpact(dir, custom, ["components/hero.tsx"]).flows).toEqual(["x"]);
  });
  it("counts the start page of an in-app navigation", () => {
    const nav = [{ id: "home-to-about", path: "/about", ready: "main", visit: "navigate" as const, from: "/" }];
    expect(analyzeImpact(dir, nav, ["app/page.tsx"]).flows).toEqual(["home-to-about"]);
    expect(analyzeImpact(dir, nav, ["components/hero.tsx"]).flows).toEqual(["home-to-about"]);
  });
  it("uses the coverage map for files no page imports, and keeps import-graph users", () => {
    const coverage = { schema: 1 as const, sha: "x", createdAt: "", flows: { "event-detail": ["lib/unused.ts"], events: ["lib/db.ts"] } };
    const impact = analyzeImpact(dir, flows, ["lib/unused.ts"], coverage);
    expect(impact).toMatchObject({ flows: ["event-detail"], allFlows: false, why: "coverage map and import graph" });
    expect(analyzeImpact(dir, flows, ["lib/db.ts"], coverage).flows).toEqual(["events", "event-detail"]);
  });
  it("needs no page source for a flow the coverage map has seen", () => {
    const api = [{ id: "api", path: "/api/health", ready: "body" }];
    const coverage = { schema: 1 as const, sha: "x", createdAt: "", flows: { api: ["lib/db.ts"] } };
    expect(analyzeImpact(dir, api, ["lib/db.ts"]).allFlows).toBe(true);
    expect(analyzeImpact(dir, api, ["lib/db.ts"], coverage)).toMatchObject({ flows: ["api"], allFlows: false });
  });
});
