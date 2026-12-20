import { describe, expect, it } from "vitest";

import { computeMetrics } from "../src/analytics/metrics.js";
import { USDC_TESTNET_SAC } from "../src/constants.js";
import type { LedgerEvent } from "../src/types.js";

const DAY = 86_400_000;
// 2026-12-01T12:00:00Z, a fixed anchor. Day 1 = 2026-12-01.
const DAY1 = Date.UTC(2026, 11, 1, 12, 0, 0);
const NOW = DAY1 + 10 * DAY; // 2026-12-11

let seq = 0;
function sellerEvent(
  agentId: string,
  dayOffset: number,
  overrides: Partial<LedgerEvent> = {},
): LedgerEvent {
  seq += 1;
  return {
    id: `s-${seq}`,
    ts: DAY1 + dayOffset * DAY,
    type: "settled",
    role: "seller",
    agentId,
    url: "http://localhost:4021/api/quote",
    host: "localhost:4021",
    method: "GET",
    route: "GET /api/quote",
    network: "stellar:testnet",
    asset: USDC_TESTNET_SAC,
    amountAtomic: "10000",
    amountUsd: 0.001,
    payTo: "GSELLER",
    payer: agentId,
    txHash: `tx-${seq}`,
    source: "live",
    ...overrides,
  };
}

function fixture(): LedgerEvent[] {
  return [
    sellerEvent("A", 0),
    sellerEvent("A", 1), // A repeats on day 2
    sellerEvent("B", 0),
    sellerEvent("B", 0), // B twice on day 1 only
    sellerEvent("C", 0), // C once
  ];
}

describe("computeMetrics repeat usage", () => {
  it("counts repeat agents across distinct UTC days", () => {
    const metrics = computeMetrics(fixture(), {
      nowMs: NOW,
      includeSimulated: false,
    });
    expect(metrics.totals.uniqueAgents).toBe(3);
    expect(metrics.totals.payments).toBe(5);
    expect(metrics.repeat.repeatAgents).toBe(1);
    expect(metrics.repeat.repeatRatePct).toBeCloseTo(33.3);
    expect(metrics.repeat.definition).toBe(
      "Repeat agent = an agent that paid at least 2 times on at least 2 different UTC days.",
    );
    expect(metrics.repeat.medianPaymentsPerAgent).toBe(2);
  });

  it("cohort D1 retention and future D7 as null", () => {
    const metrics = computeMetrics(fixture(), {
      nowMs: DAY1 + 2 * DAY,
      includeSimulated: false,
    });
    const cohort = metrics.cohorts.find((c) => c.cohortDay === "2026-12-01");
    expect(cohort?.size).toBe(3);
    expect(cohort?.retained.d1).toBeCloseTo(33.3);
    expect(cohort?.retained.d7).toBeNull();
  });

  it("daily series is zero-filled with exactly `days` entries", () => {
    const metrics = computeMetrics(fixture(), {
      nowMs: NOW,
      includeSimulated: false,
      days: 14,
    });
    expect(metrics.daily).toHaveLength(14);
    const totalPayments = metrics.daily.reduce((s, d) => s + d.payments, 0);
    expect(totalPayments).toBe(5);
    expect(metrics.daily[13].day).toBe("2026-12-11");
    expect(metrics.daily[13].payments).toBe(0);
  });

  it("routes and agents are aggregated and sorted", () => {
    const metrics = computeMetrics(fixture(), {
      nowMs: NOW,
      includeSimulated: false,
    });
    expect(metrics.routes).toHaveLength(1);
    expect(metrics.routes[0]).toMatchObject({
      route: "GET /api/quote",
      payments: 5,
      uniqueAgents: 3,
      repeatAgents: 1,
    });
    expect(metrics.agents).toHaveLength(3);
    expect(metrics.agents[0].spendUsd).toBeCloseTo(0.002);
  });
});

describe("computeMetrics simulated filtering", () => {
  it("includeSimulated false drops simulated from totals but not simulatedCount", () => {
    const events = [
      ...fixture(),
      sellerEvent("SIM", 0, { source: "simulated", txHash: undefined }),
      sellerEvent("SIM", 1, { source: "simulated", txHash: undefined }),
    ];
    const liveOnly = computeMetrics(events, {
      nowMs: NOW,
      includeSimulated: false,
    });
    expect(liveOnly.totals.payments).toBe(5);
    expect(liveOnly.totals.uniqueAgents).toBe(3);
    expect(liveOnly.totals.liveCount).toBe(5);
    expect(liveOnly.totals.simulatedCount).toBe(2);

    const withSimulated = computeMetrics(events, {
      nowMs: NOW,
      includeSimulated: true,
    });
    expect(withSimulated.totals.payments).toBe(7);
    expect(withSimulated.totals.uniqueAgents).toBe(4);
  });
});

describe("computeMetrics governance", () => {
  it("denied events add to blockedUsd and byDenyCode", () => {
    const denied: LedgerEvent = {
      ...sellerEvent("agent-a", 0),
      role: "buyer",
      type: "denied",
      txHash: undefined,
      denyCode: "PER_PAYMENT_MAX",
      amountUsd: 0.75,
      amountAtomic: "7500000",
    };
    const allowed: LedgerEvent = {
      ...sellerEvent("agent-a", 0),
      role: "buyer",
      type: "allowed",
      txHash: undefined,
    };
    const metrics = computeMetrics([denied, allowed], {
      nowMs: NOW,
      includeSimulated: false,
    });
    expect(metrics.governance.allowed).toBe(1);
    expect(metrics.governance.denied).toBe(1);
    expect(metrics.governance.blockedUsd).toBeCloseTo(0.75);
    expect(metrics.governance.byDenyCode).toEqual([
      { code: "PER_PAYMENT_MAX", count: 1, usd: 0.75 },
    ]);
    expect(metrics.governance.byAgent[0]).toMatchObject({
      agentId: "agent-a",
      allowed: 1,
      denied: 1,
    });
  });
});

describe("computeMetrics empty input", () => {
  it("returns zero-filled metrics with no NaN", () => {
    const metrics = computeMetrics([], { nowMs: NOW, includeSimulated: false });
    expect(metrics.totals).toEqual({
      revenueUsd: 0,
      payments: 0,
      uniqueAgents: 0,
      liveCount: 0,
      simulatedCount: 0,
    });
    expect(metrics.repeat.repeatAgents).toBe(0);
    expect(metrics.repeat.repeatRatePct).toBe(0);
    expect(metrics.repeat.returningNextDayPct).toBeNull();
    expect(metrics.repeat.medianPaymentsPerAgent).toBe(0);
    expect(metrics.daily).toHaveLength(14);
    expect(metrics.daily.every((d) => d.payments === 0 && d.revenueUsd === 0)).toBe(true);
    expect(metrics.routes).toEqual([]);
    expect(metrics.agents).toEqual([]);
    expect(metrics.cohorts).toEqual([]);
    expect(metrics.governance.blockedUsd).toBe(0);
    expect(metrics.recent).toEqual([]);
    expect(JSON.stringify(metrics)).not.toContain("NaN");
  });
});
