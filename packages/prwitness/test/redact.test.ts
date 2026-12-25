import { describe, expect, it } from "vitest";
import { redact } from "../src/redact.js";

describe("redact", () => {
  it.each([
    ["Bearer abcdef123456789", "Bearer [redacted]"],
    ["jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.abc123def456", "jwt [jwt]"],
    ["cookie: session_id=s3cr3tvalue; theme=dark", "cookie: [redacted]; theme=dark"],
    ["GET /api?token=abc123&page=2 failed", "GET /api?token=[redacted]&page=2 failed"],
    ['{"password":"hunter2","name":"x"}', '{"password":"[redacted]","name":"x"}'],
    ["connect postgres://app:pw123@db:5432/x refused", "connect postgres://[redacted]@db:5432/x refused"],
    ["user jane.doe+test@example.co.uk not found", "user [email] not found"],
    ["card 4242 4242 4242 4242 declined", "card [number] declined"],
    ["key fake_key_0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d failed", "key [secret] failed"],
  ])("masks %s", (input, expected) => {
    expect(redact(input)).toBe(expected);
  });

  it.each(["AKIA" + "A1".repeat(8), "ASIA" + "B2".repeat(8), "xoxb-" + "123-abc", "xoxp-" + "456-def", "AIza" + "a".repeat(34) + "-"])(
    "masks known key formats consistently: %s",
    (key) => {
      expect(redact(`failed (${key}), retry ${key}`)).toBe("failed ([secret]), retry [secret]");
    },
  );

  it("leaves ordinary words and incomplete prefixes alone", () => {
    const text = "ASIAN AKIA123 xoxb- AIzaShort";
    expect(redact(text)).toBe(text);
  });

  it("leaves ordinary error text alone", () => {
    const text = "TypeError: Cannot read properties of undefined (reading 'map') at EventsList (page.tsx:12:5)";
    expect(redact(text)).toBe(text);
  });

  it("is deterministic, so the same error matches across base and head", () => {
    const text = "fetch failed: Bearer abcdef123456789 for jane@example.com";
    expect(redact(text)).toBe(redact(text));
  });
});
