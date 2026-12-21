# MCP server: measured token cost

Should PRWitness ship an MCP server next to the CLI? The roadmap said: only if the measured token cost justifies it. Measured on 2026-12-21, the answer is **no**. An MCP server adds tokens to every session and saves none, so the agent keeps calling the CLI through the shell.

## What was compared

The same Claude Code session in three copies of the example app (`scripts/example-repo.sh`):

- **bare**: no PRWitness skills, no MCP server
- **skills**: the three skills `prwitness init` installs (`.claude/skills/prwitness-*`)
- **mcp**: no skills, and a prototype PRWitness MCP server with four tools (`verify`, `report`, `show`, `impact`), whose descriptions and parameters mirror the CLI ([prototype-server.mjs](../scripts/mcp-cost/prototype-server.mjs))

Each ran `claude -p "Reply with the single word ok. Use no tools." --output-format json --strict-mcp-config --mcp-config <file>` (Claude Code 2.1.353). The number is the request's total input tokens (`input_tokens` + cache creation + cache reads), which the JSON output reports. A further run asked the agent to name the PRWitness skills and MCP tools it could see, and it listed all three skills and all four tools.

## Results

| Setup  | Input tokens (two runs) | Over bare      |
| ------ | ----------------------- | -------------- |
| bare   | 24,688 · 24,648         | (±40 noise)    |
| skills | 24,655 · 24,655         | about 0        |
| mcp    | 24,714 · 24,714         | about +45 to +65 |

Sizes of what each approach puts in front of the model:

| Item                                   | Size        | When it loads                                   |
| -------------------------------------- | ----------- | ----------------------------------------------- |
| Skill listing (name + description × 3) | 983 chars   | Every session, within the client's skill budget |
| Skill bodies (`SKILL.md` × 3)          | 6,414 chars | Only the one the agent opens                    |
| MCP tool schemas (4 tools, full)       | 1,724 chars | Every request in clients that load them whole; names only where the client defers them |
| A report, CLI or MCP                   | same text   | Each call                                       |

## Reading

- **Claude Code defers MCP schemas.** Only tool names enter the context until a tool is searched for, so the server cost about 45–65 tokens per request. The skills cost nothing measurable here because the account already had many skills and Claude Code lists skills within a fixed budget: three more displace others rather than adding to it.
- **Other clients load MCP schemas whole.** There, the four tools are 1,724 characters, roughly 400–500 tokens, on every request of every session, used or not.
- **An MCP server saves nothing per call.** A verification returns the same report either way, and a shell call (`npx prwitness verify`) is no longer than a tool call. The agent still needs the workflow (when to verify, how to read a finding, when to write an intent), which lives in the skills. An MCP server would add its schemas on top of them, not replace them.

## When to measure again

- A client that agents use with PRWitness can't run shell commands but can call MCP tools.
- A sandboxed agent can reach an MCP server but not the CLI. Codex's `workspace-write` sandbox blocks the CLI ([agent trials](agent-trials.md)); whether an MCP server would run outside it has not been tested.
- Reports grow to where structured MCP results would be shorter than text.
