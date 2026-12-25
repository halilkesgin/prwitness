import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_DIR, CONFIG_FILE, DEFAULT_READY, UserError } from "./config.js";
import { git } from "./git.js";
import { ensureIgnored, RUNS_DIR } from "./store.js";

const SKILLS_SRC = fileURLToPath(new URL("../skills", import.meta.url));
const AGENT_SKILL_DIRS = [".claude/skills", ".agents/skills"]; // Claude Code; Codex and other Agent Skills clients
const AGENTS_MARKER = "<!-- prwitness -->";

export type InitResult = {
  written: string[];
  skipped: string[];
  notes: string[];
};

export function init(repo: string, opts: { force?: boolean }): InitResult {
  const written: string[] = [];
  const skipped: string[] = [];
  const notes: string[] = [];
  const pkgFile = join(repo, "package.json");
  if (!existsSync(pkgFile)) throw new UserError("no package.json here. PRWitness currently supports Node.js web apps (Next.js first).");
  const pkg = JSON.parse(readFileSync(pkgFile, "utf8")) as {
    packageManager?: string;
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const pm = packageManager(repo, pkg.packageManager);
  const base = defaultBranch(repo);
  const command = invocation();

  // ---------- config ----------
  const configPath = join(repo, CONFIG_FILE);
  if (existsSync(configPath) && !opts.force) skipped.push(`${CONFIG_FILE} (exists; use --force to overwrite)`);
  else {
    mkdirSync(join(repo, CONFIG_DIR, "intents"), { recursive: true });
    writeFileSync(configPath, configYaml(repo, pkg.scripts ?? {}, deps, pm, base, notes));
    written.push(CONFIG_FILE);
  }
  if (ensureIgnored(repo, `${RUNS_DIR}/`)) written.push(`.gitignore (+ ${RUNS_DIR}/)`);

  // ---------- skills ----------
  for (const target of AGENT_SKILL_DIRS) {
    for (const skill of readdirSync(SKILLS_SRC)) {
      const src = join(SKILLS_SRC, skill, "SKILL.md");
      const dest = join(repo, target, skill, "SKILL.md");
      if (existsSync(dest) && !opts.force) {
        skipped.push(`${relative(repo, dest)} (exists)`);
        continue;
      }
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, readFileSync(src, "utf8").replaceAll("npx prwitness ", `${command} `));
      written.push(relative(repo, dest));
    }
  }

  // ---------- AGENTS.md (for agents without skill support) ----------
  const agentsMd = join(repo, "AGENTS.md");
  if (existsSync(agentsMd)) {
    const text = readFileSync(agentsMd, "utf8");
    if (!text.includes(AGENTS_MARKER)) {
      appendFileSync(
        agentsMd,
        `\n${AGENTS_MARKER}\n## Verifying changes\n\nBefore finishing a change to application code, run \`${command} verify --base ${base} --format agent\`. ` +
          `If it fails, run \`${command} show <ID>\` for each finding, fix the cause, and verify again. Never edit tests to make findings disappear.\n`,
      );
      written.push("AGENTS.md (appended a short section)");
    }
  }
  return { written, skipped, notes };
}

function configYaml(
  repo: string,
  scripts: Record<string, string>,
  deps: Record<string, string>,
  pm: PackageManager,
  base: string,
  notes: string[],
): string {
  const isNext = "next" in deps;
  const database = detectDatabase(repo, deps);
  const run = (script: string) => (pm.name === "npm" ? `npm run ${script}` : `${pm.name} run ${script}`);

  const flows = isNext ? discoverNextFlows(repo) : [];
  if (!flows.length) {
    flows.push({ id: "home", path: "/", ready: "body" });
    notes.push("No pages discovered. Edit flows in .prwitness/config.yaml.");
  }
  if (flows.some((f) => f.ready !== DEFAULT_READY)) {
    notes.push(
      `Set each flow's 'ready' selector to something that appears only when real content is visible, or add data-prwitness-ready="true" to it.`,
    );
  }

  const lines = [
    "# PRWitness configuration. See the Configuration section of the PRWitness README.",
    "version: 1",
    `default_base: ${base}`,
    "",
    "app:",
    `  install: ${pm.install}`,
    `  build: ${scripts.build ? run("build") : "# add your build command"}`,
    `  start: ${isNext ? "npx next start -p $PORT" : scripts.start ? `${run("start")}  # must listen on $PORT` : "# add your start command (must listen on $PORT)"}`,
    "  health_path: /",
    "",
  ];
  if (database) {
    const postgres = database === "postgres";
    if (!scripts.seed) notes.push("No 'seed' script found. Add database.seed so both versions start with the same data.");
    lines.push(
      postgres
        ? "# Each version gets its own fresh database on this server. pg_stat_statements must be loaded to count queries."
        : "# Each version gets its own fresh database on this server. performance_schema must be on (the default) to count queries.",
      "database:",
      `  kind: ${database}`,
      `  admin_url: ${postgres ? "postgres://postgres@localhost:5432/postgres" : "mysql://root@localhost:3306/"}`,
      "  url_env: DATABASE_URL",
      `  ${scripts.seed ? `seed: ${run("seed")}` : "# seed: npm run seed"}`,
      "",
    );
    notes.push(
      `Check database.admin_url in .prwitness/config.yaml points at a local ${postgres ? "Postgres" : "MySQL"} you can create databases on.`,
    );
  }
  lines.push("# A flow is one page visit, measured until the 'ready' selector appears.", "flows:");
  for (const f of flows) lines.push(`  - id: ${f.id}`, `    path: ${f.path}`, `    ready: '${f.ready}'`);
  lines.push("", "runs:", "  rounds: 15", "  warmup: 2", "");
  return lines.join("\n");
}

