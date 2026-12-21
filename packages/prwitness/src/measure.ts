import { request as httpRequest } from "node:http";
import type pg from "pg";
import type { Browser, Page, Request } from "playwright";
import { launchChromium } from "./browser.js";
import type { Flow, Step } from "./config.js";
import { dbQuery, isDbSpan, type OtelReceiver, type Span } from "./otel.js";
import { connectAdmin } from "./prepare.js";
import { redact } from "./redact.js";

import type { Sample } from "./schema.js";

export type { Sample };

export type Target = { port: number; dbName?: string; otel?: OtelReceiver };

/**
 * "Ready" is when the selector appears. "Interactive" is the first React commit after which the ready element
 * belongs to a hydrated tree. React reports commits to a DevTools hook, also in production builds, so we install
 * a minimal one. It must exist before React loads, hence the init script.
 *
 * __prwitnessArm(path) restarts detection for an in-app navigation: elements already on the start page don't
 * count, the target path must be showing, and the clock starts at the click.
 */
const READY_SCRIPT = (selector: string, empty: string) => `
  const sel = ${JSON.stringify(selector)};
  const emptySel = ${JSON.stringify(empty)};
  // A match inside a loading region (aria-busy="true", the usual skeleton marker) is not real content yet.
  const visible = (s, skip) => [...document.querySelectorAll(s)].find((el) => !skip.has(el) && !el.closest('[aria-busy="true"]')) ?? null;
  const hydrated = (el) => !!el && Object.keys(el).some((k) => k.startsWith("__reactFiber$"));
  let observer = null;
  window.__prwitnessArm = (path) => {
    const skip = new Set(path ? document.querySelectorAll(sel + "," + emptySel) : []);
    const here = () => !path || location.pathname === path;
    window.__prwitnessReady = null;
    window.__prwitnessEmpty = false;
    window.__prwitnessInteractive = null;
    window.__prwitnessStart = path ? null : 0;
    window.__prwitnessCheck = () => (here() ? visible(sel, skip) : null);
    const emptyState = () => (here() ? visible(emptySel, skip) : null);
    if (path) document.addEventListener("click", (e) => { window.__prwitnessStart ??= e.timeStamp; }, { capture: true, once: true });
    observer?.disconnect();
    observer = new MutationObserver(() => {
      if (window.__prwitnessReady !== null) return;
      if (window.__prwitnessCheck()) { window.__prwitnessReady = performance.now(); observer.disconnect(); }
      else if (emptyState()) { window.__prwitnessEmpty = true; observer.disconnect(); }
    });
    observer.observe(document, { childList: true, subtree: true, attributes: true });
  };
  window.__prwitnessReact = false;
  window.__prwitnessArm(null);
  if (!window.__REACT_DEVTOOLS_GLOBAL_HOOK__) {
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      renderers: new Map(), supportsFiber: true, isDisabled: false,
      inject(renderer) { window.__prwitnessReact = true; const id = this.renderers.size + 1; this.renderers.set(id, renderer); return id; },
      onCommitFiberRoot() {
        if (window.__prwitnessInteractive !== null) return;
        const el = window.__prwitnessCheck();
        if (!hydrated(el)) return;
        const now = performance.now();
        // A client-rendered ready element is committed before the MutationObserver callback runs.
        if (window.__prwitnessReady === null) window.__prwitnessReady = now;
        window.__prwitnessInteractive = now;
      },
      onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onScheduleFiberRoot() {}, checkDCE() {},
    };
  }
`;

type PageState = {
  __prwitnessArm: (path: string | null) => void;
  __prwitnessStart: number | null;
  __prwitnessReady: number | null;
  __prwitnessEmpty: boolean;
  __prwitnessInteractive: number | null;
  __prwitnessReact: boolean;
};

/** Replace build hashes, ids and query strings so the same request matches across builds. */
export function normalizeRequest(method: string, url: string): string {
  const u = new URL(url);
  let path = u.pathname
    .replace(/^\/_next\/static\/.+/, "/_next/static/*")
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, "/:uuid")
    .replace(/\/[0-9a-f]{24,}(?=\/|$)/gi, "/:hash");
  if (u.search) path += "?…";
  return `${method} ${path}`;
}

