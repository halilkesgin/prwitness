import { expect, it, vi } from "vitest";
import { makeRepo } from "./fixtures.js";

it("prints a single JSON object with the affected flows and their reasons", async () => {
  const { dir, commit } = makeRepo({
    ".prwitness/config.yaml": "version: 1\napp: {}\nflows:\n  - id: home\n    path: /\n",
    "app/page.tsx": "export default function Home() {}",
  });
  commit({ "app/page.tsx": "export default function Home() { return null; }" }, "edit home");
  const argv = process.argv;
  try {
    process.argv = ["node", "prwitness", "impact", "--base", "HEAD~1", "--head", "HEAD", "--format", "json"];
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await import("../src/cli.js");
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(log.mock.calls[0]?.[0])).toEqual({
      changed: ["app/page.tsx"],
      flows: ["home"],
      allFlows: false,
      why: "import graph",
      reason: { home: "app/page.tsx" },
    });
  } finally {
    process.argv = argv;
    vi.restoreAllMocks();
  }
});
