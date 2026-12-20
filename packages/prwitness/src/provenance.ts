import { git } from "./git.js";
import type { Provenance } from "./schema.js";

/**
 * Who wrote a change, read only from what tools leave in git: commit trailers and Git AI notes
 * (refs/notes/ai, https://github.com/git-ai-project/git-ai). Nothing is inferred from the code itself.
 * Agent Trace is not read: its spec leaves storage to each tool, so there is no standard place to look.
 */
const AI_NAME = /\b(claude|anthropic|copilot|cursor|codex|openai|chatgpt|gemini|devin|aider|windsurf|cline|amp)\b/i;
const AI_TRAILER = /^(?:co-authored-by|assisted-by|generated-by|ai-assisted):\s*(.+)$/gim;
const GENERATED_LINE = /^🤖?\s*generated with \[?([\w .-]+?)\]?(?:\(|$)/im;
const SNAPSHOT_AUTHOR = "prwitness@localhost"; // the commit snapshotWorkingTree makes, not the user's

export function readProvenance(repo: string, base: string, head: string): Provenance {
  const commits = git(repo, ["log", "--format=%H%x00%ae%x00%B%x1e", `${base}..${head}`])
    .split("\x1e")
    .map((c) => c.trim().split("\x00"))
    .filter(([sha, email]) => sha && email !== SNAPSHOT_AUTHOR) as [string, string, string][];

  const agents = new Set<string>();
  let aiCommits = 0;
  let aiLines = 0;
  let noted = 0;
  for (const [sha, , body] of commits) {
    const fromTrailers = trailerAgents(body);
    const note = gitAiNote(repo, sha);
    if (note) noted++;
    for (const a of [...fromTrailers, ...(note?.agents ?? [])]) agents.add(a);
    if (fromTrailers.length || (note && note.aiLines > 0)) aiCommits++;
    aiLines += note?.aiLines ?? 0;
  }

  const addedLines = git(repo, ["diff", "--numstat", base, head])
    .split("\n")
    .reduce((sum, line) => sum + (Number.parseInt(line, 10) || 0), 0);
  const sources = noted ? `commit trailers; Git AI notes on ${noted} of ${commits.length} commits` : "commit trailers; no Git AI notes";
  return {
    commits: commits.length,
    aiCommits,
    agents: [...agents].sort(),
    addedLines,
    // A line count from some commits only would understate the AI share, so it is given only when every commit has a note.
    aiLines: noted && noted === commits.length ? Math.min(aiLines, addedLines) : null,
    note: sources,
  };
}

export function trailerAgents(body: string): string[] {
  const names = [...body.matchAll(AI_TRAILER)].map((m) => m[1]!).filter((v) => AI_NAME.test(v));
  const generated = GENERATED_LINE.exec(body)?.[1];
  if (generated && AI_NAME.test(generated)) names.push(generated);
  return names.map((n) => agentName(AI_NAME.exec(n)![1]!));
}

/** Lines attributed to AI sessions in a Git AI note, and the tools that wrote them. Null when the commit has no note. */
export function gitAiNote(repo: string, sha: string): { aiLines: number; agents: string[] } | null {
  let text: string;
  try {
    text = git(repo, ["notes", "--ref=ai", "show", sha]);
  } catch {
    return null;
  }
  return parseGitAiNote(text);
}

export function parseGitAiNote(text: string): { aiLines: number; agents: string[] } {
  const [attestation = "", meta = ""] = text.split(/^---$/m);
  let aiLines = 0;
  for (const line of attestation.split("\n")) {
    // "  <key> <ranges>": s_… sessions and bare 16-hex legacy keys are AI; h_… keys are people.
    const m = /^ {2}(s_\S+|[0-9a-f]{16})\s+(\S+)$/.exec(line);
    if (m) aiLines += rangeLength(m[2]!);
  }
  const agents: string[] = [];
  try {
    const sessions = (JSON.parse(meta) as { sessions?: Record<string, { agent_id?: { tool?: string } }> }).sessions ?? {};
    for (const s of Object.values(sessions)) if (s.agent_id?.tool) agents.push(agentName(s.agent_id.tool));
  } catch {
    // metadata is optional for counting lines
  }
  return { aiLines, agents };
}

function rangeLength(ranges: string): number {
  return ranges.split(",").reduce((sum, r) => {
    const [a, b = a] = r.split("-").map(Number);
    return sum + (Number.isInteger(a) && Number.isInteger(b) && b! >= a! ? b! - a! + 1 : 0);
  }, 0);
}

function agentName(raw: string): string {
  const name = raw.toLowerCase() === "anthropic" ? "claude" : raw.toLowerCase();
  return name.charAt(0).toUpperCase() + name.slice(1);
}
