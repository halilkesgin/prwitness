import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import pg from "pg";
import { CONFIG_FILE, type Config, UserError } from "./config.js";
import { checkoutWorktree, type Revision, shortSha } from "./git.js";
import { errorText, freePort, progress, sh, startDetached, stop, waitForHttp } from "./proc.js";

export type Prepared = {
  role: "base" | "head";
  revision: Revision;
  dir: string;
  env: NodeJS.ProcessEnv;
  dbName?: string;
  buildMs: number | null;
  installed: boolean;
  lockHash: string | null;
};

type State = { lockHash?: string | null; builtSha?: string };

const LOCKFILES = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];

/** Worktrees live outside the repo so the app's own tooling (tsc, bundlers, watchers) never sees them. */
export function workRoot(repo: string): string {
  const id = createHash("sha256").update(repo).digest("hex").slice(0, 8);
  return join(process.env.PRWITNESS_CACHE_DIR ?? join(homedir(), ".cache", "prwitness"), `${basename(repo)}-${id}`);
}

export async function prepare(repo: string, config: Config, role: "base" | "head", revision: Revision): Promise<Prepared> {
  const root = workRoot(repo);
  mkdirSync(root, { recursive: true });
  const dir = join(root, role);
  const stateFile = join(root, `${role}.state.json`);
  const state: State = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : {};

  progress(`${role}: checkout ${revision.label} (${shortSha(revision.sha)})`);
  checkoutWorktree(repo, dir, revision.sha);

  const env: NodeJS.ProcessEnv = { ...process.env, NEXT_TELEMETRY_DISABLED: "1", ...config.app.env };
  let dbName: string | undefined;
  if (config.database) {
    dbName = `prwitness_${role}_${createHash("sha256").update(repo).digest("hex").slice(0, 6)}`;
    env[config.database.urlEnv] = withDatabase(config.database.adminUrl, dbName);
  }

  const lockHash = hashLockfile(dir);
  let installed = false;
  if (lockHash === null || state.lockHash !== lockHash || !existsSync(join(dir, "node_modules"))) {
    progress(`${role}: ${config.app.install}`);
    await sh(config.app.install, dir, { ...env, NODE_ENV: "development" });
    installed = true;
    state.builtSha = undefined;
  }
  state.lockHash = lockHash;

  let buildMs: number | null = null;
  if (state.builtSha !== revision.sha) {
    progress(`${role}: ${config.app.build}`);
    const t = performance.now();
    await sh(config.app.build, dir, { ...env, NODE_ENV: "production" });
    buildMs = Math.round(performance.now() - t);
    state.builtSha = revision.sha;
  }
  writeFileSync(stateFile, JSON.stringify(state));

  if (config.database && dbName) {
    await resetDatabase(config.database.adminUrl, dbName);
    if (config.database.seed) {
      progress(`${role}: ${config.database.seed}`);
      await sh(config.database.seed, dir, env);
    }
  }

  return { role, revision, dir, env, dbName, buildMs, installed, lockHash };
}

/** Start one server process for a prepared version. Base gets two of these (A and B) to measure noise. */
export async function startServer(p: Prepared, config: Config, extraEnv: NodeJS.ProcessEnv = {}): Promise<Server> {
  const port = await freePort();
  const env = { ...p.env, PORT: String(port), NODE_ENV: "production", ...extraEnv };
  const child = startDetached(config.app.start, p.dir, env);
  await waitForHttp(`http://127.0.0.1:${port}${config.app.healthPath}`, 60_000, child);
  return { port, stop: () => stop(child) };
}

export type Server = { port: number; stop: () => void };

export function hashLockfile(dir: string): string | null {
  for (const name of LOCKFILES) {
    const file = join(dir, name);
    if (existsSync(file)) return createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 16);
  }
  return null;
}

export function withDatabase(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

/** Connect to database.admin_url. A refused connection names the server and the setting, not a bare error code. */
export async function connectAdmin(adminUrl: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: adminUrl });
  try {
    await client.connect();
    return client;
  } catch (e) {
    await client.end().catch(() => {});
    const u = new URL(adminUrl);
    throw new UserError(
      `could not connect to Postgres at ${u.hostname}:${u.port || 5432} (database.admin_url in ${CONFIG_FILE}): ${errorText(e)}. Is it running?`,
    );
  }
}

async function resetDatabase(adminUrl: string, db: string): Promise<void> {
  const client = await connectAdmin(adminUrl);
  try {
    await client.query(`drop database if exists "${db}" with (force)`);
    await client.query(`create database "${db}"`);
  } finally {
    await client.end();
  }
}
