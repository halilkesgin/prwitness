import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = join(import.meta.dirname, "..", "skills");

describe("skills", () => {
  it.each(readdirSync(dir))("%s has front matter that agents can load", (skill) => {
    const text = readFileSync(join(dir, skill, "SKILL.md"), "utf8");
    const front = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "";
    expect(front).toMatch(new RegExp(`^name: ${skill}$`, "m"));
    // Agents pick a skill by its description, so it must say what the skill does and when to use it.
    expect(front).toMatch(/^description: .{60,1024}$/m);
    // init rewrites `npx prwitness ` to the project's own invocation; other spellings would be missed.
    expect(text).not.toMatch(/\bnpx prwitness@/);
  });
});