export class Measurer {
  private browser: Browser | null = null;
  private admin: pg.Client | null = null;
  sqlUnavailable: string | null = null;
  browserVersion = "not started (only API flows ran)";
  postgresVersion: string | null = null;

  constructor(private adminUrl?: string) {}

  async open(): Promise<void> {
    if (!this.adminUrl) {
      this.sqlUnavailable = "no database configured";
      return;
    }
    this.admin = await connectAdmin(this.adminUrl);
    const { rows } = await this.admin.query<{ server_version: string }>("show server_version");
    this.postgresVersion = rows[0]?.server_version ?? null;
    try {
      await this.admin.query("create extension if not exists pg_stat_statements");
      await this.admin.query("select 1 from pg_stat_statements limit 1");
    } catch {
      this.sqlUnavailable = "pg_stat_statements is not loaded (add shared_preload_libraries = 'pg_stat_statements')";
    }
  }

  async close(): Promise<void> {
    await this.browser?.close();
    await this.admin?.end();
  }

  /** Started on the first browser visit, so a run of only API flows never needs Chromium. */
  private async ensureBrowser(): Promise<Browser> {
    if (!this.browser) {
      this.browser = (await launchChromium()).browser;
      this.browserVersion = `chromium ${this.browser.version()}`;
    }
    return this.browser;
  }

  async visit(flow: Flow, target: Target): Promise<Sample> {
    const dbOid = await this.dbOid(target.dbName);
    // pg_stat_statements is exact, so traces only count queries when it can't.
    const otel = dbOid === null ? target.otel : undefined;
    // Counting starts here: after before steps, a repeat visit's first load and a navigation's start page.
    const startCounting = async () => {
      if (dbOid !== null) await this.admin!.query("select pg_stat_statements_reset(0, $1, 0)", [dbOid]);
      await otel?.reset();
    };
    let sample: Sample;
    if (flow.request) {
      await startCounting();
      sample = await requestOnce(flow.path, flow.request, target.port);
    } else sample = await this.browse(flow, target, startCounting);
    if (dbOid !== null) await this.readSql(sample, dbOid);
    if (otel) countDbSpans(sample, await otel.take(), otel.instrumented);
    return sample;
  }

