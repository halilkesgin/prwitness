import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { workRoot } from "./prepare.js";

/**
 * Which source files each flow executes on the server, recorded on a base build and cached by its commit SHA.
 * Impact analysis reads it on later runs against the same base.
 */
export type CoverageMap = { schema: 1; sha: string; createdAt: string; flows: Record<string, string[]> };

const CODE_FILE = /\.(tsx?|jsx?|mjs|cjs|mts|cts)$/;

export function coverageMapFile(repo: string, sha: string): string {
  return join(workRoot(repo), "coverage", `${sha}.json`);
}

export function loadCoverageMap(repo: string, sha: string): CoverageMap | null {
  try {
    const map = JSON.parse(readFileSync(coverageMapFile(repo, sha), "utf8")) as CoverageMap;
    return map.schema === 1 && map.sha === sha ? map : null;
  } catch {
    return null;
  }
}

export function saveCoverageMap(repo: string, map: CoverageMap): void {
  const file = coverageMapFile(repo, map.sha);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(map));
}

// ---------- collecting V8 coverage from a running server ----------

// Loaded into every Node process of the server with --require. NODE_V8_COVERAGE only writes at exit, so the hook
// polls a counter file and calls v8.takeCoverage(), which writes what ran so far and resets the counters. A file,
// not a signal: `sh` and `npm` sit in the same process group and would die from a signal they don't handle.
const HOOK = `
const fs = require("node:fs"), path = require("node:path"), v8 = require("node:v8");
const dir = process.env.PRWITNESS_COVERAGE_CONTROL;
if (dir) {
  let seen = 0;
  try { fs.writeFileSync(path.join(dir, "pid-" + process.pid), ""); } catch {}
  setInterval(() => {
    let n = 0;
    try { n = Number(fs.readFileSync(path.join(dir, "take"), "utf8")); } catch {}
    if (n > seen) { seen = n; v8.takeCoverage(); fs.writeFileSync(path.join(dir, "ack-" + process.pid), String(n)); }
  }, 25).unref();
}
`;

export type V8Range = { startOffset: number; endOffset: number; count: number };
export type V8Script = { url: string; functions: Array<{ ranges: V8Range[] }> };

export class CoverageRecorder {
  private takes = 0;
  private readonly out: string;
  private readonly control: string;

