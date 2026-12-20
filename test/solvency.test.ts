import { describe, expect, it } from "vitest";

import { STELLAR_TESTNET, USDC_TESTNET_SAC } from "../src/constants.js";
import { evaluatePolicy, solvencyCapUsd, solvencyHeadroomUsd } from "../src/core/policy.js";
import type { LedgerEvent, LeashPolicy, PaymentIntent } from "../src/types.js";

const NOW = 1_800_000_000_000;
const PAY_TO = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

function intent(amountUsd: number): PaymentIntent {
  return {
    agentId: "analyst",
    url: "https://up.example.com/data",
    host: "up.example.com",
    method: "GET",
    network: STELLAR_TESTNET,
    asset: USDC_TESTNET_SAC,
    amountAtomic: String(Math.round(amountUsd * 1e7)),
    amountUsd,
    payTo: PAY_TO,
    nowMs: NOW,
  };
}

let seq = 0;
function spent(amountUsd: number, type: LedgerEvent["type"] = "allowed", refId?: string): LedgerEvent {
  seq += 1;
  return {
    id: `s-${seq}`,
    refId,
    ts: NOW - 1000,
    type,
    role: "buyer",
    agentId: "analyst",
    url: "https://up.example.com/data",
    host: "up.example.com",
    method: "GET",
    network: STELLAR_TESTNET,
    asset: USDC_TESTNET_SAC,
    amountAtomic: String(Math.round(amountUsd * 1e7)),
    amountUsd,
    payTo: PAY_TO,
    source: "live",
  };
}

const policy: LeashPolicy = { version: 1, solvency: { seedFloatUsd: 0.05, maxSpendRatio: 0.5 } };

describe("solvency rule", () => {
  it("allows spending inside the starting float with no revenue", () => {
    expect(evaluatePolicy(policy, intent(0.04), [], { revenueUsd: 0 }).allow).toBe(true);
  });

  it("denies spending beyond the float when nothing has been earned", () => {
    const d = evaluatePolicy(policy, intent(0.02), [spent(0.04)], { revenueUsd: 0 });
    expect(d.allow).toBe(false);
    if (!d.allow) {
      expect(d.code).toBe("INSOLVENT");
    }
  });

  it("revenue raises the cap by the configured ratio", () => {
    const history = [spent(0.05)];
    expect(evaluatePolicy(policy, intent(0.01), history, { revenueUsd: 0 }).allow).toBe(false);
    // revenue 0.10 -> cap 0.05 + 0.05 = 0.10, spent 0.05 + 0.01 fits
    expect(evaluatePolicy(policy, intent(0.01), history, { revenueUsd: 0.1 }).allow).toBe(true);
  });

  it("a refunded failure frees solvency headroom", () => {
    const paid = spent(0.05);
    const refund = spent(0.05, "failed", paid.id);
    expect(evaluatePolicy(policy, intent(0.04), [paid, refund], { revenueUsd: 0 }).allow).toBe(true);
  });

  it("missing revenue context is treated as zero revenue (fail closed)", () => {
    const d = evaluatePolicy(policy, intent(0.06), [], undefined);
    expect(d.allow).toBe(false);
  });

  it("policies without a solvency rule are unaffected", () => {
    expect(evaluatePolicy({ version: 1 }, intent(5), [spent(100)]).allow).toBe(true);
    expect(solvencyCapUsd({ version: 1 }, 0)).toBe(Number.POSITIVE_INFINITY);
  });

  it("headroom is cap minus net spend", () => {
    expect(solvencyHeadroomUsd(policy, [spent(0.03)], 0.2)).toBeCloseTo(0.05 + 0.1 - 0.03, 9);
  });
});
