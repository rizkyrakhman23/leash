import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import "dotenv/config";
import { Keypair } from "@stellar/stellar-sdk";
import express from "express";
import type { NextFunction, Request, Response } from "express";

import {
  JsonlStore,
  LeashDeniedError,
  createLeash,
  leashSeller,
  netSpendUsd,
  solvencyCapUsd,
} from "../src/index.js";
import type { LeashPolicy } from "../src/index.js";
import { dashboardRouter } from "../src/server/dashboard-router.js";
import { observatoryRouter } from "../src/server/observatory-router.js";
import { orbitRouter } from "../src/server/orbit-router.js";

/**
 * Hub: the Orbit Analyst (a self-funding agent business), its public profit
 * and loss page, the Observatory, and the seller dashboard, on one port.
 * Needs the upstream demo seller on :4021 (`npm run demo:seller`).
 */

const here = dirname(fileURLToPath(import.meta.url));
const dashboardDir = join(here, "..", "dashboard");

function need(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`${name} is not set. Run \`npm run demo:setup\` and \`npm run demo:analyst\` first.`);
    process.exit(1);
  }
  return v;
}

const network = process.env.STELLAR_NETWORK ?? "stellar:testnet";
const port = Number(process.env.HUB_PORT ?? 4023);
const upstream = process.env.UPSTREAM_URL ?? "http://localhost:4021";
const upstreamHost = new URL(upstream).host;
// Same choice as demo:seller: FACILITATOR_URL if set, else the facilitator demo:seller runs.
const facilitatorUrl =
  process.env.FACILITATOR_URL ||
  (process.env.FACILITATOR_SECRET
    ? `http://localhost:${process.env.FACILITATOR_PORT ?? 4030}`
    : "https://x402.org/facilitator");
const REPORT_PRICE = "$0.05";
const ESTIMATED_COST_USD = 0.013; // one research call (0.01) + two quotes (0.002) + rounding

const analystSecret = need("ANALYST_SECRET");
const analyst = Keypair.fromSecret(analystSecret).publicKey();
const recipient = need("STELLAR_RECIPIENT");

const sellerStore = new JsonlStore("data/ledger.analyst-sales.jsonl");
const buyerStore = new JsonlStore("data/ledger.analyst-buys.jsonl");

const analystPolicy: LeashPolicy = {
  version: 1,
  allowHosts: [upstreamHost],
  perPaymentMaxUsd: 0.02,
  maxPaymentsPerMinute: 30,
  // The idea in one line: it can only spend what it has earned, plus a small float.
  solvency: { seedFloatUsd: 0.1, maxSpendRatio: 0.5 }, // float raised 0.05 -> 0.10 on 2026-12-21, see DECISIONS.md
};

async function revenueUsd(): Promise<number> {
  const sales = await sellerStore.list({ role: "seller", type: "settled" });
  return sales.reduce((sum, e) => sum + e.amountUsd, 0);
}

const leash = createLeash({
  agentId: "orbit-analyst",
  secretKey: analystSecret,
  network,
  policy: analystPolicy,
  store: buyerStore,
  revenue: revenueUsd,
});

const names: Record<string, string> = { [analyst]: "Orbit Analyst", [recipient]: "Data seller (:4021)" };
for (const [env, label] of [["AGENT_A_SECRET", "research-bot"], ["AGENT_B_SECRET", "scraper-bot"], ["AGENT_C_SECRET", "rogue-bot"]] as const) {
  if (process.env[env]) {
    names[Keypair.fromSecret(process.env[env] as string).publicKey()] = label;
  }
}

let balanceCache: { at: number; value: number | null } = { at: 0, value: null };
async function balanceUsd(): Promise<number | null> {
  if (Date.now() - balanceCache.at < 15_000) {
    return balanceCache.value;
  }
  try {
    const res = await fetch(`https://horizon-testnet.stellar.org/accounts/${analyst}`);
    const body = (await res.json()) as { balances?: { asset_code?: string; balance: string }[] };
    const line = body.balances?.find((b) => b.asset_code === "USDC");
    balanceCache = { at: Date.now(), value: line ? Number(line.balance) : 0 };
  } catch {
    balanceCache = { at: Date.now(), value: balanceCache.value };
  }
  return balanceCache.value;
}

async function buy(path: string): Promise<unknown> {
  const res = await leash.fetch(`${upstream}${path}`);
  if (!res.ok) {
    throw new Error(`Upstream ${path} answered HTTP ${res.status}`);
  }
  return res.json();
}

