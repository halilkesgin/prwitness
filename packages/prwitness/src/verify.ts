import { rmSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { analyzeFlow, applyIntent, assignIds, FLAGGED, type FlowSamples, intentFlows, testEditFindings } from "./analyze.js";
import { ensureChromium } from "./browser.js";
import { type Config, type Evidence, type Flow, loadConfig, loadIntent, loadPolicy, UserError } from "./config.js";
import { CoverageRecorder, executedSources, loadCoverageMap, saveCoverageMap } from "./coverage.js";
import { changedFiles, type Revision, resolveRef, snapshotWorkingTree } from "./git.js";
import { analyzeImpact } from "./impact.js";
import { Measurer } from "./measure.js";
import { OtelReceiver } from "./otel.js";
import { type Prepared, prepare, startServer, workRoot } from "./prepare.js";
import { progress, stopAll } from "./proc.js";
import { readProvenance } from "./provenance.js";
import { RUN_SCHEMA, type RunRecord } from "./report.js";
import { assessRisk } from "./risk.js";
import { connectSql } from "./sql.js";
import { saveRun } from "./store.js";
import { loadUsage, usageReason } from "./usage.js";

export type VerifyOptions = {
  base?: string;
  head?: string;
  flows?: string[];
  allFlows?: boolean;
  intent?: string;
  rounds?: number;
};

export async function verify(repo: string, opts: VerifyOptions): Promise<RunRecord> {
  const config = loadConfig(repo);
  const policy = loadPolicy(repo);
  const baseRef = opts.base ?? config.defaultBase;
  const base: Revision = { label: baseRef, sha: resolveRef(repo, baseRef), snapshot: false };
  const head: Revision = opts.head ? { label: opts.head, sha: resolveRef(repo, opts.head), snapshot: false } : snapshotWorkingTree(repo);

  const intent = opts.intent ? loadIntent(opts.intent, repo) : null;
  const changed = changedFiles(repo, base.sha, head.sha);
  const provenance = provenanceOrNull(repo, base.sha, head.sha);
  // Impact by imports and coverage, before the policy can widen it: usage weighs only what the change reaches.
  const coverage = loadCoverageMap(repo, base.sha);
  const graphImpact = opts.flows?.length ? null : analyzeImpact(repo, config.flows, changed, coverage);
  const busy = busyReason(repo, config.flows, opts.flows ?? graphImpact?.flows ?? []);
  const risk = riskOrNull(repo, base.sha, changed, provenance, busy ? [busy] : []);
  // The policy adds evidence for riskier changes; explicit flags still decide.
  const evidence = (risk && policy?.[risk.tier]) || {};
  const rounds = opts.rounds ?? evidence.rounds ?? config.rounds;
  const policyAllFlows = !opts.flows?.length && !opts.allFlows && !!evidence.allFlows;
  if (risk) risk.policy = describeEvidence(evidence, opts);

  // Which flows to run: explicit list > --all-flows > impact analysis, plus anything the intent mentions.
  const byId = new Map(config.flows.map((f) => [f.id, f]));
  for (const id of opts.flows ?? [])
    if (!byId.has(id)) throw new UserError(`unknown flow '${id}'. Known flows: ${[...byId.keys()].join(", ")}`);
  const impact = opts.flows?.length
    ? { flows: opts.flows, reason: {}, allFlows: false, why: "--flows" }
    : opts.allFlows || policyAllFlows
      ? {
          flows: config.flows.map((f) => f.id),
          reason: {},
          allFlows: true,
          why: opts.allFlows ? "--all-flows" : `policy.yaml: risk ${risk!.tier}`,
        }
      : graphImpact!;
  const selected = new Set([...impact.flows, ...(intent ? intentFlows(intent, config.flows) : [])]);
  const flows: Flow[] = config.flows.filter((f) => selected.has(f.id));

  const findings = testEditFindings(repo, base.sha, head.sha, changed);
  const samples: Record<string, FlowSamples> = {};
  let baseBuild: number | null = null;
  let headBuild: number | null = null;
  let sqlUnavailable: string | null = null;
  let sqlSource: "pg_stat_statements" | "performance_schema" | "opentelemetry" | null = null;
  const receivers: OtelReceiver[] = [];
  let browserVersion = "not started (no flows ran)";
  let databaseVersion: string | null = null;
  let baseLock: string | null = null;
  let headLock: string | null = null;

  if (flows.length) {
    const measurer = new Measurer(config.database);
    if (flows.some((f) => f.visit !== "api")) await ensureChromium();
    // Fail before minutes of installs and builds, not after.
    if (config.database) await (await connectSql(config.database.kind, config.database.adminUrl)).close();
    try {
      const pBase = await prepare(repo, config, "base", base);
      const pHead = await prepare(repo, config, "head", head);
      baseBuild = pBase.buildMs;
      headBuild = pHead.buildMs;
      baseLock = pBase.lockHash;
      headLock = pHead.lockHash;
      progress("starting servers: base A, base B, head");
      // One receiver per server, so each arm's spans are its own.
      if (config.otel) receivers.push(...(await Promise.all([0, 1, 2].map(() => OtelReceiver.start()))));
      // app.env still wins, for example OTEL_EXPORTER_OTLP_PROTOCOL: http/json.
      const otelEnv = (i: number, name: string) => (receivers[i] ? { ...receivers[i].env(`prwitness-${name}`), ...config.app.env } : {});
      const [a, b, h] = await Promise.all([
        startServer(pBase, config, otelEnv(0, "base-a")),
        startServer(pBase, config, otelEnv(1, "base-b")),
        startServer(pHead, config, otelEnv(2, "head")),
      ]);
      await measurer.open();
      sqlSource = measurer.sqlSource ?? (config.otel ? "opentelemetry" : null);
      sqlUnavailable = sqlSource ? null : measurer.sqlUnavailable;
      databaseVersion = measurer.databaseVersion;
      const targets = {
        A: { port: a.port, dbName: pBase.dbName, otel: receivers[0] },
        B: { port: b.port, dbName: pBase.dbName, otel: receivers[1] },
        H: { port: h.port, dbName: pHead.dbName, otel: receivers[2] },
      };
      // Rotate the order every round so drift (thermal, caches, background load) hits every arm equally.
      const orders = [
        ["A", "H", "B"],
        ["H", "B", "A"],
        ["B", "A", "H"],
      ] as const;
      for (const flow of flows) {
        const s: FlowSamples = { A: [], B: [], H: [] };
        for (let round = 0; round < config.warmup + rounds; round++) {
          for (const arm of orders[round % 3]!) {
            const sample = await measurer.visit(flow, targets[arm]);
            if (round >= config.warmup) s[arm].push(sample);
          }
        }
        progress(`${flow.id}: ${rounds} rounds done`);
        samples[flow.id] = s;
        findings.push(...analyzeFlow(flow, s, config.minMs, sqlUnavailable ?? noSpans(sqlSource, s)));
      }
      browserVersion = measurer.browserVersion;
      if (!loadCoverageMap(repo, base.sha)) await recordCoverageMap(repo, config, pBase, measurer);
    } finally {
      await measurer.close().catch(() => {});
      stopAll();
      await Promise.all(receivers.map((r) => r.close()));
    }
  }

  const classified = assignIds(applyIntent(findings, intent));
  const failed = classified.some((f) => FLAGGED.includes(f.verdict));
  const run: RunRecord = {
    schema: RUN_SCHEMA,
    id: new Date().toISOString().replace(/[:.]/g, "-"),
    createdAt: new Date().toISOString(),
    result: failed ? "fail" : "pass",
    base: { label: base.label, sha: base.sha, buildMs: baseBuild, lockHash: baseLock },
    head: { label: head.label, sha: head.sha, snapshot: head.snapshot, buildMs: headBuild, lockHash: headLock },
    settings: { rounds, warmup: config.warmup, minMs: config.minMs },
    changedFiles: changed,
    impact: { ...impact, ran: flows.map((f) => f.id), skipped: config.flows.filter((f) => !selected.has(f.id)).map((f) => f.id) },
    provenance,
    risk,
    intent: intent && { file: intent.file, change: intent.change, notes: intent.expect.flatMap((r) => ("note" in r ? [r.note] : [])) },
    env: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpus: cpus().length,
      browser: browserVersion,
      postgres: databaseVersion?.startsWith("postgres ") ? databaseVersion.slice(9) : null,
      database: databaseVersion,
      sqlSource,
    },
    findings: classified,
    samples,
  };
  saveRun(repo, run);
  return run;
}

