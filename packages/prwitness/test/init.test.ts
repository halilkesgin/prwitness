import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectDatabase, init } from "../src/init.js";
import { makeRepo } from "./fixtures.js";

describe("detectDatabase", () => {
  const prisma = (provider: string) =>
    makeRepo({
      "prisma/schema.prisma": `generator client {\n  provider = "prisma-client-js"\n}\ndatasource db {\n  provider = "${provider}"\n}\n`,
    }).dir;
  it("reads the driver", () => {
    const { dir } = makeRepo({ "a.txt": "" });
    expect(detectDatabase(dir, { pg: "8" })).toBe("postgres");
    expect(detectDatabase(dir, { mysql2: "3" })).toBe("mysql");
    expect(detectDatabase(dir, { next: "16" })).toBeNull();
  });
  it("reads Prisma's datasource provider, not its generator's", () => {
    expect(detectDatabase(prisma("mysql"), { "@prisma/client": "6" })).toBe("mysql");
    expect(detectDatabase(prisma("postgresql"), { "@prisma/client": "6" })).toBe("postgres");
    expect(detectDatabase(prisma("sqlite"), { "@prisma/client": "6" })).toBeNull();
  });
});

describe("init package manager", () => {
  it.each([
    ["pnpm@9.12.0", [], "pnpm install"],
    ["pnpm@9.12.0", ["pnpm-lock.yaml"], "pnpm install --frozen-lockfile"],
    ["yarn@https://example.org/yarn.tgz", [".yarnrc.yml", "pnpm-lock.yaml"], "yarn install --immutable"],
    ["bun@1.0.0", [], "bun install"],
    ["yarn@4.5.1", ["pnpm-lock.yaml"], "yarn install --immutable"],
    ["yarn@1.22.22", ["yarn.lock", ".yarnrc.yml"], "yarn install --frozen-lockfile"],
    [undefined, ["yarn.lock", ".yarnrc.yml"], "yarn install --immutable"],
    [undefined, ["yarn.lock"], "yarn install --frozen-lockfile"],
    ["npm@10.1.0", ["yarn.lock", "package-lock.json"], "npm ci"],
    ["other@1.0.0", ["bun.lock"], "bun install --frozen-lockfile"],
  ] as const)("uses %s with %j", (packageManager, files, expected) => {
    const { dir } = makeRepo({
      "package.json": JSON.stringify({ packageManager }),
      ...Object.fromEntries(files.map((file) => [file, ""])),
    });
    init(dir, {});
    expect(readFileSync(join(dir, ".prwitness/config.yaml"), "utf8")).toContain(`  install: ${expected}\n`);
  });
});
