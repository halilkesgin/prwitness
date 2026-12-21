import { describe, expect, it } from "vitest";
import { detectDatabase } from "../src/init.js";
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