/**
 * Record which source files each flow runs on the base build, for impact analysis on later runs against the same
 * base. One fresh server per flow: module-level code runs once per process, so a shared server would credit it to
 * whichever flow came first. A failure here costs only precision later, so it never fails the run.
 */
async function recordCoverageMap(repo: string, config: Config, p: Prepared, measurer: Measurer): Promise<void> {
  progress("recording which files each flow runs (coverage map)");
  const tmp = join(workRoot(repo), "coverage", "tmp");
  const flows: Record<string, string[]> = {};
  try {
    for (const [i, flow] of config.flows.entries()) {
      const recorder = new CoverageRecorder(join(tmp, String(i)));
      const server = await startServer(p, config, recorder.env(p.env));
      try {
        await recorder.take(); // startup and the health check are not part of the flow
        await measurer.visit(flow, { port: server.port, dbName: p.dbName });
        flows[flow.id] = [...executedSources(await recorder.take(), p.dir)].sort();
      } finally {
        server.stop();
      }
    }
    saveCoverageMap(repo, { schema: 1, sha: p.revision.sha, createdAt: new Date().toISOString(), flows });
  } catch (e) {
    progress(`coverage map skipped: ${(e as Error).message.split("\n")[0]}`);
  } finally {
    // Stopped servers may still be writing coverage files as they exit; a leftover temp dir must not fail the run.
    try {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (e) {
      progress(`could not remove ${tmp}: ${(e as Error).message.split("\n")[0]}`);
    }
  }
}

/** Traces count queries only if the app sends them. Without a single span the count is unknown, not zero. */
function noSpans(source: string | null, s: FlowSamples): string | null {
  if (source !== "opentelemetry" || [...s.A, ...s.B, ...s.H].some((x) => x.sqlQueries !== null)) return null;
  return "no OpenTelemetry traces received: instrument the app and export OTLP over HTTP (see README, probes.otel)";
}

/** Authorship is context for a reader, never a reason for a run to fail. */
function provenanceOrNull(repo: string, base: string, head: string) {
  try {
    return readProvenance(repo, base, head);
  } catch (e) {
    progress(`authorship not read: ${(e as Error).message.split("\n")[0]}`);
    return null;
  }
}

/** Usage is optional context: a broken export is reported and skipped, never a failed run. */
function busyReason(repo: string, flows: Flow[], affected: string[]): string | null {
  try {
    const usage = loadUsage(repo);
    return (
      usage &&
      usageReason(
        usage,
        flows.filter((f) => affected.includes(f.id)),
      )
    );
  } catch (e) {
    progress(`usage not read: ${(e as Error).message.split("\n")[0]}`);
    return null;
  }
}

function riskOrNull(repo: string, base: string, changed: string[], provenance: RunRecord["provenance"], extra: string[]) {
  try {
    return assessRisk(repo, base, changed, provenance, extra);
  } catch (e) {
    progress(`risk not assessed: ${(e as Error).message.split("\n")[0]}`);
    return null;
  }
}

function describeEvidence(evidence: Evidence, opts: VerifyOptions): string | null {
  const parts = [
    ...(evidence.rounds && opts.rounds === undefined ? [`${evidence.rounds} rounds`] : []),
    ...(evidence.allFlows && !opts.flows?.length && !opts.allFlows ? ["all flows"] : []),
  ];
  return parts.length ? parts.join(", ") : null;
}
