import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { USDC_TESTNET_SAC } from "../src/constants.js";
import { usdToAtomic } from "../src/core/money.js";
import type { DenyCode, LedgerEvent } from "../src/types.js";

/**
 * Seeds data/ledger.simulated.jsonl with SIMULATED history for dashboard
 * development. Every event carries source: "simulated" and no txHash.
 * Deterministic: a seeded PRNG produces the same shape every run.
 */

const OUTPUT = "data/ledger.simulated.jsonl";
const DAY_MS = 86_400_000;
const AGENTS = 24;
const DAYS = 14;

function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(20261220);
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function fakeAddress(): string {
  let address = "G";
  for (let i = 0; i < 55; i += 1) {
    address += BASE32[Math.floor(rand() * BASE32.length)];
  }
  return address;
}

const ROUTES = [
  { route: "GET /api/quote", path: "/api/quote", price: 0.001, weight: 0.55 },
  { route: "GET /api/research", path: "/api/research", price: 0.01, weight: 0.25 },
  { route: "GET /api/report", path: "/api/report", price: 0.05, weight: 0.15 },
  { route: "GET /api/premium", path: "/api/premium", price: 0.75, weight: 0.05 },
];

function pickRoute() {
  const roll = rand();
  let cumulative = 0;
  for (const route of ROUTES) {
    cumulative += route.weight;
    if (roll <= cumulative) {
      return route;
    }
  }
  return ROUTES[0];
}

const DENY_CODES: DenyCode[] = [
  "KILL_SWITCH",
  "PER_PAYMENT_MAX",
  "WINDOW_LIMIT",
  "LIFETIME_BUDGET",
  "RATE_LIMIT",
  "HOST_NOT_ALLOWED",
  "HOST_DENIED",
  "PAYTO_NOT_ALLOWED",
  "PAYTO_DENIED",
  "NETWORK_NOT_ALLOWED",
  "ASSET_NOT_PRICED",
  "NEEDS_APPROVAL",
  "STORE_ERROR",
];

async function main(): Promise<void> {
  const reset = process.argv.includes("--reset");
  if (reset) {
    await rm(OUTPUT, { force: true });
  }

  const now = Date.now();
  const todayStart = Math.floor(now / DAY_MS) * DAY_MS;
  const events: LedgerEvent[] = [];
  let seq = 0;
  const nextId = (ts: number) => `sim-${ts}-${(seq += 1)}`;

  const agents = Array.from({ length: AGENTS }, (_, i) => ({
    name: `sim-agent-${i + 1}`,
    address: fakeAddress(),
    loyal: rand() < 0.4,
    firstDayOffset: Math.floor(rand() * 7), // joins in the first week
  }));

  for (const agent of agents) {
    for (let dayIndex = agent.firstDayOffset; dayIndex < DAYS; dayIndex += 1) {
      const age = dayIndex - agent.firstDayOffset;
      const returnProbability =
        age === 0 ? 1 : (agent.loyal ? 0.45 : 0.12) * Math.pow(0.85, age - 1);
      if (rand() > returnProbability) {
        continue;
      }
      const calls = 1 + Math.floor(rand() * 3);
      for (let call = 0; call < calls; call += 1) {
        const route = pickRoute();
        const dayStart = todayStart - (DAYS - 1 - dayIndex) * DAY_MS;
        const ts = dayStart + Math.floor(rand() * 12 * 3_600_000) + 3_600_000;
        if (ts > now) {
          continue;
        }
        events.push({
          id: nextId(ts),
          ts,
          type: "settled",
          role: "seller",
          agentId: agent.address,
          url: `http://localhost:4021${route.path}`,
          host: "localhost:4021",
          method: "GET",
          route: route.route,
          network: "stellar:testnet",
          asset: USDC_TESTNET_SAC,
          amountAtomic: usdToAtomic(route.price),
          amountUsd: route.price,
          payTo: "GSIMULATEDSELLERADDRESSNOTAREALACCOUNT0000000000000000",
          payer: agent.address,
          source: "simulated",
        });

        // Mirror a share of payments on the buyer side for governance.
        if (rand() < 0.3) {
          events.push({
            id: nextId(ts),
            ts: ts - 1000,
            type: "allowed",
            role: "buyer",
            agentId: agent.name,
            url: `http://localhost:4021${route.path}`,
            host: "localhost:4021",
            method: "GET",
            network: "stellar:testnet",
            asset: USDC_TESTNET_SAC,
            amountAtomic: usdToAtomic(route.price),
            amountUsd: route.price,
            payTo: "GSIMULATEDSELLERADDRESSNOTAREALACCOUNT0000000000000000",
            source: "simulated",
          });
        }
      }
    }
  }

  // Buyer-side denials across every deny code.
  for (let i = 0; i < 52; i += 1) {
    const code = DENY_CODES[i % DENY_CODES.length];
    const agent = agents[Math.floor(rand() * agents.length)];
    const route = pickRoute();
    const dayStart =
      todayStart - Math.floor(rand() * DAYS) * DAY_MS;
    const ts = dayStart + Math.floor(rand() * 12 * 3_600_000) + 3_600_000;
    if (ts > now) {
      continue;
    }
    const amountUsd = code === "PER_PAYMENT_MAX" ? 0.75 : route.price;
    events.push({
      id: nextId(ts),
      ts,
      type: "denied",
      role: "buyer",
      agentId: agent.name,
      url: `http://localhost:4021${route.path}`,
      host: "localhost:4021",
      method: "GET",
      network: "stellar:testnet",
      asset: USDC_TESTNET_SAC,
      amountAtomic: usdToAtomic(amountUsd),
      amountUsd,
      payTo: "GSIMULATEDSELLERADDRESSNOTAREALACCOUNT0000000000000000",
      denyCode: code,
      message: `Simulated denial (${code})`,
      source: "simulated",
    });
  }

  events.sort((a, b) => a.ts - b.ts);
  await mkdir(dirname(OUTPUT), { recursive: true });
  await writeFile(
    OUTPUT,
    events.map((event) => JSON.stringify(event)).join("\n") + "\n",
    "utf8",
  );

  console.log("WARNING: this data is SIMULATED demo history, not real payments.");
  console.log("It must be labelled as simulated in any submission or screenshot.");
  console.log(`Wrote ${events.length} simulated events to ${OUTPUT}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
