// Prototype PRWitness MCP server: only initialize and tools/list, to measure what its tool schemas cost a session.
// Run by Claude Code through --mcp-config in docs/mcp-cost.md. Not shipped: it exists to measure schema cost.
import { createInterface } from "node:readline";

const tools = [
  {
    name: "prwitness_verify",
    description:
      "Run the base and head versions of the app side by side and report what changed in real behavior: page time (ready_ms, hydration_ms, ttfb_ms), SQL queries, requests and console errors, beyond a measured noise band. Use after changing app code and before saying the task is done. Returns a short report; exit result pass or fail.",
    inputSchema: {
      type: "object",
      properties: {
        base: { type: "string", description: "Base git ref. Default: config default_base (main)." },
        head: { type: "string", description: "Head git ref. Default: the working tree, uncommitted changes included." },
        flows: { type: "array", items: { type: "string" }, description: "Flow ids to run instead of impact analysis." },
        all_flows: { type: "boolean", description: "Run every flow." },
        intent: { type: "string", description: "Path to an intent YAML saying what the change should and shouldn't do." },
        rounds: { type: "integer", minimum: 5, description: "Measured rounds per arm. Default 15." },
      },
    },
  },
  {
    name: "prwitness_report",
    description: "Print the last run's report again. format: agent (short), md (full) or json (run record).",
    inputSchema: { type: "object", properties: { format: { type: "string", enum: ["agent", "md", "json"] } } },
  },
  {
    name: "prwitness_show",
    description: "Show one finding of the last run with its evidence (samples, SQL statements added or removed, errors).",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "Finding id such as F1." } }, required: ["id"] },
  },
  {
    name: "prwitness_impact",
    description: "List which flows a change affects and why, without running anything.",
    inputSchema: { type: "object", properties: { base: { type: "string" }, head: { type: "string" } } },
  },
];
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  if (msg.method === "initialize")
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: msg.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "prwitness", version: "0.0.0" },
      },
    });
  else if (msg.method === "tools/list") send({ jsonrpc: "2.0", id: msg.id, result: { tools } });
  else send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "not implemented" } });
});