const app = express();

// Before the paywall: do not even quote a price when the agent cannot afford its inputs.
app.use("/api/analyst/report", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    // x402 settles after the handler runs, so the sale being served is not revenue yet.
    // Headroom must already cover the inputs; idle spending keeps a reserve for exactly this.
    const headroom = await leash.solvencyHeadroomUsd();
    if (headroom < ESTIMATED_COST_USD) {
      res.status(503).json({
        error: "out_of_working_capital",
        message: "The analyst has spent what it earned and is not selling right now. It resumes after new revenue.",
        headroomUsd: Number(headroom.toFixed(4)),
      });
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
});

app.use(
  leashSeller({
    network,
    payTo: analyst,
    facilitatorUrl,
    routes: { "GET /api/analyst/report": { price: REPORT_PRICE, description: "Orbit Analyst market report" } },
    store: sellerStore,
  }),
);

app.get("/api/analyst/report", async (req: Request, res: Response) => {
  const topic = String(req.query.topic ?? "agent payments on Stellar").slice(0, 80);
  try {
    // Sequential on purpose: one signing account, one payment at a time.
    const research = (await buy("/api/research")) as { summary?: string };
    const q1 = (await buy("/api/quote")) as { price?: number };
    const q2 = (await buy("/api/quote")) as { price?: number };
    const prices = [q1.price, q2.price].filter((p): p is number => typeof p === "number");
    const avg = prices.length ? prices.reduce((a, b) => a + b, 0) / prices.length : null;
    res.json({
      topic,
      summary: research.summary ?? "No summary available.",
      xlmUsd: avg === null ? null : Number(avg.toFixed(4)),
      sources: ["GET /api/research", "GET /api/quote x2"],
      economics: { priceUsd: 0.05, note: "Inputs were bought over x402 and are visible on /orbit/." },
      ts: Date.now(),
    });
  } catch (error) {
    if (error instanceof LeashDeniedError) {
      res.status(503).json({ error: "out_of_working_capital", code: error.code, message: error.message });
      return;
    }
    res.status(502).json({ error: "upstream_failed", message: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/health", (_req, res) => {
  res.json({ ok: true, analyst });
});

app.use(
  "/orbit",
  orbitRouter({
    dashboardDir,
    analyst,
    network,
    sellerStore,
    buyerStore,
    names,
    extras: async () => {
      const [revenue, history, balance] = await Promise.all([
        revenueUsd(),
        buyerStore.list({ role: "buyer", agentId: "orbit-analyst" }),
        balanceUsd(),
      ]);
      const spent = netSpendUsd(history, Number.NEGATIVE_INFINITY);
      const capUsd = solvencyCapUsd(analystPolicy, revenue);
      return {
        balanceUsd: balance,
        solvency: {
          floatUsd: analystPolicy.solvency!.seedFloatUsd,
          ratio: analystPolicy.solvency!.maxSpendRatio,
          capUsd,
          spentUsd: spent,
          headroomUsd: capUsd - spent,
        },
      };
    },
  }),
);
app.use("/observatory", observatoryRouter({ dashboardDir, exampleAddress: recipient, exampleNetwork: "testnet" }));
app.use(
  "/leash",
  dashboardRouter({
    stores: [new JsonlStore("data/ledger.jsonl"), sellerStore, buyerStore, new JsonlStore("data/ledger.simulated.jsonl")],
    network,
    dashboardDir,
  }),
);
app.get("/", (_req, res) => {
  res.redirect("/orbit/");
});

// An idle agent still has costs: it refreshes a price now and then. With no customers
// it burns its float slowly and then the solvency rule stops it.
const watchMs = Number(process.env.ORBIT_WATCH_MS ?? 180_000);
if (watchMs > 0) {
  setInterval(() => {
    // Keep a reserve: idle spending must never use up the money needed to serve a customer.
    leash
      .solvencyHeadroomUsd()
      .then((headroom) => (headroom > ESTIMATED_COST_USD + 0.005 ? buy("/api/quote") : undefined))
      .catch(() => undefined);
  }, watchMs).unref();
}

app.listen(port, () => {
  console.log(`Orbit Analyst:  http://localhost:${port}/orbit/`);
  console.log(`Observatory:    http://localhost:${port}/observatory/`);
  console.log(`Analyst address ${analyst}`);
  console.log(`Upstream seller ${upstream}`);
});
