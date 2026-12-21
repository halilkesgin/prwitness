import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import type { Flow } from "./config.js";
import type { CoverageMap } from "./coverage.js";

const CODE_EXT = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];

/** Source and server templates in any language. The import graph reads only JS and TS; the rest needs `entry` or coverage. */
const SOURCE =
  /\.(?:[cm]?[jt]sx?|py|go|rb|java|kt|kts|scala|rs|php|cs|fs|swift|ex|exs|heex|erl|clj|dart|lua|sql|vue|svelte|astro|html?|erb|haml|slim|jinja2?|j2|twig|hbs|ejs|mustache|liquid)$/i;
export const isSourceFile = (file: string) => SOURCE.test(file);
// A route handler (app/api/x/route.ts) answers the URL the same way a page does, for API flows.
const PAGE_FILE = /^(page|route)\.(tsx|ts|jsx|js)$/;
const ROUTE_LEVEL_FILES = /^(layout|template|loading|error|not-found)\.(tsx|ts|jsx|js)$/;

/** Files that can change every page at once. A change here runs all flows. */
const GLOBAL_FILE =
  /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|tsconfig\.json|next\.config\.[cm]?[jt]s|middleware\.[jt]s|proxy\.[jt]s|instrumentation\.[jt]s|\.env[^/]*|postcss\.config\.[cm]?[jt]s|tailwind\.config\.[cm]?[jt]s)$/;

import type { Impact } from "./schema.js";

export type { Impact };

/**
 * Decide which flows a set of changed files can affect.
 * A file affects a flow if the flow ran it on the base build (coverage map, when one was recorded) or if the flow's
 * page imports it. Conservative by design: if a changed code file can't be traced to any flow, every flow runs.
 */
export function analyzeImpact(repo: string, flows: Flow[], changed: string[], coverage: CoverageMap | null = null): Impact {
  const all = (why: string): Impact => ({ flows: flows.map((f) => f.id), reason: {}, allFlows: true, why });

  const global = changed.find((f) => GLOBAL_FILE.test(f) || f.startsWith("public/"));
  if (global) return all(`${global} affects every page`);

  const code = changed.filter((f) => isSourceFile(f) && !isTestFile(f));
  if (!code.length) return { flows: [], reason: {}, allFlows: false, why: "no app code changed" };

  const graph = new ImportGraph(repo);
  const reach = new Map<string, Set<string>>(); // flow id -> files it imports or ran
  for (const flow of flows) {
    const ran = coverage?.flows[flow.id];
    // A flow also runs the pages its before steps open (a login page) and the page a navigation starts from.
    const gotos = (flow.before ?? []).filter((s) => s.action === "goto").map((s) => s.target);
    const paths = [...new Set([...gotos, ...(flow.from ? [flow.from] : []), flow.path])];
    const found = paths.map((p) => nextAppRouterEntries(repo, p));
    const entries = flow.entry ?? found.flat();
    if (!flow.entry && !ran && found.some((e) => !e.length))
      return all(`could not find the source of flow ${flow.id} (${paths.join(" → ")}); set flows[].entry`);
    reach.set(flow.id, new Set([...graph.reachable(entries), ...(ran ?? [])]));
  }

  const affected = new Set<string>();
  const reason: Record<string, string> = {};
  for (const file of code) {
    const users = flows.filter((f) => reach.get(f.id)!.has(file)).map((f) => f.id);
    if (!users.length) return all(`${file} is not run or imported by any flow`);
    for (const id of users) {
      affected.add(id);
      reason[id] ??= file;
    }
  }
  return {
    flows: flows.map((f) => f.id).filter((id) => affected.has(id)),
    reason,
    allFlows: false,
    why: coverage ? "coverage map and import graph" : "import graph",
  };
}

/** JS/TS, plus the usual Python, Go and Ruby test file names. */
export function isTestFile(file: string): boolean {
  return (
    /(\.|\/)(test|spec)\.[cm]?[jt]sx?$/.test(file) ||
    file.includes("__tests__/") ||
    /(^|\/)test_[^/]+\.py$|_test\.(py|go)$|_spec\.rb$|(^|\/)spec\/.+\.rb$/.test(file)
  );
}

// ---------- Next.js App Router: URL path -> page + layouts ----------

