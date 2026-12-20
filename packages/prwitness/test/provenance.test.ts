import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parseGitAiNote, readProvenance, trailerAgents } from "../src/provenance.js";
import { describeProvenance } from "../src/report.js";
import { makeRepo } from "./fixtures.js";

// The example note from the Git AI standard v3.0.0, with shortened IDs.
const NOTE = `src/main.rs
  s_c9883b05a2487d::t_9f8e7d6c5b4a32 1-10,15-20
  h_31dce776f88375 35-40
---
{"schema_version":"authorship/3.0.0","base_commit_sha":"7734793b","prompts":{},"sessions":{"s_c9883b05a2487d":{"agent_id":{"tool":"cursor","id":"6ef2","model":"claude-sonnet-4-5"}}}}`;

describe("trailerAgents", () => {
  it("recognises AI co-authors and generated-with lines", () => {
    expect(trailerAgents("fix: x\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>")).toEqual(["Claude"]);
    expect(trailerAgents("feat: y\n\nCo-authored-by: Cursor Agent <cursoragent@cursor.com>")).toEqual(["Cursor"]);
    expect(trailerAgents("feat: z\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)")).toEqual(["Claude"]);
  });
  it("ignores people", () => {
    expect(trailerAgents("fix: x\n\nCo-authored-by: Jane Doe <jane@example.com>\nReviewed-by: Claude Monet <c@m.fr>")).toEqual([]);
  });
});

describe("parseGitAiNote", () => {
  it("counts lines from AI sessions only, and names the tool", () => {
    expect(parseGitAiNote(NOTE)).toEqual({ aiLines: 16, agents: ["Cursor"] });
  });
  it("counts legacy keys and survives missing metadata", () => {
    expect(parseGitAiNote("a.ts\n  0123456789abcdef 3\n  0123456789abcdef 5-6\n")).toEqual({ aiLines: 3, agents: [] });
  });
});

describe("readProvenance", () => {
  it("reads trailers and Git AI notes between base and head", () => {
    const repo = makeRepo({ "a.ts": "1\n" });
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo.dir, encoding: "utf8" }).trim();
    repo.commit({ "b.ts": "1\n2\n" }, "feat: by hand");
    const ai = repo.commit({ "c.ts": "1\n2\n3\n" }, "feat: by agent\n\nCo-Authored-By: Claude <noreply@anthropic.com>");
    const p = readProvenance(repo.dir, base, ai);
    expect(p).toMatchObject({ commits: 2, aiCommits: 1, agents: ["Claude"], addedLines: 5, aiLines: null });
    expect(describeProvenance(p)).toBe("1 of 2 commits by AI (Claude) · from commit trailers; no Git AI notes");

    // A note is a commit too, so it needs an identity: CI runners have none configured.
    execFileSync("git", ["notes", "--ref=ai", "add", "-m", "c.ts\n  s_aaaaaaaaaaaaaa::t_bbbbbbbbbbbbbb 1-3\n---\n{}", ai], {
      cwd: repo.dir,
      env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
    });
    expect(readProvenance(repo.dir, base, ai)).toMatchObject({ aiLines: null, note: "commit trailers; Git AI notes on 1 of 2 commits" });
    expect(readProvenance(repo.dir, `${ai}~1`, ai)).toMatchObject({ commits: 1, aiLines: 3, addedLines: 3 });
  });
  it("leaves out PRWitness's own working-tree snapshot commit", () => {
    const repo = makeRepo({ "a.ts": "1\n" });
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo.dir, encoding: "utf8" }).trim();
    execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "snapshot"], {
      cwd: repo.dir,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "prwitness",
        GIT_AUTHOR_EMAIL: "prwitness@localhost",
        GIT_COMMITTER_NAME: "p",
        GIT_COMMITTER_EMAIL: "p@p",
      },
    });
    const p = readProvenance(repo.dir, base, "HEAD");
    expect(p.commits).toBe(0);
    expect(describeProvenance(p)).toBeNull();
  });
});
