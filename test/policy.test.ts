import { describe, expect, it } from "vitest";

import { STELLAR_TESTNET, USDC_TESTNET_SAC } from "../src/constants.js";
import { evaluatePolicy, hostMatches } from "../src/core/policy.js";
import type { LedgerEvent, LeashPolicy, PaymentIntent } from "../src/types.js";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const PAY_TO = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const OTHER_PAY_TO = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBLTM";

function intent(overrides: Partial<PaymentIntent> = {}): PaymentIntent {
  return {
    agentId: "agent-a",
    url: "https://api.example.com/report",
    host: "api.example.com",
    method: "GET",
    network: STELLAR_TESTNET,
    asset: USDC_TESTNET_SAC,
    amountAtomic: "10000",
    amountUsd: 0.001,
    payTo: PAY_TO,
    nowMs: NOW,
    ...overrides,
  };
}

function policy(overrides: Partial<LeashPolicy> = {}): LeashPolicy {
  return { version: 1, ...overrides };
}

let seq = 0;
function event(overrides: Partial<LedgerEvent> = {}): LedgerEvent {
  seq += 1;
  return {
    id: `event-${seq}`,
    ts: NOW - HOUR,
    type: "allowed",
    role: "buyer",
    agentId: "agent-a",
    url: "https://api.example.com/report",
    host: "api.example.com",
    method: "GET",
    network: STELLAR_TESTNET,
    asset: USDC_TESTNET_SAC,
    amountAtomic: "10000000",
    amountUsd: 1,
    payTo: PAY_TO,
    source: "live",
    ...overrides,
  };
}

describe("evaluatePolicy allow path", () => {
  it("allows a payment inside every limit and reports checked rules", () => {
    const decision = evaluatePolicy(
      policy({
        allowNetworks: [STELLAR_TESTNET],
        allowHosts: ["*.example.com"],
        allowPayTo: [PAY_TO],
        perPaymentMaxUsd: 1,
        maxPaymentsPerMinute: 10,
        lifetimeBudgetUsd: 100,
        limits: [{ window: "day", maxUsd: 5, scope: "agent" }],
        approvalAboveUsd: 0.5,
      }),
      intent(),
      [event()],
    );
    expect(decision.allow).toBe(true);
    if (decision.allow) {
      expect(decision.checked.length).toBeGreaterThan(0);
      expect(decision.checked).toContain("killSwitch");
      expect(decision.checked).toContain("limits:day:agent");
    }
  });
});

describe("evaluatePolicy deny codes", () => {
  it("KILL_SWITCH blocks everything first", () => {
    const decision = evaluatePolicy(policy({ killSwitch: true }), intent(), []);
    expect(decision).toMatchObject({ allow: false, code: "KILL_SWITCH", rule: "killSwitch" });
  });

  it("NETWORK_NOT_ALLOWED for a network outside the allow list", () => {
    const decision = evaluatePolicy(
      policy({ allowNetworks: ["stellar:pubnet"] }),
      intent(),
      [],
    );
    expect(decision).toMatchObject({ allow: false, code: "NETWORK_NOT_ALLOWED" });
  });

  it("ASSET_NOT_PRICED when the amount has no USD price", () => {
    const decision = evaluatePolicy(
      policy(),
      intent({ asset: "CUNKNOWN", amountUsd: Number.NaN }),
      [],
    );
    expect(decision).toMatchObject({ allow: false, code: "ASSET_NOT_PRICED" });
  });

  it("HOST_DENIED for a denied host", () => {
    const decision = evaluatePolicy(
      policy({ denyHosts: ["api.example.com"] }),
      intent(),
      [],
    );
    expect(decision).toMatchObject({ allow: false, code: "HOST_DENIED" });
  });

  it("HOST_NOT_ALLOWED for a host outside the allow list", () => {
    const decision = evaluatePolicy(
      policy({ allowHosts: ["other.example.com"] }),
      intent(),
      [],
    );
    expect(decision).toMatchObject({ allow: false, code: "HOST_NOT_ALLOWED" });
  });

  it("PAYTO_DENIED for a denied payee", () => {
    const decision = evaluatePolicy(policy({ denyPayTo: [PAY_TO] }), intent(), []);
    expect(decision).toMatchObject({ allow: false, code: "PAYTO_DENIED" });
  });

  it("PAYTO_NOT_ALLOWED for a payee outside the allow list", () => {
    const decision = evaluatePolicy(
      policy({ allowPayTo: [OTHER_PAY_TO] }),
      intent(),
      [],
    );
    expect(decision).toMatchObject({ allow: false, code: "PAYTO_NOT_ALLOWED" });
  });

  it("PER_PAYMENT_MAX when one payment is too large", () => {
    const decision = evaluatePolicy(
      policy({ perPaymentMaxUsd: 0.0005 }),
      intent(),
      [],
    );
    expect(decision).toMatchObject({ allow: false, code: "PER_PAYMENT_MAX" });
    if (!decision.allow) {
      expect(decision.message).toContain("$0.0010");
    }
  });

  it("RATE_LIMIT when too many payments in the last minute", () => {
    const history = [
      event({ ts: NOW - 10_000 }),
      event({ ts: NOW - 20_000 }),
    ];
    const decision = evaluatePolicy(
      policy({ maxPaymentsPerMinute: 2 }),
      intent(),
      history,
    );
    expect(decision).toMatchObject({ allow: false, code: "RATE_LIMIT" });
  });

  it("failed payments do not count toward the rate limit", () => {
    const allowed = event({ ts: NOW - 10_000 });
    const history = [
      allowed,
      event({ ts: NOW - 5_000, type: "failed", refId: allowed.id }),
    ];
    const decision = evaluatePolicy(
      policy({ maxPaymentsPerMinute: 1 }),
      intent(),
      history,
    );
    expect(decision.allow).toBe(true);
  });

  it("LIFETIME_BUDGET when total spend would pass the budget", () => {
    const decision = evaluatePolicy(
      policy({ lifetimeBudgetUsd: 1.0005 }),
      intent(),
      [event({ amountUsd: 1 })],
    );
    expect(decision).toMatchObject({ allow: false, code: "LIFETIME_BUDGET" });
  });

  it("WINDOW_LIMIT when a rolling window cap would be exceeded", () => {
    const decision = evaluatePolicy(
      policy({ limits: [{ window: "day", maxUsd: 1.0005, scope: "agent" }] }),
      intent(),
      [event({ ts: NOW - 23 * HOUR, amountUsd: 1 })],
    );
    expect(decision).toMatchObject({ allow: false, code: "WINDOW_LIMIT" });
    if (!decision.allow) {
      expect(decision.message).toContain("day cap $1.0005");
    }
  });

  it("NEEDS_APPROVAL above the approval threshold", () => {
    const decision = evaluatePolicy(
      policy({ approvalAboveUsd: 0.0005 }),
      intent(),
      [],
    );
    expect(decision).toMatchObject({ allow: false, code: "NEEDS_APPROVAL" });
  });
});

