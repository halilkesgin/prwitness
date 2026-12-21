import { git } from "./git.js";
import { isSourceFile } from "./impact.js";
import type { Provenance, Risk } from "./schema.js";

/**
 * How much attention a change needs, from explainable rules over git history: no model, no API, no scoring
 * that can't be read back as a sentence. Each rule that fires adds a reason; the tier is the count.
 */
const WINDOW = 1000; // commits of history read before the base
const HOT_SHARE = 0.02; // a file touched in at least 2% of recent commits changes often
const HOT_MIN = 5;
const PARTNER_SHARE = 0.8; // "when a changes, b changes too, 80% of the time"
const PARTNER_MIN = 5;
const AI_SHARE = 0.8;
const REVERT = /^revert\b|\bhotfix\b/i;
// History rules look at source code in any language; docs and changelogs change often without risk.

type Commit = { subject: string; files: string[] };

/** `extra` are reasons from outside git history, such as how busy the affected pages are (usage.ts). */
export function assessRisk(
  repo: string,
  base: string,
  changed: string[],
  provenance: Provenance | null | undefined,
  extra: string[] = [],
): Risk {
  return riskFromHistory(history(repo, base), changed, provenance, (f) => existsAt(repo, base, f), extra);
}

/** Pure, so the rules can be tested without building a repository for each. */
export function riskFromHistory(
  commits: Commit[],
  changed: string[],
  provenance: Provenance | null | undefined,
  exists: (file: string) => boolean,
  extra: string[] = [],
): Risk {
  const reasons: string[] = [];
  const touches = new Map<string, number>();
  for (const c of commits) for (const f of c.files) touches.set(f, (touches.get(f) ?? 0) + 1);
  const inChange = new Set(changed);
  const code = changed.filter((f) => isSourceFile(f));

  const hot = code
    .map((f) => [f, touches.get(f) ?? 0] as const)
    .filter(([, n]) => n >= HOT_MIN && n >= commits.length * HOT_SHARE)
    .sort((a, b) => b[1] - a[1]);
  if (hot.length) reasons.push(`${list(hot.map(([f, n]) => `${f} (${n})`))} changed often in the last ${commits.length} commits`);

  const reverted = code.filter((f) => commits.some((c) => REVERT.test(c.subject) && c.files.includes(f)));
  if (reverted.length) reasons.push(`${list(reverted)} took part in a revert or hotfix before`);

  for (const f of code) {
    const total = touches.get(f) ?? 0;
    if (total < PARTNER_MIN) continue;
    const together = new Map<string, number>();
    for (const c of commits) if (c.files.includes(f)) for (const g of c.files) if (g !== f) together.set(g, (together.get(g) ?? 0) + 1);
    const missing = [...together].find(([g, n]) => n / total >= PARTNER_SHARE && isSourceFile(g) && !inChange.has(g) && exists(g));
    if (missing) {
      reasons.push(`when ${f} changes, ${missing[0]} changes too (${Math.round((missing[1] / total) * 100)}%), but not in this change`);
      break; // one is enough to raise the tier; listing every pair would only repeat it
    }
  }

  const ai = aiShare(provenance);
  if (ai !== null && ai >= AI_SHARE)
    reasons.push(`AI wrote ${Math.round(ai * 100)}% of ${provenance!.aiLines === null ? "the commits" : "the added lines"}`);

  reasons.push(...extra);
  const tier = reasons.length >= 2 ? "high" : reasons.length === 1 ? "medium" : "low";
  return { tier, reasons, window: commits.length };
}

function aiShare(p: Provenance | null | undefined): number | null {
  if (!p?.commits) return null;
  if (p.aiLines !== null && p.addedLines > 0) return p.aiLines / p.addedLines;
  return p.aiCommits / p.commits;
}

function history(repo: string, base: string): Commit[] {
  return git(repo, ["log", "--no-merges", `-n${WINDOW}`, "--format=%x1e%s", "--name-only", base])
    .split("\x1e")
    .filter(Boolean)
    .map((block) => {
      const [subject = "", ...files] = block.split("\n");
      return { subject, files: files.filter(Boolean) };
    });
}

function existsAt(repo: string, rev: string, file: string): boolean {
  try {
    git(repo, ["cat-file", "-e", `${rev}:${file}`]);
    return true;
  } catch {
    return false;
  }
}

function list(items: string[]): string {
  return items.length <= 3 ? items.join(", ") : `${items.slice(0, 3).join(", ")} and ${items.length - 3} more`;
}