  constructor(dir: string) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); // a previous server may still be exiting
    this.out = join(dir, "v8");
    this.control = join(dir, "control");
    mkdirSync(this.out, { recursive: true });
    mkdirSync(this.control, { recursive: true });
    writeFileSync(join(dir, "hook.cjs"), HOOK);
  }

  env(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const hook = join(dirname(this.out), "hook.cjs");
    return {
      NODE_V8_COVERAGE: this.out,
      PRWITNESS_COVERAGE_CONTROL: this.control,
      NODE_OPTIONS: `${base.NODE_OPTIONS ?? ""} --require ${JSON.stringify(hook)}`.trim(),
    };
  }

  /** Everything that ran since the last take, from every live process that loaded the hook. */
  async take(timeoutMs = 15_000): Promise<V8Script[]> {
    const n = ++this.takes;
    writeFileSync(join(this.control, "take"), String(n));
    const deadline = Date.now() + timeoutMs;
    while (!this.allAcked(n)) {
      if (Date.now() > deadline) throw new Error("server did not write its coverage in time");
      await sleep(25);
    }
    const scripts: V8Script[] = [];
    for (const name of readdirSync(this.out)) {
      const file = join(this.out, name);
      try {
        scripts.push(...(JSON.parse(readFileSync(file, "utf8")) as { result: V8Script[] }).result);
      } catch {
        // half-written by a process that is exiting; its code ran before the visit
      }
      rmSync(file, { force: true });
    }
    return scripts;
  }

  private allAcked(n: number): boolean {
    const pids = readdirSync(this.control)
      .filter((f) => f.startsWith("pid-"))
      .map((f) => Number(f.slice(4)))
      .filter(alive);
    if (!pids.length) return false;
    return pids.every((pid) => {
      try {
        return Number(readFileSync(join(this.control, `ack-${pid}`), "utf8")) >= n;
      } catch {
        return false;
      }
    });
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// ---------- V8 coverage -> source files ----------

/**
 * The app's own source files (relative to `root`) with code that ran. Bundled output is traced back through its
 * source maps; a script without one counts as itself.
 */
export function executedSources(scripts: V8Script[], dir: string): Set<string> {
  const root = realpathSync(dir); // V8 reports real paths (macOS: /var is /private/var)
  const found = new Set<string>();
  for (const script of scripts) {
    if (!script.url.startsWith("file:")) continue;
    const ranges = script.functions.flatMap((f) => f.ranges);
    if (!ranges.some((r) => r.count > 0) || script.url.includes("/node_modules/")) continue;
    let path: string;
    let code: string;
    try {
      path = realpathSync(fileURLToPath(script.url));
      code = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    if (!inApp(root, path)) continue;
    const map = readSourceMap(path, code);
    if (!map) {
      if (CODE_FILE.test(path) && !path.split(sep).includes(".next")) found.add(toRepoPath(root, path));
      continue;
    }
    const lineStarts = [0];
    for (let i = 0; i < code.length; i++) if (code.charCodeAt(i) === 10) lineStarts.push(i + 1);
    for (const seg of segments(map.map, dirname(map.file), root)) {
      if (!inApp(root, seg.source) || !CODE_FILE.test(seg.source)) continue;
      const rel = toRepoPath(root, seg.source);
      if (found.has(rel)) continue;
      const offset = (lineStarts[seg.line] ?? Number.POSITIVE_INFINITY) + seg.column;
      if (countAt(ranges, offset) > 0) found.add(rel);
    }
  }
  return found;
}

/** V8 ranges nest; the innermost one that contains the offset holds its execution count. */
export function countAt(ranges: V8Range[], offset: number): number {
  let best: V8Range | null = null;
  for (const r of ranges) {
    if (r.startOffset <= offset && offset < r.endOffset && (!best || r.endOffset - r.startOffset < best.endOffset - best.startOffset))
      best = r;
  }
  return best?.count ?? 0;
}

function inApp(root: string, path: string): boolean {
  const rel = relative(root, path);
  return !!rel && !rel.startsWith("..") && !isAbsolute(rel) && !rel.split(sep).includes("node_modules");
}

function toRepoPath(root: string, path: string): string {
  return relative(root, path).split(sep).join("/");
}

type RawMap = {
  sources?: Array<string | null>;
  sourceRoot?: string;
  mappings?: string;
  sections?: Array<{ offset: { line: number; column: number }; map: RawMap }>;
};

function readSourceMap(scriptPath: string, code: string): { map: RawMap; file: string } | null {
  const ref = /\/\/[#@] sourceMappingURL=(\S+)\s*$/.exec(code.slice(-4096))?.[1];
  try {
    if (ref?.startsWith("data:")) {
      const comma = ref.indexOf(",");
      const body = ref.slice(comma + 1);
      const text = ref.slice(0, comma).endsWith(";base64") ? Buffer.from(body, "base64").toString("utf8") : decodeURIComponent(body);
      return { map: JSON.parse(text), file: scriptPath };
    }
    const file = ref ? resolve(dirname(scriptPath), decodeURIComponent(ref)) : `${scriptPath}.map`;
    if (!existsSync(file)) return null;
    return { map: JSON.parse(readFileSync(file, "utf8")), file };
  } catch {
    return null;
  }
}

/** Every mapping segment of a source map (index maps included) as generated line/column → absolute source path. */
export function* segments(
  map: RawMap,
  mapDir: string,
  root: string,
  lineOffset = 0,
  columnOffset = 0,
): Generator<{ line: number; column: number; source: string }> {
  if (map.sections) {
    for (const s of map.sections)
      yield* segments(
        s.map,
        mapDir,
        root,
        lineOffset + s.offset.line,
        s.offset.line === 0 ? columnOffset + s.offset.column : s.offset.column,
      );
    return;
  }
  const sources = (map.sources ?? []).map((s) => (s === null ? "" : sourcePath(mapDir, root, map.sourceRoot ?? "", s)));
  let line = 0;
  let source = 0;
  let pos = 0;
  const text = map.mappings ?? "";
  while (pos < text.length) {
    let column = 0;
    const end = text.indexOf(";", pos) === -1 ? text.length : text.indexOf(";", pos);
    while (pos < end) {
      const fields: number[] = [];
      while (pos < end && text[pos] !== ",") {
        const [value, next] = readVlq(text, pos);
        fields.push(value);
        pos = next;
      }
      pos++; // the comma (or one past the end of the line)
      if (!fields.length) continue;
      column += fields[0]!;
      if (fields.length < 4) continue; // no source
      source += fields[1]!;
      const path = sources[source];
      if (path) yield { line: line + lineOffset, column: line === 0 ? column + columnOffset : column, source: path };
    }
    pos = end + 1;
    line++;
  }
}

function sourcePath(mapDir: string, root: string, sourceRoot: string, source: string): string {
  if (source.startsWith("file://")) return fileURLToPath(source);
  // Bundlers name sources by scheme. Only "[project]/…" (Turbopack) and "./…" (webpack) are the app's own files;
  // the rest is the bundler's runtime.
  const scheme = /^(?:turbopack|webpack):\/\/[^/]*\/(.*)$/.exec(source);
  if (scheme) {
    const own = /^(?:\[project\]\/|\.\/)(.*)$/.exec(scheme[1]!);
    return own ? resolve(root, decode(own[1]!)) : "";
  }
  return resolve(mapDir, sourceRoot, decode(source));
}

/** Source map sources are URLs: "app/events/%5Bid%5D/page.tsx". */
function decode(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function readVlq(text: string, start: number): [number, number] {
  let result = 0;
  let shift = 0;
  let pos = start;
  for (;;) {
    const digit = B64.indexOf(text[pos++]!);
    if (digit < 0) throw new Error(`bad source map mapping at ${start}`);
    result += (digit & 31) << shift;
    shift += 5;
    if (!(digit & 32)) break;
  }
  return [result & 1 ? -(result >>> 1) : result >>> 1, pos];
}
