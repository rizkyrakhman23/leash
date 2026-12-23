import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import "dotenv/config";
import express from "express";

import { JsonlStore, MemoryStore, leashSeller } from "../src/index.js";
import type { RouteSpec } from "../src/index.js";
import { fetchX402Activity, fetchXlmUsdcDay, fetchXlmUsdcQuote } from "../src/orbit/market.js";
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
  "GET /api/quote": { price: "$0.001", description: "XLM/USDC best bid and ask, Stellar mainnet DEX" },
  "GET /api/trades": { price: "$0.001", description: "XLM/USDC over the last 24 hours, Stellar mainnet DEX" },
  "GET /api/research": { price: "$0.01", description: "x402 settlements on Stellar mainnet, last 7 days" },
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

// Real data, read from public sources when asked and kept for a short while. If a source does
// not answer, the route answers 502: x402 then does not settle, so the buyer is not charged.
function cached<T>(ttlMs: number, load: () => Promise<T>): () => Promise<{ data: T; fetchedAt: number }> {
  let last: { data: T; fetchedAt: number } | undefined;
  return async () => {
    if (!last || Date.now() - last.fetchedAt > ttlMs) {
      last = { data: await load(), fetchedAt: Date.now() };
    }
    return last;
  };
}
const quote = cached(10_000, () => fetchXlmUsdcQuote());
const trades = cached(60_000, () => fetchXlmUsdcDay());
const x402Week = cached(600_000, () => fetchX402Activity());

function serve<T>(source: () => Promise<{ data: T; fetchedAt: number }>, label: string) {
  return async (_req: express.Request, res: express.Response) => {
    try {
      const { data, fetchedAt } = await source();
      res.json({ ...data, source: label, fetchedAt: new Date(fetchedAt).toISOString() });
    } catch (error) {
      res.status(502).json({ error: "upstream_unavailable", message: error instanceof Error ? error.message : String(error) });
    }
  };
}

app.get("/api/quote", serve(quote, "Stellar mainnet DEX order book, read from Horizon"));
app.get("/api/trades", serve(trades, "Stellar mainnet DEX hourly trades, read from Horizon"));
app.get("/api/research", serve(x402Week, "Leash live report of x402 settlements on Stellar mainnet"));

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
