import { describe, expect, it } from "vitest";

import { USDC_TESTNET_SAC } from "../src/constants.js";
import { recordSettlement } from "../src/seller/leash-seller.js";
import type { SettledInfo } from "../src/seller/x402-adapter.js";
import { MemoryStore } from "../src/store/memory-store.js";

const ROUTES = {
  "GET /api/quote": { price: "$0.001", description: "Quote" },
  "GET /api/report": { price: "$0.05", description: "Report" },
};

function settled(overrides: Partial<SettledInfo> = {}): SettledInfo {
  return {
    url: "http://localhost:4021/api/report",
    network: "stellar:testnet",
    asset: USDC_TESTNET_SAC,
    amountAtomic: "500000",
    payTo: "GSELLER",
    payer: "GAGENT",
    txHash: "abc123",
    success: true,
    ...overrides,
  };
}

describe("recordSettlement", () => {
  it("maps route, USD amount and payer correctly", async () => {
    const store = new MemoryStore();
    const event = await recordSettlement(store, settled(), ROUTES, "live");
    expect(event).not.toBeNull();
    expect(event?.role).toBe("seller");
    expect(event?.type).toBe("settled");
    expect(event?.route).toBe("GET /api/report");
    expect(event?.method).toBe("GET");
    expect(event?.host).toBe("localhost:4021");
    expect(event?.amountUsd).toBe(0.05);
    expect(event?.agentId).toBe("GAGENT");
    expect(event?.payer).toBe("GAGENT");
    expect(event?.txHash).toBe("abc123");
    expect(await store.list()).toHaveLength(1);
  });

  it("ignores success: false", async () => {
    const store = new MemoryStore();
    const event = await recordSettlement(
      store,
      settled({ success: false }),
      ROUTES,
      "live",
    );
    expect(event).toBeNull();
    expect(await store.list()).toHaveLength(0);
  });

  it("ignores a missing tx hash", async () => {
    const store = new MemoryStore();
    const event = await recordSettlement(
      store,
      settled({ txHash: undefined }),
      ROUTES,
      "live",
    );
    expect(event).toBeNull();
    expect(await store.list()).toHaveLength(0);
  });

  it("unknown payer becomes agentId unknown", async () => {
    const store = new MemoryStore();
    const event = await recordSettlement(
      store,
      settled({ payer: undefined }),
      ROUTES,
      "simulated",
    );
    expect(event?.agentId).toBe("unknown");
    expect(event?.source).toBe("simulated");
  });
});