  private async browse(flow: Flow, target: Target, startCounting: () => Promise<void>): Promise<Sample> {
    const url = (path: string) => `http://127.0.0.1:${target.port}${path}`;
    const browser = await this.ensureBrowser();
    const context = await browser.newContext(); // fresh state; repeat and navigate warm it up below
    await context.addInitScript(READY_SCRIPT(flow.ready, flow.empty));
    const blocked = (r: Request) => flow.visit === "navigate" && flow.prefetch === false && !!r.headers()["next-router-prefetch"];
    if (flow.visit === "navigate" && flow.prefetch === false)
      await context.route("**/*", (r) => (blocked(r.request()) ? r.abort() : r.continue()));
    const page = await context.newPage();
    const requests: string[] = [];
    const errors: string[] = [];
    page.on("request", (r) => {
      if (!blocked(r)) requests.push(normalizeRequest(r.method(), r.url())); // blocked prefetches never reach the server
    });
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(redact(m.text()).slice(0, 300));
    });
    page.on("pageerror", (e) => errors.push(redact(String(e)).slice(0, 300)));

    const sample: Sample = {
      status: "ok",
      readyMs: null,
      interactiveMs: null,
      ttfbMs: null,
      sqlQueries: null,
      sqlTop: [],
      requests,
      errors,
    };
    try {
      // Not measured: the before steps, the first load of a repeat visit, and the start page of a navigation.
      if (flow.before.length) await runSteps(page, url, flow.before);
      if (flow.visit === "first" && flow.before.length) await clearHttpCache(page);
      if (flow.visit === "repeat") await settle(page, url(flow.path), null);
      if (flow.visit === "navigate") await settle(page, flow.from ? url(flow.from) : null, flow.link!);

      requests.length = 0;
      errors.length = 0;
      await startCounting();
      if (flow.visit === "navigate") {
        await page.evaluate((path) => (window as unknown as PageState).__prwitnessArm(path), flow.path);
        await page.click(flow.link!, { timeout: 20_000 });
      } else {
        const res = await page.goto(url(flow.path), { waitUntil: "commit", timeout: 20_000 });
        if (res && res.status() >= 400) {
          sample.status = "http-error";
          sample.detail = `HTTP ${res.status()}`;
        }
      }
      await page.waitForFunction(
        () => {
          const w = window as unknown as PageState;
          return w.__prwitnessReady !== null || w.__prwitnessEmpty;
        },
        null,
        { timeout: 20_000 },
      );
      if (await page.evaluate(() => (window as unknown as PageState).__prwitnessEmpty)) {
        if (sample.status === "ok") {
          sample.status = "empty";
          sample.detail = `empty state ${flow.empty} shown instead of content`;
        }
      } else if (flow.visit === "navigate") {
        // No document load and no hydration in an in-app navigation: only the click-to-content time.
        const t = await page.evaluate(() => {
          const w = window as unknown as PageState;
          return w.__prwitnessStart === null ? null : w.__prwitnessReady! - w.__prwitnessStart;
        });
        sample.readyMs = t === null ? null : Math.max(0, t);
      } else {
        await page.waitForLoadState("load");
        await waitForHydration(page);
        const timing = await page.evaluate(() => ({
          ready: (window as unknown as PageState).__prwitnessReady,
          interactive: (window as unknown as PageState).__prwitnessInteractive,
          ttfb: (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.responseStart ?? null,
        }));
        sample.readyMs = timing.ready;
        sample.interactiveMs = timing.interactive;
        sample.ttfbMs = timing.ttfb;
      }
    } catch (e) {
      const err = e as Error;
      if (e instanceof StepError) {
        sample.status = "error";
        sample.detail = redact(err.message);
      } else if (sample.status === "ok") {
        sample.status = err.name === "TimeoutError" ? "timeout" : "error";
        sample.detail =
          err.name === "TimeoutError" ? `ready selector ${flow.ready} not found within 20s` : redact(err.message.split("\n")[0] ?? "");
      }
    } finally {
      await context.close();
    }
    return sample;
  }

  private async readSql(sample: Sample, dbOid: number): Promise<void> {
    const { rows } = await this.admin!.query<{ query: string; calls: string }>(
      `select query, calls from pg_stat_statements
        where dbid = $1 and query not ilike '%pg_stat_statements%'
        order by calls desc`,
      [dbOid],
    );
    sample.sqlQueries = rows.reduce((sum, r) => sum + Number(r.calls), 0);
    sample.sqlTop = rows.slice(0, 25).map((r) => ({ calls: Number(r.calls), query: r.query.replace(/\s+/g, " ").trim().slice(0, 160) }));
  }

  private oidCache = new Map<string, number>();
  private async dbOid(name?: string): Promise<number | null> {
    if (!name || !this.admin || this.sqlUnavailable) return null;
    const cached = this.oidCache.get(name);
    if (cached !== undefined) return cached;
    const { rows } = await this.admin.query<{ oid: number }>("select oid from pg_database where datname = $1", [name]);
    if (!rows[0]) return null;
    this.oidCache.set(name, rows[0].oid);
    return rows[0].oid;
  }
}

/** Database spans as SQL queries, grouped by query text like pg_stat_statements. */
export function countDbSpans(sample: Sample, spans: Span[], instrumented: boolean): void {
  if (!instrumented) return; // nothing ever arrived: unknown, not zero
  const calls = new Map<string, number>();
  for (const query of spans.filter(isDbSpan).map((s) => dbQuery(s).slice(0, 160))) calls.set(query, (calls.get(query) ?? 0) + 1);
  sample.sqlQueries = [...calls.values()].reduce((a, b) => a + b, 0);
  sample.sqlTop = [...calls]
    .map(([query, n]) => ({ calls: n, query }))
    .sort((a, b) => b.calls - a.calls)
    .slice(0, 25);
}

/**
 * One HTTP request on a new connection, so every visit pays the same connection cost. ready_ms is the time until
 * the whole body has arrived, ttfb_ms until the response headers.
 */
