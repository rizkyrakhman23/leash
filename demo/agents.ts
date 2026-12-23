import "dotenv/config";

import {
  JsonlStore,
  LeashDeniedError,
  createLeash,
  explorerTxUrl,
  formatUsd,
} from "../src/index.js";
import type { Leash, LeashPolicy } from "../src/index.js";
import {
  researchBotPolicy,
  rogueBotPolicy,
  scraperBotPolicy,
} from "./policies.js";

const BASE = "http://localhost:4021";
const SHADY = "http://localhost:4022";
const network = process.env.STELLAR_NETWORK ?? "stellar:testnet";
const ledgerPath = process.env.LEDGER_PATH ?? "data/ledger.jsonl";

function argValue(flag: string, fallback: string): string {
  const index = process.argv.indexOf(flag);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}

const rounds = Number(argValue("--rounds", "5"));
const delayMs = Number(argValue("--delay", "1500"));
const only = argValue("--only", "");

const store = new JsonlStore(ledgerPath);

interface AgentSpec {
  name: string;
  secretEnv: string;
  policy: LeashPolicy;
  plan: (round: number) => string[];
}

const specs: AgentSpec[] = [
  {
    name: "research-bot",
    secretEnv: "AGENT_A_SECRET",
    policy: researchBotPolicy,
    plan: (round) => {
      const calls = [
        `${BASE}/api/quote`,
        `${BASE}/api/quote`,
        `${BASE}/api/quote`,
        `${BASE}/api/research`,
      ];
      if (round % 2 === 0) {
        calls.push(`${BASE}/api/report`);
      }
      return calls;
    },
  },
  {
    name: "scraper-bot",
    secretEnv: "AGENT_B_SECRET",
    policy: scraperBotPolicy,
    plan: () => Array.from({ length: 6 }, () => `${BASE}/api/quote`),
  },
  {
    name: "rogue-bot",
    secretEnv: "AGENT_C_SECRET",
    policy: rogueBotPolicy,
    plan: () => [
      `${BASE}/api/premium`,
      `${SHADY}/steal`,
      `${BASE}/api/quote`,
    ],
  },
];

const PRICE_BY_PATH: Record<string, number> = {
  "/api/quote": 0.001,
  "/api/research": 0.01,
  "/api/report": 0.05,
  "/api/premium": 0.75,
  "/steal": 0.01,
};

async function callAgent(leash: Leash, name: string, url: string): Promise<void> {
  const parsed = new URL(url);
  const price = PRICE_BY_PATH[parsed.pathname] ?? 0;
  try {
    const res = await leash.fetch(url);
    const header =
      res.headers.get("PAYMENT-RESPONSE") ??
      res.headers.get("X-PAYMENT-RESPONSE");
    let txNote = "";
    if (header) {
      try {
        const decoded = JSON.parse(
          Buffer.from(header, "base64").toString("utf8"),
        ) as { transaction?: string };
        if (decoded.transaction) {
          txNote = ` tx ${decoded.transaction.slice(0, 8)}... ${explorerTxUrl(network, decoded.transaction)}`;
        }
      } catch {
        txNote = "";
      }
    }
    console.log(
      `[${name}] ${res.ok ? "OK" : `HTTP ${res.status}`} GET ${parsed.pathname} ${formatUsd(price)}${txNote}`,
    );
    await res.text().catch(() => "");
  } catch (error) {
    if (error instanceof LeashDeniedError) {
      console.log(
        `[${name}] BLOCKED GET ${parsed.pathname} [${error.code}] ${error.message}`,
      );
    } else {
      console.log(
        `[${name}] ERROR GET ${parsed.pathname} ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

async function main(): Promise<void> {
  const agents: { spec: AgentSpec; leash: Leash }[] = [];
  for (const spec of specs) {
    if (only && spec.name !== only) {
      continue;
    }
    const secret = process.env[spec.secretEnv];
    if (!secret) {
      console.error(
        `${spec.secretEnv} is not set. Run \`npm run demo:setup\` and fill .env first.`,
      );
      process.exit(1);
    }
    agents.push({
      spec,
      leash: createLeash({
        agentId: spec.name,
        secretKey: secret,
        network,
        policy: spec.policy,
        store,
      }),
    });
  }

  for (let round = 0; round < rounds; round += 1) {
    console.log(`--- round ${round + 1}/${rounds} ---`);
    for (const { spec, leash } of agents) {
      for (const url of spec.plan(round)) {
        await callAgent(leash, spec.name, url);
      }
    }
    if (round < rounds - 1 && delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  // A failed paid call is settled from the chain in the background; wait for those outcomes.
  await Promise.all(agents.map(({ leash }) => leash.flush()));
  console.log("--- summary ---");
  for (const { spec, leash } of agents) {
    const summary = await leash.summary();
    console.log(
      `[${spec.name}] spent today ${formatUsd(summary.spentTodayUsd)}, lifetime ${formatUsd(summary.spentLifetimeUsd)}, payments ${summary.payments}, denied ${summary.denied}`,
    );
  }
  console.log(`Dashboard: ${BASE}/leash`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