describe("rolling windows", () => {
  const dayLimit = policy({
    limits: [{ window: "day", maxUsd: 1.0005, scope: "agent" }],
  });

  it("an event 25 hours ago does not count for the day window", () => {
    const decision = evaluatePolicy(dayLimit, intent(), [
      event({ ts: NOW - 25 * HOUR, amountUsd: 1 }),
    ]);
    expect(decision.allow).toBe(true);
  });

  it("an event 23 hours ago counts for the day window", () => {
    const decision = evaluatePolicy(dayLimit, intent(), [
      event({ ts: NOW - 23 * HOUR, amountUsd: 1 }),
    ]);
    expect(decision.allow).toBe(false);
  });

  it("failed events refund the budget", () => {
    const allowed = event({ ts: NOW - HOUR, amountUsd: 1 });
    const decision = evaluatePolicy(dayLimit, intent(), [
      allowed,
      event({ ts: NOW - HOUR + 1000, type: "failed", refId: allowed.id, amountUsd: 1 }),
    ]);
    expect(decision.allow).toBe(true);
  });

  it("settled and denied events never count as spend", () => {
    const decision = evaluatePolicy(dayLimit, intent(), [
      event({ ts: NOW - HOUR, type: "settled", amountUsd: 1 }),
      event({ ts: NOW - HOUR, type: "denied", amountUsd: 1 }),
    ]);
    expect(decision.allow).toBe(true);
  });

  it("host scope only counts the same host", () => {
    const hostLimit = policy({
      limits: [{ window: "day", maxUsd: 1.0005, scope: "host" }],
    });
    const otherHost = evaluatePolicy(hostLimit, intent(), [
      event({ host: "other.example.com", amountUsd: 1 }),
    ]);
    expect(otherHost.allow).toBe(true);

    const sameHost = evaluatePolicy(hostLimit, intent(), [
      event({ host: "API.EXAMPLE.COM", amountUsd: 1 }),
    ]);
    expect(sameHost.allow).toBe(false);
  });

  it("payTo scope only counts the same payee", () => {
    const payToLimit = policy({
      limits: [{ window: "day", maxUsd: 1.0005, scope: "payTo" }],
    });
    const otherPayee = evaluatePolicy(payToLimit, intent(), [
      event({ payTo: OTHER_PAY_TO, amountUsd: 1 }),
    ]);
    expect(otherPayee.allow).toBe(true);

    const samePayee = evaluatePolicy(payToLimit, intent(), [
      event({ payTo: PAY_TO, amountUsd: 1 }),
    ]);
    expect(samePayee.allow).toBe(false);
  });
});

describe("hostMatches", () => {
  it("wildcard matches a subdomain", () => {
    expect(hostMatches("*.example.com", "api.example.com")).toBe(true);
    expect(hostMatches("*.example.com", "deep.api.example.com")).toBe(true);
  });

  it("wildcard does not match the bare domain", () => {
    expect(hostMatches("*.example.com", "example.com")).toBe(false);
  });

  it("wildcard does not match a lookalike domain", () => {
    expect(hostMatches("*.example.com", "evilexample.com")).toBe(false);
  });

  it("exact match is case-insensitive", () => {
    expect(hostMatches("API.Example.com", "api.example.COM")).toBe(true);
    expect(hostMatches("api.example.com", "other.example.com")).toBe(false);
  });
});
