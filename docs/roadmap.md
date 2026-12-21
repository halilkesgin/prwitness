# Roadmap

[Design](design.md) · [Spike results](spike-2026-12.md) · Started: December 18, 2026

Open items (`- [ ]`) in the "Week", "Launch", "V1" and "V2" sections become GitHub issues with milestones via `scripts/github-setup.sh`. **Once the repository is on GitHub, the issues are the source of truth.** This file keeps the plan and the history.

**Rule** — Every stage ends with a **pass condition**. Don't move on until it's met.

## Status at a glance

| Stage                                                                   | Planned          | Status                                                                    |
| ----------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------- |
| Decisions and validation                                                | Dec 21–27, 2026  | Mostly done: name, domain, repo, license, contact decided. Interviews open |
| Spike                                                                   | Dec 28 – Jan 10  | ✅ Done early (Dec 18). Technical pass condition met                      |
| Local MVP: runner, probes, diff, impact, intent, report, skills, `init` | Jan 11 – Feb 14  | ✅ Working locally (Dec 18). 41 unit tests, 7 e2e checks                  |
| Open-source repo setup: docs, CI, templates, rules                      | Feb 15–21        | ✅ Public on GitHub, CI green, main protected                             |
| Launch prep and npm release                                             | by ~Feb 23, 2027 | Open                                                                      |
| V1: teams                                                               | Mar – Apr 2027   | Open                                                                      |
| V2: expansion                                                           | May 2027 onwards | Open                                                                      |

---

## Week 0 — Decisions and validation

- [x] Research the idea, competitors and 2027 expectations.
- [x] Write the design ([design.md](design.md)).
- [x] Name: PRWitness (renamed from ProofPR on Dec 18, 2026: npm refused `proofpr` as too similar to `proof-pr`, an existing "CLI for ProofPR" AI PR tool). npm, GitHub, `.com` and `.dev` were free.
- [ ] Register `prwitness.dev` (and optionally `prwitness.com`).
- [x] Domain: none for now. `prwitness.pingostudios.com` may be used for testing. Installed files (schemas, skills, CLI output) never point at a domain, only at the GitHub repo.
- [x] Repository: personal GitHub account (free), transferable to an organization later.
- [x] License: Apache-2.0 (`LICENSE`, `NOTICE`).
- [x] Contact email: support@pingostudios.com (Code of Conduct, security fallback).
- [ ] Run a trademark search for "PRWitness".
- [ ] Interview 5–10 developers who use coding agents: "When an agent sends you a PR, how do you check it?"

## Weeks 1–2 — Spike ✅

Proved that base and head can run side by side with low noise. Details: [spike-2026-12.md](spike-2026-12.md).

- [x] Demo app with a clean and a broken branch (N+1 query + 150 ms delay).
- [x] Worktrees, builds, servers, Playwright visits, SQL counts, base-twice noise band.
- [x] 4 of 4 runs consistent: no false alarms, both bugs caught every time.

## Weeks 3–7 — Local MVP ✅ (core)

Done in `packages/prwitness`:

- [x] Monorepo with npm workspaces, TypeScript strict, Vitest, Biome, CI workflow.
- [x] Runner: reusable worktrees outside the repo, install only when the lockfile changes, build only when the commit changes, per-version databases, free ports, process-group cleanup.
- [x] Probes: ready time, TTFB, network requests, console and page errors, SQL via `pg_stat_statements`.
- [x] Three arms (base A, base B, head) with rotated order and warm-up; noise band plus Mann–Whitney.
- [x] Request normalization (build hashes, UUIDs, query strings); unstable requests reported as noise.
- [x] Impact analysis: Next.js App Router routes (dynamic segments, route groups, layouts) and the import graph with tsconfig aliases; conservative fallback.
- [x] Working-tree snapshots without touching the index.
- [x] Intent files: expected / unexpected / contradicts / missing, `must_not_change`, manual notes; `file:line` errors.
- [x] Edited test assertions flagged for review.
- [x] Agent format within a token budget (test-enforced), Markdown report, JSON records, `git notes`.
- [x] `init`, `verify`, `show`, `report`, `impact`, `intent check`.
- [x] Skills `prwitness-verify` and `prwitness-intent` for `.claude/skills` and `.agents/skills`.
- [x] Example app with scenario patches and an end-to-end test.

Still open from the MVP plan:

- [x] Repeat-visit and in-app navigation scenarios (prefetch on and off).
- [x] Wait for hydration ("interactive"), not only visible content: `hydration_ms`.
- [x] Ready signal: tell an empty list and a loading skeleton apart from real content.
- [x] Privacy: mask cookies, tokens and personal data in console error text before storing it.
- [x] Record the lockfile hash and Postgres version in run records.
- [x] Coverage-based impact map (`NODE_V8_COVERAGE`) alongside the import graph. Browser-only code is still traced by imports.
- [x] JSON Schema for the run record, generated from the types.
- [x] Find the detection limit: plant 10–20 ms delays and measure how often they're caught, locally and on CI ([results](detection-limit.md)): 5 ms on a laptop, 10 ms on CI, no false positives.
- [x] End-to-end try in Claude Code and Codex ([docs/agent-trials.md](agent-trials.md)): Claude Code wrote a regression, PRWitness caught it, Claude fixed it. Codex is blocked by its sandbox until approved to run outside it.
- [x] Claude Code plugin manifest and `npx skills add` compatibility.

## Launch — target ~February 23, 2027

- [x] Create the GitHub repository (public: https://github.com/halilkesgin/prwitness) and run `scripts/github-setup.sh`.
- [x] First CI run on GitHub (Dec 18, 2026): `check` on Node 22 and 24 and all 7 e2e checks passed with 10 rounds, no tuning needed.
- [ ] Set up Changesets, tsdown bundling and npm Trusted Publishing; publish `0.1.0`.
- [x] Verify `npx prwitness init` in a clean Next.js project from npm.
- [ ] 60-second demo video: an agent adds a feature, an N+1 slips in, PRWitness catches it, the agent fixes it.
- [ ] Prepare 5 "good first issue" tickets.
- [ ] Post on Hacker News (Show HN), Reddit and X. Answer issues quickly in the first week.

## V1 — Teams (March – April 2027)

- [ ] GitHub Action that comments the Markdown report on pull requests.
- [x] Risk tiers from git history: change frequency, co-changing files, reverts and hotfixes.
- [x] Read AI provenance: Git AI notes and commit trailers (Agent Trace defines no storage location yet).
- [x] `policy.yaml`: evidence required per risk tier (more rounds, all flows).
- [ ] Function benchmarks with Tinybench for pure functions in changed files.
- [x] `bisect-regression` skill (`prwitness-bisect`): when did this break or get slower?
- [x] Flow steps: click, fill, login.
- [ ] Install tests for Cursor, Gemini CLI and Copilot. Confirm Antigravity support.

## V2 — Expansion (May 2027 onwards)

- [x] OpenTelemetry probe and a browserless API mode.
- [x] Examples for React (Vite), Express, Vue, Nuxt and SvelteKit.
- [x] MySQL and SQLite query probes.
- [x] Optional OpenTelemetry or PostHog reading to weigh risk by how much a flow is used.
- [x] Evaluation mode for AI labs: score agent output with intent and behavior evidence.
- [x] MCP server, only if measured token cost justifies it. Measured: it doesn't ([mcp-cost.md](mcp-cost.md)).
- [x] Documentation site.

## Later — on demand

- iOS (XCTest), Android (Macrobenchmark), Python and Go adapters.
- If large records get slow, profile first and move only the hot path to Rust.
