import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

const started: ChildProcess[] = [];

/** Kill every server we started (whole process group). Safe to call twice. */
export function stopAll(): void {
  for (const p of started.splice(0)) kill(p);
}

/** Kill one server we started, with its children. */
export function stop(p: ChildProcess): void {
  const i = started.indexOf(p);
  if (i >= 0) started.splice(i, 1);
  kill(p);
}

function kill(p: ChildProcess): void {
  if (p.pid === undefined) return;
  try {
    process.kill(-p.pid, "SIGTERM");
  } catch {
    // already gone
  }
}

process.on("exit", stopAll);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopAll();
    process.exit(130);
  });
}

/** Run a shell command to completion. Rejects with the tail of the output on failure. */
export function sh(command: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs = 15 * 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn("sh", ["-c", command], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const onData = (d: Buffer) => {
      out += d.toString();
      if (out.length > 200_000) out = out.slice(-100_000);
    };
    p.stdout.on("data", onData);
    p.stderr.on("data", onData);
    const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`\`${command}\` failed (exit ${code}) in ${cwd}\n${tail(out, 25)}`));
    });
  });
}

/** Start a long-running server in its own process group so it can be stopped with all its children. */
export function startDetached(command: string, cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  const p = spawn("sh", ["-c", command], { cwd, env, detached: true, stdio: "ignore" });
  started.push(p);
  return p;
}

export async function waitForHttp(url: string, timeoutMs: number, child?: ChildProcess): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`server exited with code ${child.exitCode} before ${url} was ready`);
    try {
      const res = await fetch(url, { redirect: "manual" });
      if (res.status < 500) return;
    } catch {
      // not up yet
    }
    await sleep(200);
  }
  throw new Error(`timed out after ${timeoutMs / 1000}s waiting for ${url}`);
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      srv.close(() => (typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

/** Agent sandboxes (Codex's workspace-write, for example) keep .git read-only and stop Chromium from starting. */
export const SANDBOX_HINT =
  "If you are an agent in a sandbox, run this command outside it (ask the user to approve that): PRWitness needs to write to .git and ~/.cache/prwitness, start Chromium and reach the database.";

const DENIED = /Operation not permitted|insufficient permission|Permission denied|Read-only file system|EPERM|EACCES/;

/** True when an error looks like the OS refused access, as it does inside a sandbox. */
export function accessDenied(e: unknown): boolean {
  const err = e as { message?: string; stderr?: unknown };
  return DENIED.test(`${err?.message ?? ""} ${String(err?.stderr ?? "")}`);
}

export function tail(text: string, lines: number): string {
  return text.trimEnd().split("\n").slice(-lines).join("\n");
}

/** Progress for humans only. When an agent runs us (no TTY), stay quiet to save tokens. */
export function progress(message: string): void {
  if (process.stderr.isTTY || process.env.PRWITNESS_VERBOSE) process.stderr.write(`· ${message}\n`);
}

/** Node reports a refused connection to every resolved address as an AggregateError with an empty message. */
export function errorText(e: unknown): string {
  const err = e as Error & { code?: string; errors?: Error[] };
  return err.message || err.errors?.[0]?.message || err.code || String(e);
}
