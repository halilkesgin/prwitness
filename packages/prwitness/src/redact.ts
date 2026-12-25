/**
 * Console and page errors end up in run records, git notes and PR comments, so secrets and personal data
 * must be masked before they are stored. Masking is deterministic: the same error in base and head
 * still reads the same, which keeps the error comparison working.
 */
const RULES: Array<[RegExp, string]> = [
  // JSON Web Tokens: three base64url parts, the first starting with a JSON header.
  [/\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{5,}/g, "[jwt]"],
  // Authorization header values.
  [/\b(Bearer|Basic|Token)\s+[\w~+/.=-]{8,}/gi, "$1 [redacted]"],
  // Credentials inside URLs: scheme://user:password@host
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, "$1[redacted]@"],
  // key=value or key: value pairs whose key names a secret (cookies, query strings, JSON, headers).
  [
    /((?:["']?)\b[\w-]*(?:token|secret|password|passwd|pwd|session|sid|cookie|api[_-]?key|auth|credential|signature)[\w-]*["']?\s*[:=]\s*["']?)[^\s"'&;,}]+/gi,
    "$1[redacted]",
  ],
  [/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, "[email]"],
  // Known cloud credentials can be shorter than the catch-all threshold or end in a dash.
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, "[secret]"],
  [/\bxox[bp]-[A-Za-z0-9_-]+/g, "[secret]"],
  [/\bAIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g, "[secret]"],
  // Card-like numbers: 13–19 digits, optionally grouped by spaces or dashes.
  [/\b\d(?:[ -]?\d){12,18}\b/g, "[number]"],
  // Long opaque strings (API keys, hashes in messages) that the rules above didn't catch.
  [/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g, "[secret]"],
];

export function redact(text: string): string {
  return RULES.reduce((s, [pattern, replacement]) => s.replace(pattern, replacement), text);
}