export function requestOnce(path: string, req: NonNullable<Flow["request"]>, port: number): Promise<Sample> {
  const sample: Sample = {
    status: "ok",
    readyMs: null,
    interactiveMs: null,
    ttfbMs: null,
    sqlQueries: null,
    sqlTop: [],
    requests: [],
    errors: [],
  };
  const fail = (status: Sample["status"], detail: string) => Object.assign(sample, { status, detail: redact(detail) });
  const start = performance.now();
  return new Promise((resolve) => {
    const r = httpRequest(
      { host: "127.0.0.1", port, path, method: req.method, headers: req.headers, agent: false, timeout: 20_000 },
      (res) => {
        sample.ttfbMs = performance.now() - start;
        res.on("data", () => {});
        res.on("end", () => {
          sample.readyMs = performance.now() - start;
          if ((res.statusCode ?? 0) >= 400) fail("http-error", `HTTP ${res.statusCode}`);
          resolve(sample);
        });
        res.on("error", (e) => resolve(fail("error", e.message)));
      },
    );
    r.on("timeout", () => {
      r.destroy();
      resolve(fail("timeout", `no complete response to ${req.method} ${path} within 20s`));
    });
    r.on("error", (e) => resolve(sample.status === "ok" ? fail("error", e.message) : sample));
    r.end(req.body);
  });
}

class StepError extends Error {}

/** Run the flow's before steps. A failing step names itself, so a broken login is not reported as a slow page. */
async function runSteps(page: Page, url: (path: string) => string, steps: Step[]): Promise<void> {
  for (const [i, step] of steps.entries()) {
    try {
      if (step.action === "goto") await page.goto(url(step.target), { waitUntil: "load", timeout: 20_000 });
      else if (step.action === "click") await page.click(step.target, { timeout: 20_000 });
      else if (step.action === "fill") await page.fill(step.target, step.value ?? "", { timeout: 20_000 });
      else if (step.action === "press") await page.press(step.target, step.value ?? "", { timeout: 20_000 });
      else await page.waitForSelector(step.target, { timeout: 20_000 });
    } catch (e) {
      // The value is left out: it may be a password.
      throw new StepError(`before step ${i + 1} (${step.action} ${step.target}) failed: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  await page.waitForLoadState("load");
  await networkQuiet(page, 100, 5_000);
}

/** A first visit is measured with a cold HTTP cache even after before steps; the cookies they set are kept. */
async function clearHttpCache(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.clearBrowserCache");
  await cdp.detach();
}

/** After load, React (if any) has registered with the hook. Hydration that never finishes is not a failed visit. */
async function waitForHydration(page: Page): Promise<void> {
  await page
    .waitForFunction(
      () => {
        const w = window as unknown as PageState;
        return !w.__prwitnessReact || w.__prwitnessInteractive !== null;
      },
      null,
      { timeout: 10_000 },
    )
    .catch(() => {});
}

/**
 * Load a page that is not measured and let it go quiet, the way a user arrives before the measured step:
 * caches filled, prefetches done, and (for navigation) the link hydrated so the click is handled client-side.
 */
/** `url` is null when the before steps already left the browser on the start page. */
async function settle(page: Page, url: string | null, link: string | null): Promise<void> {
  if (url) await page.goto(url, { waitUntil: "load", timeout: 20_000 });
  if (link) await hydratedLink(page, link);
  await networkQuiet(page, 100, 5_000);
}

async function hydratedLink(page: Page, link: string): Promise<void> {
  await page.waitForFunction(
    (selector) => {
      const el = document.querySelector(selector);
      const react = (window as unknown as PageState).__prwitnessReact;
      return !!el && (!react || Object.keys(el).some((k) => k.startsWith("__reactFiber$")));
    },
    link,
    { timeout: 20_000 },
  );
}

/** Resolve once no request has been in flight for `quietMs` (Playwright's networkidle always waits 500 ms). */
function networkQuiet(page: Page, quietMs: number, maxMs: number): Promise<void> {
  return new Promise((resolve) => {
    let inFlight = 0;
    let timer: NodeJS.Timeout | undefined;
    const done = () => {
      clearTimeout(timer);
      clearTimeout(limit);
      page.off("request", start).off("requestfinished", end).off("requestfailed", end);
      resolve();
    };
    const arm = () => {
      clearTimeout(timer);
      if (inFlight === 0) timer = setTimeout(done, quietMs);
    };
    const start = () => {
      inFlight++;
      clearTimeout(timer);
    };
    const end = () => {
      inFlight = Math.max(0, inFlight - 1);
      arm();
    };
    const limit = setTimeout(done, maxMs);
    page.on("request", start).on("requestfinished", end).on("requestfailed", end);
    arm();
  });
}
