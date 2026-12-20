import { type Finding, FLAGGED } from "./analyze.js";
import { shortSha } from "./git.js";
import type { RunRecord } from "./schema.js";

export { RUN_SCHEMA, type RunRecord } from "./schema.js";

const ICON: Record<string, string> = {
  changed: "⚠",
  unexpected: "⚠",
  contradicts: "❌",
  missing: "❌",
  review: "🔎",
  expected: "✓",
};

export function fmt(n: number | undefined, unit?: string): string {
  if (n === undefined || Number.isNaN(n)) return "N/A";
  const abs = Math.abs(n);
  const s = unit && unit !== "ms" ? String(Math.round(n * 10) / 10) : abs >= 100 ? Math.round(n).toLocaleString("en-US") : n.toFixed(1);
  return s;
}

const signed = (n: number | undefined, unit?: string) => (n === undefined ? "N/A" : `${n >= 0 ? "+" : ""}${fmt(n, unit)}`);

function describe(f: Finding): string {
  const where = f.flow ? `${f.flow} ` : "";
  switch (f.kind) {
    case "metric": {
      if (f.verdict === "missing" || (f.verdict === "contradicts" && !f.changed)) return `${where}${f.metric} ${f.note}`;
      const unit = f.unit === "ms" ? " ms" : "";
      let line = `${where}${f.metric} ${signed(f.delta, f.unit)}${unit} (${fmt(f.base, f.unit)} → ${fmt(f.head, f.unit)}, noise ±${fmt(f.band, f.unit)})`;
      const sqlKey = f.direction === "decrease" ? "sqlRemoved" : "sqlAdded";
      const top = (f.evidence?.[sqlKey] as Array<{ calls: number; query: string }> | undefined)?.[0];
      if (f.metric === "sql_queries" && top)
        line += ` ${f.direction === "decrease" ? "fewer" : "more"}: ${top.calls}× ${top.query.slice(0, 70)}`;
      const err = (f.evidence?.headErrors as string[] | undefined)?.[0];
      if (f.metric === "console_errors" && err && f.direction === "increase") line += ` first: ${err.slice(0, 70)}`;
      return line;
    }
    case "request":
      if (f.verdict === "missing") return `${where}request ${f.request} ${f.note}`;
      return `${where}request ${f.request} ${f.direction} (${f.base} → ${f.head} per visit)`;
    case "failures":
    case "tests":
      return `${where}${f.note}`;
  }
}

/** Short output for coding agents. Raw evidence stays on disk; agents fetch it with `prwitness show <id>`. */
export function renderAgent(run: RunRecord): string {
  const lines: string[] = [];
  const flagged = run.findings.filter((f) => FLAGGED.includes(f.verdict));
  const expected = run.findings.filter((f) => f.verdict === "expected");
  const quiet = run.findings.filter((f) => (f.verdict === "unchanged" || f.verdict === "ok") && f.kind === "metric").length;
  const na = run.findings.filter((f) => f.verdict === "n/a");
  const flows = run.impact.ran.length;
  const total = run.impact.ran.length + run.impact.skipped.length;

  lines.push(
    `prwitness: ${run.result.toUpperCase()} · base ${run.base.label}@${shortSha(run.base.sha)} vs head ${run.head.label}@${shortSha(run.head.sha)}` +
      ` · ${flows}/${total} flows${flows < total ? ` (${run.impact.ran.join(", ")})` : ""} · ${run.settings.rounds} rounds`,
  );
  if (!flows) lines.push(`no flow affected: ${run.impact.why}`);
  for (const f of flagged) lines.push(`${f.id} ${ICON[f.verdict]} ${describe(f)} · ${f.verdict}`);
  for (const f of expected) lines.push(`${f.id} ${ICON.expected} ${describe(f)} · expected`);
  const tail = [`${quiet} metrics unchanged`];
  if (na.length) tail.push(`${na.length} N/A (${[...new Set(na.map((f) => f.note))].join("; ")})`);
  lines.push(`✅ ${tail.join(" · ")}`);
  for (const note of run.intent?.notes ?? []) lines.push(`☐ verify manually: ${note}`);
  if (run.result === "fail") lines.push(`details: prwitness show ${flagged[0]?.id ?? "F1"} · full report: prwitness report --format md`);
  return lines.join("\n");
}

