import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { connectAdmin, hashLockfile } from "../src/prepare.js";
import { errorText } from "../src/proc.js";

describe("connectAdmin", () => {
  it("names the server and the setting when nothing listens", async () => {
    await expect(connectAdmin("postgres://postgres@127.0.0.1:1/postgres")).rejects.toThrow(
      /could not connect to Postgres at 127\.0\.0\.1:1 \(database\.admin_url in \.prwitness\/config\.yaml\): .*ECONNREFUSED.*Is it running\?/,
    );
  });
});

describe("errorText", () => {
  it("uses the first inner error when the message is empty", () => {
    expect(errorText(new AggregateError([new Error("connect ECONNREFUSED ::1:5432")], ""))).toBe("connect ECONNREFUSED ::1:5432");
    expect(errorText(Object.assign(new Error(""), { code: "ECONNRESET" }))).toBe("ECONNRESET");
    expect(errorText(new Error("plain"))).toBe("plain");
  });
});

describe("hashLockfile", () => {
  it("is null without a lockfile", () => {
    expect(hashLockfile(mkdtempSync(join(tmpdir(), "prwitness-lock-")))).toBeNull();
  });

  it("changes when the lockfile changes", () => {
    const dir = mkdtempSync(join(tmpdir(), "prwitness-lock-"));
    writeFileSync(join(dir, "pnpm-lock.yaml"), "a: 1\n");
    const first = hashLockfile(dir);
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    writeFileSync(join(dir, "pnpm-lock.yaml"), "a: 2\n");
    expect(hashLockfile(dir)).not.toBe(first);
  });
});
