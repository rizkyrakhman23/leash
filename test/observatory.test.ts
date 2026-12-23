import { describe, expect, it } from "vitest";

import { parseOperation, type HorizonOperation } from "../src/observatory/chain.js";
import { assessPayers } from "../src/observatory/integrity.js";
import { buildReport } from "../src/observatory/report.js";
import type { ChainPayment } from "../src/observatory/chain.js";

const SELLER = "GSELLER" + "A".repeat(49);
const DAY = 86_400_000;
const T0 = Date.parse("2026-12-10T10:00:00Z");

function op(over: Partial<HorizonOperation> = {}, to = SELLER, from = "GPAYER1" + "B".repeat(49)): HorizonOperation {
  return {
    type: "invoke_host_function",
    transaction_hash: "h" + Math.random().toString(16).slice(2),
    created_at: new Date(T0).toISOString(),
    transaction_successful: true,
    asset_balance_changes: [
      { type: "transfer", from, to, amount: "0.0010000", asset_code: "USDC", asset_issuer: "GISSUER" },
    ],
    transaction: { fee_account: "GFACILITATOR", operation_count: 1, successful: true },
    ...over,
  };
}

function pay(payer: string, dayOffset: number, usd = 0.001, minute = 0): ChainPayment {
  return {
    txHash: `t-${payer}-${dayOffset}-${minute}-${Math.random()}`,
    ts: T0 + dayOffset * DAY + minute * 60_000,
    payer,
    payTo: SELLER,
    amountAtomic: String(Math.round(usd * 1e7)),
    amountUsd: usd,
    x402Like: true,
  };
}

describe("parseOperation", () => {
  it("recognises a sponsored single USDC transfer as x402-like", () => {
    const p = parseOperation(op(), SELLER);
    expect(p?.x402Like).toBe(true);
    expect(p?.amountAtomic).toBe("10000");
    expect(p?.amountUsd).toBeCloseTo(0.001, 9);
  });

  it("a payer who pays their own fees is not x402-like", () => {
    const payer = "GPAYER1" + "B".repeat(49);
    const p = parseOperation(op({ transaction: { fee_account: payer, operation_count: 1 } }, SELLER, payer), SELLER);
    expect(p?.x402Like).toBe(false);
  });

  it("a seller that pays the fee of a transfer to itself is not x402-like", () => {
    const p = parseOperation(op({ transaction: { fee_account: SELLER, operation_count: 1 } }), SELLER);
    expect(p?.x402Like).toBe(false);
  });

  it("ignores failed transactions, other recipients and other assets", () => {
    expect(parseOperation(op({ transaction_successful: false }), SELLER)).toBeNull();
    expect(parseOperation(op({}, "GOTHER" + "C".repeat(50)), SELLER)).toBeNull();
    const eurc = op();
    eurc.asset_balance_changes![0].asset_code = "EURC";
    expect(parseOperation(eurc, SELLER)).toBeNull();
  });

  it("parses classic USDC payments but never calls them x402", () => {
    const p = parseOperation(
      { type: "payment", to: SELLER, from: "GFROM" + "D".repeat(51), amount: "1.5000000", asset_code: "USDC", transaction_hash: "x", created_at: new Date(T0).toISOString() },
      SELLER,
    );
    expect(p?.x402Like).toBe(false);
    expect(p?.amountAtomic).toBe("15000000");
  });
});

