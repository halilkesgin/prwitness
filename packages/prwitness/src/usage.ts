import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR, type Flow, UserError } from "./config.js";

/**
 * Optional page views per path, exported from analytics the team already has (PostHog, an OpenTelemetry backend,
 * server logs). PRWitness only reads the file: it never calls those services and never collects usage itself.
 */
export const USAGE_FILES = [join(CONFIG_DIR, "usage.csv"), join(CONFIG_DIR, "usage.json")];

/** Pages that get at least this share of all views make a change to them worth more attention. */
export const BUSY_SHARE = 0.2;

export type Usage = { file: string; views: Map<string, number>; total: number };

export function loadUsage(repo: string): Usage | null {
  const file = USAGE_FILES.find((f) => existsSync(join(repo, f)));
  if (!file) return null;
  const text = readFileSync(join(repo, file), "utf8");
  const rows = file.endsWith(".json") ? jsonRows(text, file) : csvRows(text, file);
  const views = new Map<string, number>();
  for (const [path, n] of rows) views.set(routeKey(path), (views.get(routeKey(path)) ?? 0) + n);
  return { file, views, total: [...views.values()].reduce((a, b) => a + b, 0) };
}

/** `path,views` per line, header optional. Extra columns are ignored, so most analytics exports work as they are. */
function csvRows(text: string, file: string): Array<[string, number]> {
  return text
    .split(/\r?\n/)
    .map((line, i) => [line.split(",").map((c) => c.trim().replace(/^"|"$/g, "")), i + 1] as const)
    .filter(([cells]) => cells[0])
    .flatMap(([[path = "", views = ""], line]) => {
      const n = Number(views);
      if (!path.startsWith("/")) {
        if (line === 1) return []; // header
        throw new UserError(`${file}:${line} expected "path,views" with a path starting with /`);
      }
      if (!Number.isFinite(n) || n < 0) throw new UserError(`${file}:${line} views must be a number, got '${views}'`);
      return [[path, n] as [string, number]];
    });
}

/** `{"/events": 1200}` or `[{"path": "/events", "views": 1200}]`. */
function jsonRows(text: string, file: string): Array<[string, number]> {
  const data = JSON.parse(text) as unknown;
  const rows = Array.isArray(data)
    ? data.map((r: { path?: unknown; views?: unknown }) => [r.path, r.views])
    : Object.entries(data as Record<string, unknown>);
  return rows.map(([path, views]) => {
    if (typeof path !== "string" || !path.startsWith("/") || typeof views !== "number" || views < 0)
      throw new UserError(`${file}: expected {"/path": views} or [{"path": "/path", "views": n}]`);
    return [path, views];
  });
}

/**
 * The same page however it's written: /events/42, /events/[id] and /events/:id all become /events/:id.
 * Query strings, trailing slashes and case don't matter.
 */
export function routeKey(path: string): string {
  const clean = path.split(/[?#]/)[0]!.replace(/\/+$/, "").toLowerCase() || "/";
  return clean
    .split("/")
    .map((s) => (/^\d+$|^[0-9a-f]{8}-[0-9a-f-]{27}$|^[0-9a-f]{16,}$|^\[.+\]$|^:.+$/.test(s) ? ":id" : s))
    .join("/");
}

/** The share of all views that the affected flows' pages get, each page counted once. */
export function usageShare(usage: Usage, flows: Flow[]): { share: number; pages: Array<[string, number]> } {
  const pages = [...new Set(flows.map((f) => routeKey(f.path)))]
    .map((key) => [key, usage.views.get(key) ?? 0] as [string, number])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
  const share = usage.total ? pages.reduce((sum, [, n]) => sum + n, 0) / usage.total : 0;
  return { share, pages };
}

/** A risk reason when the change reaches pages that get a large share of real traffic, else null. */
export function usageReason(usage: Usage, affected: Flow[]): string | null {
  const { share, pages } = usageShare(usage, affected);
  if (share < BUSY_SHARE) return null;
  const names = pages.slice(0, 3).map(([p]) => p);
  return `the affected pages get ${Math.round(share * 100)}% of page views (${names.join(", ")}${pages.length > 3 ? ", …" : ""}; ${usage.file})`;
}