export function renderMarkdown(run: RunRecord): string {
  const out: string[] = [];
  const status = run.result === "pass" ? "✅ PASS" : "❌ FAIL";
  out.push(`## PRWitness — ${status}`);
  out.push("");
  out.push(
    `**base** \`${run.base.label}\` @ \`${shortSha(run.base.sha)}\` · **head** \`${run.head.label}\` @ \`${shortSha(run.head.sha)}\` · ` +
      `${run.settings.rounds} rounds per arm, ${run.settings.warmup} warm-up · ${run.createdAt}`,
  );
  if (run.intent) out.push(`\n**Intent** — ${run.intent.change} (\`${run.intent.file}\`)`);
  const authorship = describeProvenance(run.provenance);
  if (authorship) out.push(`\n**Authorship** — ${authorship}`);
  if (run.risk) out.push(`\n**Risk** — ${describeRisk(run.risk)}`);
  out.push(
    `\n**Flows** — ran: ${run.impact.ran.map((f) => `\`${f}\``).join(", ") || "none"}` +
      (run.impact.skipped.length ? ` · skipped: ${run.impact.skipped.map((f) => `\`${f}\``).join(", ")}` : "") +
      ` · reason: ${run.impact.why}`,
  );

  const flagged = run.findings.filter((f) => FLAGGED.includes(f.verdict) || f.verdict === "expected");
  if (flagged.length) {
    out.push("\n### Findings\n");
    out.push("| ID | Verdict | Finding |");
    out.push("|---|---|---|");
    for (const f of flagged) out.push(`| ${f.id} | ${ICON[f.verdict] ?? ""} ${f.verdict} | ${escapeCell(describe(f))} |`);
  }

  for (const flow of run.impact.ran) {
    out.push(`\n### \`${flow}\`\n`);
    out.push("| Metric | base A | base B | head | Δ | Noise band | p | Verdict |");
    out.push("|---|---:|---:|---:|---:|---:|---:|---|");
    for (const f of run.findings.filter((x) => x.flow === flow && x.kind === "metric")) {
      if (f.verdict === "n/a") {
        out.push(`| ${f.metric} | | | | | | | N/A — ${escapeCell(f.note ?? "")} |`);
        continue;
      }
      out.push(
        `| ${f.metric} (${f.unit}) | ${fmt(f.baseA, f.unit)} | ${fmt(f.baseB, f.unit)} | ${fmt(f.head, f.unit)} | ${signed(f.delta, f.unit)} | ±${fmt(f.band, f.unit)} | ${f.p?.toFixed(3) ?? ""} | ${ICON[f.verdict] ?? "✅"} ${f.verdict} |`,
      );
    }
    for (const f of run.findings.filter((x) => x.flow === flow && x.kind !== "metric")) {
      out.push(`\n- ${f.kind === "request" ? "Network" : "Runs"}: ${escapeCell(f.note ?? describe(f))}`);
    }
  }

  const notes = run.intent?.notes ?? [];
  if (notes.length) out.push(`\n### Verify manually\n\n${notes.map((n) => `- [ ] ${n}`).join("\n")}`);
  out.push(
    `\n<sub>${run.env.platform}/${run.env.arch}, ${run.env.cpus} CPUs, Node ${run.env.node}, ${run.env.browser}${run.env.postgres ? `, PostgreSQL ${run.env.postgres}` : ""}. ` +
      `Build time is measured separately and never counted in page time (base ${run.base.buildMs ?? "cached"} ms, head ${run.head.buildMs ?? "cached"} ms). ` +
      `A change is reported only when it exceeds the noise band and p < 0.01.</sub>`,
  );
  return out.join("\n");
}

export function renderFinding(run: RunRecord, id: string, maxLines: number): string {
  const f = run.findings.find((x) => x.id.toLowerCase() === id.toLowerCase());
  if (!f) return `no finding ${id} in run ${run.id}. Findings: ${run.findings.map((x) => x.id).join(", ")}`;
  const lines = [`${f.id} · ${f.verdict} · ${describe(f)}`];
  if (f.note && !describe(f).includes(f.note)) lines.push(`note: ${f.note}`);
  if (f.kind === "metric" && f.base !== undefined) {
    lines.push(
      `median base A ${fmt(f.baseA, f.unit)} · base B ${fmt(f.baseB, f.unit)} · head ${fmt(f.head, f.unit)} · p=${f.p?.toFixed(4)}`,
    );
  }
  const ev = f.evidence ?? {};
  for (const [key, value] of Object.entries(ev)) {
    if (Array.isArray(value) && !value.length) continue;
    if (Array.isArray(value) && value.every((v) => typeof v === "number")) {
      lines.push(`${key} (${value.length}): ${value.join(" ")}`);
    } else if (Array.isArray(value)) {
      lines.push(`${key}:`);
      for (const item of value.slice(0, 10)) lines.push(`  ${typeof item === "object" ? formatObject(item) : String(item)}`);
    } else lines.push(`${key}: ${String(value)}`);
  }
  if (f.flow && f.kind === "metric" && (f.metric === "ready_ms" || f.metric === "ttfb_ms")) {
    lines.push(`hint: if SQL or requests also changed for ${f.flow}, start there; otherwise profile the server code reached by this flow.`);
  }
  return lines.slice(0, maxLines).join("\n");
}

function formatObject(o: object): string {
  const r = o as { calls?: number; query?: string };
  if (r.calls !== undefined && r.query !== undefined) return `+${r.calls}× ${r.query}`;
  return JSON.stringify(o);
}

function escapeCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

/** One line for reviewers. Says what was not recorded rather than implying "written by a person". */
export function describeProvenance(p: RunRecord["provenance"]): string | null {
  if (!p?.commits) return null;
  if (!p.aiCommits) return `no AI authorship recorded in ${p.commits} commit${p.commits === 1 ? "" : "s"} (${p.note})`;
  const who = p.agents.length ? ` (${p.agents.join(", ")})` : "";
  const lines = p.aiLines === null ? "" : ` · ${p.aiLines} of ${p.addedLines} added lines`;
  return `${p.aiCommits} of ${p.commits} commits by AI${who}${lines} · from ${p.note}`;
}

export function describeRisk(risk: NonNullable<RunRecord["risk"]>): string {
  const why = risk.reasons.length ? `: ${risk.reasons.join("; ")}` : ` (no history rule fired in the last ${risk.window} commits)`;
  return `${risk.tier}${why}${risk.policy ? ` → policy.yaml: ${risk.policy}` : ""}`;
}