export function nextAppRouterEntries(repo: string, urlPath: string): string[] {
  for (const appDir of ["app", "src/app"]) {
    const root = join(repo, appDir);
    if (!existsSync(root)) continue;
    const page = findPage(root, urlPath.split("?")[0]!.split("/").filter(Boolean));
    if (!page) continue;
    const files = [page];
    // Layouts wrap pages only; a route handler's response never passes through them.
    for (let dir = dirname(page); !/^route\./.test(basename(page)); dir = dirname(dir)) {
      for (const name of safeReaddir(dir)) if (ROUTE_LEVEL_FILES.test(name)) files.push(join(dir, name));
      if (dir === root) break;
    }
    return files.map((f) => relative(repo, f).split(sep).join("/"));
  }
  return [];
}

function findPage(dir: string, segments: string[]): string | null {
  const entries = safeReaddir(dir);
  if (!segments.length) {
    const page = entries.find((n) => PAGE_FILE.test(n));
    if (page) return join(dir, page);
  }
  // Route groups "(name)" don't consume a URL segment.
  for (const name of entries.filter((n) => /^\(.+\)$/.test(n))) {
    const found = findPage(join(dir, name), segments);
    if (found) return found;
  }
  if (!segments.length) return null;
  const [head, ...rest] = segments;
  const dirs = entries.filter((n) => isDir(join(dir, n)));
  const literal = dirs.find((n) => n === head);
  if (literal) {
    const found = findPage(join(dir, literal), rest);
    if (found) return found;
  }
  for (const name of dirs.filter((n) => /^\[[^.\]]+\]$/.test(n))) {
    const found = findPage(join(dir, name), rest);
    if (found) return found;
  }
  for (const name of dirs.filter((n) => /^\[\[?\.\.\..+\]\]?$/.test(n))) {
    const found = findPage(join(dir, name), []);
    if (found) return found;
  }
  return null;
}

// ---------- import graph (regex based, good enough for routing decisions) ----------

const IMPORT_RE =
  /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g;

class ImportGraph {
  private aliases: Array<{ prefix: string; targets: string[] }>;
  private cache = new Map<string, string[]>();

  constructor(private repo: string) {
    this.aliases = readTsconfigAliases(repo);
  }

  reachable(entries: string[]): Set<string> {
    const seen = new Set<string>();
    const stack = [...entries];
    while (stack.length) {
      const file = stack.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      stack.push(...this.importsOf(file));
    }
    return seen;
  }

  private importsOf(file: string): string[] {
    const cached = this.cache.get(file);
    if (cached) return cached;
    let source = "";
    try {
      source = readFileSync(join(this.repo, file), "utf8");
    } catch {
      // deleted or unreadable
    }
    const result: string[] = [];
    for (const m of source.matchAll(IMPORT_RE)) {
      const spec = m[1] ?? m[2] ?? m[3] ?? m[4];
      if (!spec) continue;
      const resolved = this.resolve(file, spec);
      if (resolved) result.push(resolved);
    }
    this.cache.set(file, result);
    return result;
  }

  private resolve(from: string, spec: string): string | null {
    let candidates: string[] = [];
    if (spec.startsWith(".")) candidates = [join(dirname(from), spec)];
    else {
      for (const { prefix, targets } of this.aliases) {
        if (spec.startsWith(prefix)) candidates.push(...targets.map((t) => join(t, spec.slice(prefix.length))));
      }
    }
    for (const base of candidates) {
      const stripped = base.replace(/\.(js|jsx|mjs|cjs)$/, "");
      for (const candidate of [base, ...CODE_EXT.map((e) => `${stripped}${e}`), ...CODE_EXT.map((e) => join(base, `index${e}`))]) {
        const abs = join(this.repo, candidate);
        if (existsSync(abs) && !isDir(abs)) return candidate.split(sep).join("/");
      }
    }
    return null; // a package or something we can't see; ignore
  }
}

function readTsconfigAliases(repo: string): Array<{ prefix: string; targets: string[] }> {
  for (const name of ["tsconfig.json", "jsconfig.json"]) {
    const file = join(repo, name);
    if (!existsSync(file)) continue;
    try {
      // tsconfig allows comments and trailing commas
      const text = stripJsonComments(readFileSync(file, "utf8")).replace(/,(\s*[}\]])/g, "$1");
      const opts = JSON.parse(text).compilerOptions ?? {};
      const baseUrl: string = opts.baseUrl ?? ".";
      return Object.entries((opts.paths ?? {}) as Record<string, string[]>).map(([key, targets]) => ({
        prefix: key.replace(/\*$/, ""),
        targets: targets.map((t) => join(baseUrl, t.replace(/\*$/, ""))),
      }));
    } catch {
      return [];
    }
  }
  return [];
}

/** Remove // and /* *\/ comments from JSON, leaving string contents (like "**\/*.ts") alone. */
export function stripJsonComments(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2);
      if (i === -1) break;
      i++;
    } else out += c;
  }
  return out;
}

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}
