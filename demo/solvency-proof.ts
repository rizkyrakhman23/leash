import "dotenv/config";

import { JsonlStore, LeashDeniedError, createLeash, explorerTxUrl } from "../src/index.js";

/**
 * Real-network proof of the solvency rule: an agent with a $0.003 float and no
 * revenue tries to buy five $0.001 quotes. The first three settle on Stellar
 * testnet, the last two are blocked with INSOLVENT before any money moves.
 */

const network = process.env.STELLAR_NETWORK ?? "stellar:testnet";
const secret = process.env.AGENT_B_SECRET;
if (!secret) {
  console.error("AGENT_B_SECRET is not set.");
  process.exit(1);
}
const store = new JsonlStore("data/ledger.solvency-proof.jsonl");
const leash = createLeash({
  agentId: "broke-agent",
  secretKey: secret,
  network,
  store,
  policy: { version: 1, allowHosts: ["localhost:4021"], solvency: { seedFloatUsd: 0.003, maxSpendRatio: 0.5 } },
  revenue: async () => 0,
});

for (let i = 1; i <= 5; i += 1) {
  try {
    const res = await leash.fetch("http://localhost:4021/api/quote");
    const header = res.headers.get("PAYMENT-RESPONSE");
    const tx = header ? (JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { transaction?: string }).transaction : undefined;
    await res.text();
    console.log(`call ${i}: PAID ${tx ? explorerTxUrl(network, tx) : ""}`);
  } catch (error) {
    console.log(`call ${i}: ${error instanceof LeashDeniedError ? `BLOCKED [${error.code}] ${error.message}` : String(error)}`);
  }
}
console.log("headroom left:", (await leash.solvencyHeadroomUsd()).toFixed(4));
