import "dotenv/config";

import { JsonlStore, LeashDeniedError, createLeash, explorerTxUrl, formatUsd } from "../src/index.js";
import type { LeashPolicy } from "../src/index.js";

/**
 * Customers of the Orbit Analyst. Each one is a Leash-governed agent that buys a
 * report. Run it again on other days: repeat usage is what the dashboards measure.
 *   npm run demo:customers -- --rounds 3 --delay 4000
 */

const HUB = process.env.HUB_URL ?? "http://localhost:4023";
const hubHost = new URL(HUB).host;
const network = process.env.STELLAR_NETWORK ?? "stellar:testnet";

function arg(flag: string, fallback: string): string {
  const i = process.argv.indexOf(flag);
  return i === -1 ? fallback : (process.argv[i + 1] ?? fallback);
}
const rounds = Number(arg("--rounds", "3"));
const delayMs = Number(arg("--delay", "4000"));

const policy: LeashPolicy = {
  version: 1,
  allowHosts: [hubHost],
  perPaymentMaxUsd: 0.06,
  limits: [{ window: "day", maxUsd: 0.5, scope: "agent" }],
  maxPaymentsPerMinute: 10,
};

const customers = [
  { name: "research-bot", env: "AGENT_A_SECRET", every: 1 },
  { name: "scraper-bot", env: "AGENT_B_SECRET", every: 2 },
  { name: "rogue-bot", env: "AGENT_C_SECRET", every: 3 },
];
const store = new JsonlStore(process.env.LEDGER_PATH ?? "data/ledger.jsonl");

async function main(): Promise<void> {
  const agents = customers.map((c) => {
    const secret = process.env[c.env];
    if (!secret) {
      console.error(`${c.env} is not set.`);
      process.exit(1);
    }
    return { ...c, leash: createLeash({ agentId: `${c.name}@orbit`, secretKey: secret, network, policy, store }) };
  });

  for (let round = 1; round <= rounds; round += 1) {
    console.log(`--- round ${round}/${rounds} ---`);
    for (const a of agents) {
      if (round % a.every !== 0) continue;
      try {
        const res = await a.leash.fetch(`${HUB}/api/analyst/report?topic=stellar-x402-round-${round}`);
        const header = res.headers.get("PAYMENT-RESPONSE");
        let tx = "";
        if (header) {
          try {
            const t = (JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { transaction?: string }).transaction;
            if (t) tx = ` ${explorerTxUrl(network, t)}`;
          } catch { /* ignore */ }
        }
        const body = await res.text();
        console.log(`[${a.name}] ${res.ok ? "OK" : `HTTP ${res.status}`} report ${formatUsd(0.05)}${tx}${res.ok ? "" : " " + body.slice(0, 120)}`);
        if (res.ok) {
          try {
            console.log(`    ${(JSON.parse(body) as { summary?: string }).summary ?? ""}`);
          } catch { /* not JSON: nothing to show */ }
        }
      } catch (error) {
        console.log(`[${a.name}] ${error instanceof LeashDeniedError ? `BLOCKED [${error.code}] ${error.message}` : `ERROR ${error instanceof Error ? error.message : String(error)}`}`);
      }
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  await Promise.all(agents.map((a) => a.leash.flush()));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