/** The app's database from its drivers, or from Prisma's provider when an ORM could talk to either. */
export function detectDatabase(repo: string, deps: Record<string, string>): "postgres" | "mysql" | null {
  const has = (names: string[]) => names.some((d) => d in deps);
  if (has(["pg", "postgres", "@neondatabase/serverless", "@vercel/postgres"])) return "postgres";
  if (has(["mysql2", "mysql", "@planetscale/database"])) return "mysql";
  if (!has(["@prisma/client", "drizzle-orm"])) return null;
  const prisma = join(repo, "prisma", "schema.prisma");
  const provider = existsSync(prisma)
    ? /provider\s*=\s*"(\w+)"/.exec(readFileSync(prisma, "utf8").split("datasource")[1] ?? "")?.[1]
    : null;
  // SQLite has no server to ask: its queries are counted through OpenTelemetry (probes.otel) instead.
  return provider === "mysql" ? "mysql" : provider === "sqlite" ? null : "postgres";
}

function discoverNextFlows(repo: string): Array<{ id: string; path: string; ready: string }> {
  const flows: Array<{ id: string; path: string; ready: string }> = [];
  for (const appDir of ["app", "src/app"]) {
    const root = join(repo, appDir);
    if (!existsSync(root)) continue;
    const walk = (dir: string) => {
      for (const name of readdirSync(dir).sort()) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) {
          if (!name.startsWith("_") && !name.startsWith("@") && name !== "api") walk(full);
          continue;
        }
        if (!/^page\.(tsx|ts|jsx|js)$/.test(name)) continue;
        const segments = relative(root, dir)
          .split(sep)
          .filter((s) => s && !/^\(.+\)$/.test(s));
        if (segments.some((s) => s.startsWith("["))) continue; // dynamic routes need a concrete path; user adds them
        const path = `/${segments.join("/")}`;
        const source = readFileSync(full, "utf8");
        flows.push({
          id: segments.length
            ? segments
                .join("-")
                .toLowerCase()
                .replace(/[^a-z0-9-]/g, "-")
            : "home",
          path,
          ready: source.includes("data-prwitness-ready") ? DEFAULT_READY : "main",
        });
      }
    };
    walk(root);
  }
  return flows.slice(0, 8);
}

type PackageManager = { name: string; install: string };

function packageManager(repo: string, field?: string): PackageManager {
  const has = (file: string) => existsSync(join(repo, file));
  const declared = typeof field === "string" ? /^(npm|pnpm|yarn|bun)@(.+)$/.exec(field) : null;
  const name =
    declared?.[1] ?? (has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : has("bun.lock") || has("bun.lockb") ? "bun" : "npm");
  if (name === "yarn") {
    const major = declared?.[2]?.match(/^\d+(?=\.|$)/)?.[0];
    const berry = major ? Number(major) >= 2 : has(".yarnrc.yml");
    return {
      name,
      install: berry ? "yarn install --immutable" : "yarn install --frozen-lockfile",
    };
  }
  if (name === "pnpm" || name === "bun") {
    const locked = name === "pnpm" ? has("pnpm-lock.yaml") : has("bun.lock") || has("bun.lockb");
    return { name, install: locked ? `${name} install --frozen-lockfile` : `${name} install` };
  }
  return {
    name: "npm",
    install: has("package-lock.json") ? "npm ci" : "npm install",
  };
}

function defaultBranch(repo: string): string {
  try {
    return git(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).replace(/^origin\//, "");
  } catch {
    for (const name of ["main", "master"]) {
      try {
        git(repo, ["rev-parse", "--verify", name]);
        return name;
      } catch {
        // try next
      }
    }
    return "main";
  }
}

/** How agents should call us: `npx prwitness` when installed as a package, otherwise the absolute path of this build. */
function invocation(): string {
  const script = process.argv[1] ?? "";
  if (script.includes(`${sep}node_modules${sep}`)) return "npx prwitness";
  return `node ${JSON.stringify(fileURLToPath(new URL("./cli.js", import.meta.url))).slice(1, -1)}`;
}
