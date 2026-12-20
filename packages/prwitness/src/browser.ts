import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { type Browser, chromium } from "playwright";
import { UserError } from "./config.js";
import { progress, SANDBOX_HINT, tail } from "./proc.js";

export const NO_DOWNLOAD_ENV = "PRWITNESS_NO_BROWSER_DOWNLOAD";

const require = createRequire(import.meta.url);
const playwrightDir = dirname(require.resolve("playwright/package.json"));
const playwrightVersion = (require("playwright/package.json") as { version: string }).version;

// Pinned to our own Playwright: a bare `npx playwright` in the user's repo may fetch another version,
// which downloads a Chromium build this one can't use.
export const INSTALL_COMMAND = `npx playwright@${playwrightVersion} install chromium --only-shell`;
const DEPS_COMMAND = `sudo npx playwright@${playwrightVersion} install-deps chromium`;

type LaunchDeps = { launch: () => Promise<Browser>; install: () => Promise<void>; env: NodeJS.ProcessEnv };
const realDeps: LaunchDeps = { launch: () => chromium.launch(), install: installChromium, env: process.env };

/** Launch Chromium. The first time on a machine, download the build our Playwright expects, then retry once. */
export async function launchChromium(deps: LaunchDeps = realDeps): Promise<{ browser: Browser; downloaded: boolean }> {
  try {
    return { browser: await deps.launch(), downloaded: false };
  } catch (e) {
    const message = (e as Error).message;
    if (!isMissingBrowser(message)) throw new UserError(chromiumError(message));
    if (deps.env[NO_DOWNLOAD_ENV]) throw new UserError(chromiumError(message));
  }
  await deps.install();
  try {
    return { browser: await deps.launch(), downloaded: true };
  } catch (e) {
    throw new UserError(chromiumError((e as Error).message));
  }
}

/** Start and close Chromium so a missing or broken browser fails before minutes of builds, not after. */
export async function ensureChromium(deps?: LaunchDeps): Promise<boolean> {
  const { browser, downloaded } = await launchChromium(deps);
  await browser.close();
  return downloaded;
}

export function isMissingBrowser(message: string): boolean {
  return /Executable doesn't exist|playwright install/.test(message);
}

/** A missing browser, missing system libraries and a browser the OS won't start need different fixes. */
export function chromiumError(message: string): string {
  const first = message.split("\n")[0] ?? "";
  if (isMissingBrowser(message)) return `Chromium is not installed. Run: ${INSTALL_COMMAND}\n${first}`;
  if (/missing dependencies|error while loading shared libraries/.test(message))
    return `Chromium needs system libraries that are not installed. Run: ${DEPS_COMMAND}\n${first}`;
  return `Chromium is installed but could not start. ${SANDBOX_HINT}\n${first}`;
}

/** Download with our own Playwright's installer, so the build always matches. Output goes to stderr only. */
function installChromium(): Promise<void> {
  progress(`downloading Chromium for Playwright ${playwrightVersion} (once per machine)`);
  const show = !!process.stderr.isTTY;
  const args = [join(playwrightDir, "cli.js"), "install", "chromium", "--only-shell", ...(show ? [] : ["--no-progress"])];
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, args, { stdio: ["ignore", show ? 2 : "pipe", show ? 2 : "pipe"] });
    let out = "";
    p.stdout?.on("data", (d: Buffer) => {
      out += d.toString();
    });
    p.stderr?.on("data", (d: Buffer) => {
      out += d.toString();
    });
    p.on("error", (e) => reject(downloadError(e.message)));
    p.on("close", (code) => (code === 0 ? resolve() : reject(downloadError(tail(out, 10) || `exit ${code}`))));
  });
}

function downloadError(detail: string): UserError {
  return new UserError(
    `could not download Chromium. Without network access (some agent sandboxes), run this once where you have it: ${INSTALL_COMMAND}\n${detail}`,
  );
}
