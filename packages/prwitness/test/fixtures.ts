import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** A throwaway git repo with the given files committed on `main`. */
export function makeRepo(files: Record<string, string>): {
  dir: string;
  commit: (files: Record<string, string>, message: string) => string;
} {
  const dir = mkdtempSync(join(tmpdir(), "prwitness-test-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
    }).trim();
  const write = (fs: Record<string, string>) => {
    for (const [path, content] of Object.entries(fs)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
  };
  git("init", "-q", "-b", "main");
  // No background gc or maintenance: it creates and deletes lock files under .git while a test inspects it.
  git("config", "maintenance.auto", "false");
  git("config", "gc.auto", "0");
  write(files);
  git("add", "-A");
  git("commit", "-qm", "init");
  return {
    dir,
    commit(fs, message) {
      write(fs);
      git("add", "-A");
      git("commit", "-qm", message);
      return git("rev-parse", "HEAD");
    },
  };
}
