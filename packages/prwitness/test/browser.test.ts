import type { Browser } from "playwright";
import { describe, expect, it, vi } from "vitest";
import { chromiumError, INSTALL_COMMAND, launchChromium, NO_DOWNLOAD_ENV } from "../src/browser.js";
import { UserError } from "../src/config.js";

const MISSING = "browserType.launch: Executable doesn't exist at /x/chromium_headless_shell-1200/chrome\n╔══ npx playwright install ══╗";
const browser = { close: async () => {} } as Browser;

function deps(launches: Array<Browser | Error>, env: NodeJS.ProcessEnv = {}) {
  const launch = vi.fn(async () => {
    const next = launches.shift();
    if (next instanceof Error) throw next;
    return next as Browser;
  });
  return { launch, install: vi.fn(async () => {}), env };
}

describe("launchChromium", () => {
  it("does not download when Chromium starts", async () => {
    const d = deps([browser]);
    expect(await launchChromium(d)).toEqual({ browser, downloaded: false });
    expect(d.install).not.toHaveBeenCalled();
  });

  it("downloads a missing Chromium once, then retries", async () => {
    const d = deps([new Error(MISSING), browser]);
    expect(await launchChromium(d)).toEqual({ browser, downloaded: true });
    expect(d.install).toHaveBeenCalledOnce();
    expect(d.launch).toHaveBeenCalledTimes(2);
  });

  it("does not download when the opt-out is set, and names the pinned command", async () => {
    const d = deps([new Error(MISSING)], { [NO_DOWNLOAD_ENV]: "1" });
    await expect(launchChromium(d)).rejects.toThrow(UserError);
    await expect(launchChromium(deps([new Error(MISSING)], { [NO_DOWNLOAD_ENV]: "1" }))).rejects.toThrow(INSTALL_COMMAND);
    expect(d.install).not.toHaveBeenCalled();
  });

  it("does not download when Chromium is present but won't start", async () => {
    const d = deps([new Error("browserType.launch: Target page, context or browser has been closed")]);
    await expect(launchChromium(d)).rejects.toThrow(/could not start.*sandbox/);
    expect(d.install).not.toHaveBeenCalled();
  });
});

describe("chromiumError", () => {
  it("pins the install command to our own Playwright version", () => {
    expect(INSTALL_COMMAND).toMatch(/^npx playwright@\d+\.\d+\.\d+\S* install chromium --only-shell$/);
    expect(chromiumError(MISSING)).toContain(INSTALL_COMMAND);
  });

  it("tells missing system libraries apart from a sandbox refusal", () => {
    expect(chromiumError("Host system is missing dependencies to run browsers.")).toMatch(/system libraries.*install-deps chromium/);
    expect(chromiumError("browserType.launch: Target page, context or browser has been closed")).toMatch(/could not start.*sandbox/);
  });
});
