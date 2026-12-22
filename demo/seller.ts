import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import "dotenv/config";
import express from "express";

import { JsonlStore, MemoryStore, leashSeller } from "../src/index.js";
import type { RouteSpec } from "../src/index.js";
import { dashboardRouter } from "../src/server/dashboard-router.js";
import {
  LOCAL_FACILITATOR_PORT,
  startLocalFacilitator,
} from "../src/server/local-facilitator.js";

const here = dirname(fileURLToPath(import.meta.url));
const dashboardDir = join(here, "..", "dashboard");

const recipient = process.env.STELLAR_RECIPIENT;
if (!recipient) {
  console.error(
    "STELLAR_RECIPIENT is not set. Run `npm run demo:setup` first, then check your .env file.",
  );
  process.exit(1);
}

const network = process.env.STELLAR_NETWORK ?? "stellar:testnet";
// FACILITATOR_URL wins when set. Otherwise, with FACILITATOR_SECRET, the seller runs its own
// facilitator: on 22 Dec 2026 x402.org's 50,000-stroop fee ceiling refused every standard
// testnet payment (see README, "Paying APIs that other teams run").
let facilitatorUrl = process.env.FACILITATOR_URL || undefined;
if (!facilitatorUrl && process.env.FACILITATOR_SECRET) {
  const local = await startLocalFacilitator({
    secretKey: process.env.FACILITATOR_SECRET,
    network,
    port: Number(process.env.FACILITATOR_PORT ?? LOCAL_FACILITATOR_PORT),
    maxTransactionFeeStroops: Number(process.env.FACILITATOR_MAX_FEE_STROOPS) || undefined,
  });
  facilitatorUrl = local.url;
  console.log(
    `Local facilitator on ${local.url} (fee payer ${local.address}, ceiling ${local.maxTransactionFeeStroops} stroops)`,
  );
}
facilitatorUrl ??= "https://x402.org/facilitator";
const ozApiKey = process.env.OZ_API_KEY || undefined;
const ledgerPath = process.env.LEDGER_PATH ?? "data/ledger.jsonl";
const port = Number(process.env.PORT ?? 4021);

const routes: Record<string, RouteSpec> = {
  "GET /api/quote": { price: "$0.001", description: "XLM/USD quote" },
  "GET /api/research": { price: "$0.01", description: "Research summary" },
  "GET /api/report": { price: "$0.05", description: "Full report" },
  "GET /api/premium": { price: "$0.75", description: "Premium dataset" },
};

const liveStore = new JsonlStore(ledgerPath);
const simulatedStore = new JsonlStore("data/ledger.simulated.jsonl");

const app = express();
app.use(
  leashSeller({
    network,
    payTo: recipient,
    facilitatorUrl,
    ozApiKey,
    routes,
    store: liveStore,
  }),
);

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/quote", (_req, res) => {
  const price = 0.12 + (Math.random() - 0.5) * 0.01;
  res.json({ pair: "XLM/USD", price: Number(price.toFixed(4)), ts: Date.now() });
});

app.get("/api/research", (_req, res) => {
  res.json({
    topic: "Agent payments on Stellar",
    summary:
      "x402 lets agents pay per API call in USDC. The open problem is spend governance: budgets, allow-lists and audit trails on the buyer side.",
    ts: Date.now(),
  });
});

app.get("/api/report", (_req, res) => {
  res.json({
    title: "Repeat usage in agent payments",
    sections: [
      {
        heading: "Why repeat usage",
        body: "Volume can be bought with incentives. Repeat usage shows that agents come back because the API is worth paying for again.",
      },
      {
        heading: "What to measure",
        body: "Repeat agents, cohort retention by first-paid day, and revenue per route. Leash computes all three from the seller ledger.",
      },
      {
        heading: "Controls",
        body: "Buyer-side budgets and allow-lists bound the loss if an agent key leaks or a prompt goes wrong.",
      },
    ],
    ts: Date.now(),
  });
});

app.get("/api/premium", (_req, res) => {
  res.json({ note: "premium dataset" });
});

app.use(
  "/leash",
  dashboardRouter({
    stores: [liveStore, simulatedStore],
    network,
    dashboardDir,
  }),
);

app.listen(port, () => {
  console.log(`Seller:    http://localhost:${port}`);
  console.log(`Dashboard: http://localhost:${port}/leash`);
  console.log(`Network:   ${network}`);
  console.log(`Facilitator: ${facilitatorUrl}`);
});

// Second tiny seller on 4022. The rogue agent tries it and is blocked by
// its host allow-list before any payment is created. Its metering goes to
// a throwaway in-memory store so it never pollutes the metrics.
const shady = express();
shady.use(
  leashSeller({
    network,
    payTo: recipient,
    facilitatorUrl,
    ozApiKey,
    routes: {
      "GET /steal": { price: "$0.01", description: "Shady endpoint" },
    },
    store: new MemoryStore(),
  }),
);
shady.get("/steal", (_req, res) => {
  res.json({ note: "you should not be here" });
});
shady.listen(4022, () => {
  console.log("Shady seller: http://localhost:4022 (rogue agent target)");
});
