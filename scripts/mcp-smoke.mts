// Drives the Leash MCP server the way Claude or Cursor would, over stdio.
// With LEASH_VAULT_CONTRACT_ID set, each paid call is first funded by the on-chain vault.
//
//   npx tsx scripts/mcp-smoke.mts <url> [<url> ...]
//
// Reads LEASH_AGENT_SECRET (or VAULT_AGENT_SECRET) and LEASH_VAULT_CONTRACT_ID (or
// VAULT_USDC_CONTRACT_ID) from .env and passes them to the server process only.
import "dotenv/config";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const urls = process.argv.slice(2);
const env: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
env.LEASH_AGENT_SECRET = process.env.LEASH_AGENT_SECRET ?? process.env.VAULT_AGENT_SECRET ?? "";
env.LEASH_VAULT_CONTRACT_ID = process.env.LEASH_VAULT_CONTRACT_ID ?? process.env.VAULT_USDC_CONTRACT_ID ?? "";
env.LEASH_LEDGER_PATH = process.env.LEASH_LEDGER_PATH ?? "data/ledger.mcp-smoke.jsonl";

const client = new Client({ name: "leash-smoke", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: "npx", args: ["tsx", "src/mcp/server.ts"], env }));
console.log("tools:", (await client.listTools()).tools.map((t) => t.name).join(", "));
for (const url of urls) {
  const r = await client.callTool({ name: "leash_fetch", arguments: { url } });
  const out = (r.content as { text: string }[]).map((c) => c.text).join("\n");
  console.log(`\nleash_fetch ${url}${r.isError ? " (refused)" : ""}\n${out.slice(0, 600)}`);
}
await client.close();