describe("assessPayers", () => {
  it("flags a payer funded by the seller and a payer that is the seller", () => {
    const a = assessPayers([pay("P1", 0), pay("P1", 1), pay(SELLER, 0)], new Map([["P1", SELLER]]), SELLER);
    const p1 = a.payers.find((p) => p.payer === "P1")!;
    expect(p1.flags.map((f) => f.code)).toContain("FUNDED_BY_SELLER");
    expect(p1.organic).toBe(false);
    expect(a.payers.find((p) => p.payer === SELLER)!.flags.map((f) => f.code)).toContain("SELF_PAYMENT");
  });

  it("merges payers that share a funder, and the funder when it also pays", () => {
    const a = assessPayers(
      [pay("F", 0), pay("X", 0), pay("Y", 1)],
      new Map([["F", "FAUCET"], ["X", "F"], ["Y", "F"]]),
      SELLER,
    );
    expect(a.entities.size).toBe(1);
    expect(a.clusters[0].payers.sort()).toEqual(["F", "X", "Y"]);
  });

  it("does not flag independent payers with different funders", () => {
    const a = assessPayers(
      [pay("A", 0), pay("A", 1), pay("B", 0), pay("B", 2), pay("C", 1), pay("C", 3)],
      new Map([["A", "F1"], ["B", "F2"], ["C", "F3"]]),
      SELLER,
    );
    expect(a.entities.size).toBe(3);
    expect(a.payers.every((p) => p.organic)).toBe(true);
    expect(a.payers.flatMap((p) => p.flags.map((f) => f.code))).not.toContain("SAME_FUNDER_CLUSTER");
  });

  it("does not count a payer whose funding cannot be traced as verified", () => {
    const a = assessPayers([pay("A", 0), pay("B", 0)], new Map([["A", "F1"]]), SELLER);
    const traced = a.payers.find((p) => p.payer === "A")!;
    const untraced = a.payers.find((p) => p.payer === "B")!;
    expect(traced.verified).toBe(true);
    expect(untraced.organic).toBe(true);
    expect(untraced.verified).toBe(false);
    expect(untraced.flags.find((f) => f.code === "FUNDING_UNKNOWN")?.severity).toBe("low");
    expect(traced.flags.map((f) => f.code)).not.toContain("FUNDING_UNKNOWN");
  });

  it("flags a burst of payments within one hour", () => {
    const a = assessPayers([pay("A", 0, 0.001, 0), pay("A", 0, 0.001, 5), pay("A", 0, 0.001, 10)], new Map(), SELLER);
    expect(a.payers[0].flags.map((f) => f.code)).toContain("SINGLE_BURST");
  });
});

describe("buildReport", () => {
  it("raw repeat rate looks healthy but the independent view exposes one operator", async () => {
    // 4 payers all funded by F, each paying on two days.
    const payments: ChainPayment[] = [];
    const funders = new Map<string, string>();
    for (const id of ["P1", "P2", "P3", "P4"]) {
      payments.push(pay(id, 0), pay(id, 1));
      funders.set(id, "F");
    }
    const report = await buildReport(SELLER, "testnet", {
      now: () => T0 + 3 * DAY,
      fetchPayments: async () => ({ payments, operationsScanned: 8, pages: 1, truncated: false, accountExists: true }),
      fetchFunder: async (payer) => funders.get(payer),
    });
    expect(report.views.raw.entities).toBe(4);
    expect(report.views.raw.repeatRatePct).toBe(100);
    expect(report.views.independent.entities).toBe(1);
    expect(report.verdict).toContain("count as 1 independent entity");
  });

  it("keeps payers with untraced funding out of the independent view", async () => {
    const payments: ChainPayment[] = [pay("P1", 0), pay("P1", 1), pay("P2", 0), pay("P2", 2)];
    const report = await buildReport(SELLER, "testnet", {
      now: () => T0 + 3 * DAY,
      fetchPayments: async () => ({ payments, operationsScanned: 4, pages: 1, truncated: false, accountExists: true }),
      fetchFunder: async (payer) => (payer === "P1" ? "F1" : undefined),
    });
    expect(report.views.raw.entities).toBe(2);
    expect(report.views.withoutHighRisk.entities).toBe(2);
    expect(report.views.independent.entities).toBe(1);
    expect(report.unverified).toEqual({ payers: 1, payments: 2 });
    expect(report.verdict).toContain("1 paying address could not be traced to a funding source");
  });

  it("reports a missing account and an empty history without throwing", async () => {
    const missing = await buildReport(SELLER, "testnet", {
      fetchPayments: async () => ({ payments: [], operationsScanned: 0, pages: 0, truncated: false, accountExists: false }),
    });
    expect(missing.verdict).toContain("does not exist");
    const empty = await buildReport(SELLER, "testnet", {
      fetchPayments: async () => ({ payments: [], operationsScanned: 5, pages: 1, truncated: false, accountExists: true }),
    });
    expect(empty.verdict).toContain("No x402-style payments");
  });
});
