import { describe, expect, it } from "vitest";

import { computePnl } from "../src/orbit/pnl.js";
import type { LedgerEvent } from "../src/types.js";

const ANALYST = "GANALYST" + "A".repeat(48);
const UP = "GUPSTREAM" + "B".repeat(47);
const NOW = Date.parse("2026-12-20T12:00:00Z");
let n = 0;

function ev(o: Partial<LedgerEvent>): LedgerEvent {
  n += 1;
  return {
    id: `e${n}`, ts: NOW - 1000, type: "settled", role: "seller", agentId: "x", url: "http://h/r", host: "h",
    method: "GET", network: "stellar:testnet", asset: "USDC", amountAtomic: "0", amountUsd: 0, payTo: ANALYST,
    source: "live", ...o,
  };
}
const sale = (payer: string, ts = NOW - 1000, usd = 0.05) =>
  ev({ role: "seller", type: "settled", agentId: payer, payer, amountUsd: usd, ts, txHash: `s${++n}` });
const allowed = (usd: number) => ev({ role: "buyer", type: "allowed", agentId: "analyst", amountUsd: usd, payTo: UP });
const bought = (usd: number, ref: string) => ev({ role: "buyer", type: "settled", refId: ref, agentId: "analyst", amountUsd: usd, payTo: UP, txHash: `b${++n}` });

describe("computePnl", () => {
  it("computes revenue, cost, profit and margin", () => {
    const a1 = allowed(0.013);
    const sellers = [sale("C1"), sale("C2")];
    const buyers = [a1, bought(0.013, a1.id)];
    const p = computePnl(ANALYST, sellers, buyers, NOW);
    expect(p.revenueUsd).toBeCloseTo(0.1, 9);
    expect(p.costUsd).toBeCloseTo(0.013, 9);
    expect(p.profitUsd).toBeCloseTo(0.087, 9);
    expect(p.marginPct).toBeCloseTo(87, 0);
    expect(p.reportsSold).toBe(2);
  });

  it("a refunded upstream payment is not counted as cost", () => {
    const a1 = allowed(0.01);
    const failed = ev({ role: "buyer", type: "failed", refId: a1.id, agentId: "analyst", amountUsd: 0.01 });
    const p = computePnl(ANALYST, [sale("C1")], [a1, failed], NOW);
    expect(p.costUsd).toBe(0);
  });

  it("builds edges from customers to the analyst and from the analyst upstream", () => {
    const a1 = allowed(0.01);
    const p = computePnl(ANALYST, [sale("C1"), sale("C1")], [a1, bought(0.01, a1.id)], NOW);
    const inEdge = p.edges.find((e) => e.from === "C1" && e.to === ANALYST)!;
    expect(inEdge.count).toBe(2);
    expect(p.edges.find((e) => e.from === ANALYST && e.to === UP)!.count).toBe(1);
    expect(p.recent.every((r) => r.txHash)).toBe(true);
  });

  it("counts repeat customers across days and ignores simulated rows by default", () => {
    const d = 86_400_000;
    const sellers = [sale("C1", NOW - d), sale("C1", NOW), sale("C2", NOW), ev({ role: "seller", type: "settled", source: "simulated", payer: "S", agentId: "S", amountUsd: 9 })];
    const p = computePnl(ANALYST, sellers, [], NOW);
    expect(p.customers).toBe(2);
    expect(p.repeatCustomers).toBe(1);
    expect(p.revenueUsd).toBeCloseTo(0.15, 9);
  });

  it("counts denials by code and handles an empty ledger", () => {
    const denied = ev({ role: "buyer", type: "denied", denyCode: "INSOLVENT", agentId: "analyst" });
    const p = computePnl(ANALYST, [], [denied], NOW);
    expect(p.denied.byCode.INSOLVENT).toBe(1);
    expect(p.marginPct).toBeNull();
    expect(p.avgPriceUsd).toBeNull();
  });
});
