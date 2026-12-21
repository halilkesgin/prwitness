import { describe, expect, it } from "vitest";
import { UserError } from "../src/config.js";
import { riskFromHistory } from "../src/risk.js";
import { loadUsage, routeKey, usageReason, usageShare } from "../src/usage.js";
import { makeRepo } from "./fixtures.js";

const flow = (id: string, path: string) => ({ id, path }) as never;
const csv = "path,views,unique_users\n/events,6000,900\n/events/123,1500,40\n/events/77?ref=x,500,3\n/,1500,700\n/account,500,90\n";

describe("routeKey", () => {
  it("treats ids, route params and query strings as the same page", () => {
    for (const p of ["/events/42", "/events/[id]", "/events/:id", "/Events/42/", "/events/42?tab=x"])
      expect(routeKey(p)).toBe("/events/:id");
    expect(routeKey("/u/123e4567-e89b-12d3-a456-426614174000")).toBe("/u/:id");
    expect(routeKey("/")).toBe("/");
  });
});

describe("loadUsage", () => {
  it("reads a CSV export with a header and extra columns", () => {
    const usage = loadUsage(makeRepo({ ".prwitness/usage.csv": csv }).dir)!;
    expect(usage.total).toBe(10000);
    expect(usage.views.get("/events/:id")).toBe(2000);
  });
  it("reads JSON in either shape", () => {
    expect(loadUsage(makeRepo({ ".prwitness/usage.json": '{"/a": 3, "/b": 1}' }).dir)?.total).toBe(4);
    expect(loadUsage(makeRepo({ ".prwitness/usage.json": '[{"path": "/a", "views": 5}]' }).dir)?.total).toBe(5);
  });
  it("is null without a file and names the line of a bad row", () => {
    expect(loadUsage(makeRepo({ "a.txt": "" }).dir)).toBeNull();
    expect(() => loadUsage(makeRepo({ ".prwitness/usage.csv": "/a,1\n/b,lots\n" }).dir)).toThrow(UserError);
    expect(() => loadUsage(makeRepo({ ".prwitness/usage.csv": "/a,1\n/b,lots\n" }).dir)).toThrow(/usage\.csv:2 views must be a number/);
  });
});

describe("usage as a risk reason", () => {
  const usage = () => loadUsage(makeRepo({ ".prwitness/usage.csv": csv }).dir)!;
  it("counts each page once, however many flows visit it", () => {
    const { share, pages } = usageShare(usage(), [
      flow("events", "/events"),
      flow("events-repeat", "/events"),
      flow("detail", "/events/1"),
    ]);
    expect(share).toBe(0.8);
    expect(pages).toEqual([
      ["/events", 6000],
      ["/events/:id", 2000],
    ]);
  });
  it("fires only for pages with a large share of views, and raises the tier", () => {
    const reason = usageReason(usage(), [flow("events", "/events")]);
    expect(reason).toBe("the affected pages get 60% of page views (/events; .prwitness/usage.csv)");
    expect(usageReason(usage(), [flow("account", "/account")])).toBeNull();
    expect(riskFromHistory([], [], null, () => true, [reason!]).tier).toBe("medium");
  });
});
