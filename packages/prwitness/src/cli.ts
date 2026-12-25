#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Command, Option } from "commander";
import { ensureChromium } from "./browser.js";
import { loadConfig, loadIntent, parseRounds, UserError } from "./config.js";
import { loadCoverageMap } from "./coverage.js";
import { changedFiles, repoRoot, resolveRef, snapshotWorkingTree } from "./git.js";
import { analyzeImpact } from "./impact.js";
import { init } from "./init.js";
import { errorText } from "./proc.js";
import { type RunRecord, renderAgent, renderFinding, renderMarkdown } from "./report.js";
import { runJsonSchema } from "./schema.js";
import { renderScore, scoreRun } from "./score.js";
import { loadRun } from "./store.js";
import { verify } from "./verify.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const format = new Option("--format <format>", "output format").choices(["agent", "md", "json"]).default("agent");

function render(run: RunRecord, fmt: string): string {
  if (fmt === "json") return JSON.stringify({ ...run, samples: undefined }, null, 2);
  return fmt === "md" ? renderMarkdown(run) : renderAgent(run);
}

const program = new Command()
  .name("prwitness")
  .description("Run base and head side by side, diff real behavior, check it against intent.")
  .version(pkg.version)
  .showHelpAfterError();

program
  .command("init")
  .description("create .prwitness/config.yaml and install agent skills in this repo")
  .option("--force", "overwrite existing files")
  .action(async (opts: { force?: boolean }) => {
    const repo = repoRoot(process.cwd());
    const result = init(repo, opts);
    for (const f of result.written) console.log(`+ ${f}`);
    for (const f of result.skipped) console.log(`= ${f}`);
    for (const n of result.notes) console.log(`! ${n}`);
    // Setup should not fail on the browser: verify checks it again before any build.
    try {
      if (await ensureChromium()) console.log("+ Chromium (downloaded once per machine)");
    } catch (e) {
      console.log(`! Chromium: ${(e as Error).message.split("\n")[0]}`);
    }
    console.log("\nNext: review .prwitness/config.yaml, then run: prwitness verify");
  });

program
  .command("verify")
  .description("measure base and head and report what changed (exit 0 pass, 1 findings, 2 error)")
  .option("--base <ref>", "base git ref (default: config default_base)")
  .option("--head <ref>", "head git ref (default: current working tree, uncommitted changes included)")
  .option("--intent <file>", "intent YAML to check the changes against")
  .option("--flows <ids>", "comma-separated flow ids to run (skips impact analysis)", (v) =>
    v
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  )
  .option("--all-flows", "run every flow")
  .option("--rounds <n>", "rounds per arm (whole number, at least 5)", parseRounds)
  .addOption(format)
  .action(
    async (opts: {
      base?: string;
      head?: string;
      intent?: string;
      flows?: string[];
      allFlows?: boolean;
      rounds?: number;
      format: string;
    }) => {
      const repo = repoRoot(process.cwd());
      const run = await verify(repo, { ...opts, intent: opts.intent && resolve(opts.intent) });
      console.log(render(run, opts.format));
      process.exitCode = run.result === "pass" ? 0 : 1;
    },
  );

program
  .command("show")
  .description("details and evidence for one finding of the last run")
  .argument("<id>", "finding id, e.g. F1")
  .option("--run <file>", "run JSON (default: .prwitness/runs/latest.json)")
  .option("--lines <n>", "maximum lines", (v) => Number.parseInt(v, 10), 30)
  .action((id: string, opts: { run?: string; lines: number }) => {
    const repo = repoRoot(process.cwd());
    console.log(renderFinding(loadRun(repo, opts.run && resolve(opts.run)), id, opts.lines));
  });

program
  .command("schema")
  .description("print the JSON Schema of run records (.prwitness/runs/*.json, report --format json)")
  .action(() => {
    console.log(JSON.stringify(runJsonSchema(), null, 2));
  });

program
  .command("report")
  .description("print the last run again")
  .option("--run <file>", "run JSON (default: .prwitness/runs/latest.json)")
  .addOption(new Option("--format <format>", "output format").choices(["agent", "md", "json"]).default("md"))
  .action((opts: { run?: string; format: string }) => {
    const repo = repoRoot(process.cwd());
    console.log(render(loadRun(repo, opts.run && resolve(opts.run)), opts.format));
  });

program
  .command("score")
  .description("judge agent attempts from run records: verified, incomplete, regressed or unverified (for evaluations)")
  .argument("[runs...]", "run JSON files (default: .prwitness/runs/latest.json)")
  .addOption(new Option("--format <format>", "output format").choices(["text", "json"]).default("text"))
  .action((files: string[], opts: { format: string }) => {
    const repo = repoRoot(process.cwd());
    const runs = files.length ? files.map((f) => loadRun(repo, resolve(f))) : [loadRun(repo)];
    // JSON Lines: one score per run, so a lab can append the scores of many attempts to one file.
    for (const s of runs.map(scoreRun)) console.log(opts.format === "json" ? JSON.stringify(s) : renderScore(s));
  });

program
  .command("impact")
  .description("show which flows a change affects, without running anything")
  .option("--base <ref>", "base git ref (default: config default_base)")
  .option("--head <ref>", "head git ref (default: current working tree)")
  .addOption(new Option("--format <format>", "output format").choices(["text", "json"]).default("text"))
  .action((opts: { base?: string; head?: string; format: string }) => {
    const repo = repoRoot(process.cwd());
    const config = loadConfig(repo);
    const base = resolveRef(repo, opts.base ?? config.defaultBase);
    const head = opts.head ? resolveRef(repo, opts.head) : snapshotWorkingTree(repo).sha;
    const changed = changedFiles(repo, base, head);
    const impact = analyzeImpact(repo, config.flows, changed, loadCoverageMap(repo, base));
    if (opts.format === "json") {
      console.log(JSON.stringify({ changed, ...impact }));
      return;
    }
    console.log(`changed: ${changed.join(", ") || "nothing"}`);
    console.log(`flows: ${impact.flows.join(", ") || "none"} (${impact.why})`);
    for (const [flow, file] of Object.entries(impact.reason)) console.log(`  ${flow} ← ${file}`);
  });

const intentCmd = program.command("intent").description("work with intent files");
intentCmd
  .command("check")
  .description("validate an intent file against the schema and the configured flows")
  .argument("<file>")
  .action((file: string) => {
    const repo = repoRoot(process.cwd());
    const intent = loadIntent(resolve(file), repo);
    const known = new Set(loadConfig(repo).flows.map((f) => f.id));
    const unknown = [...intent.mustNotChange, ...intent.expect.flatMap((r) => ("flow" in r ? [r.flow] : []))].filter(
      (id) => !known.has(id),
    );
    if (unknown.length) throw new UserError(`${intent.file}: unknown flow '${unknown[0]}'. Known flows: ${[...known].join(", ")}`);
    console.log(`ok: ${intent.file} · ${intent.expect.length} rules · ${intent.mustNotChange.length} protected flows`);
  });

program.parseAsync().catch((e: unknown) => {
  if (e instanceof UserError) console.error(`prwitness: ${e.message}`);
  else console.error(`prwitness: ${errorText(e)}`);
  if (process.env.PRWITNESS_DEBUG && e instanceof Error) console.error(e.stack);
  process.exit(2);
});
