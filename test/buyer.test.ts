import { describe, expect, it } from "vitest";

import { USDC_TESTNET_SAC } from "../src/constants.js";
import {
  createLeash,
  LeashDeniedError,
  vaultRefusalReason,
  vaultShortfall,
  type LeashOptions,
} from "../src/buyer/leash-buyer.js";
import type {
  BuyerHooks,
  CreateX402Fetch,
  PaymentContextLite,
} from "../src/buyer/x402-adapter.js";
import { MemoryStore } from "../src/store/memory-store.js";
import type { LedgerEvent, LedgerStore, LeashPolicy } from "../src/types.js";

const PAY_TO = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const URL_OK = "http://localhost:4021/api/quote";

function settleHeader(txHash: string): string {
  return Buffer.from(
    JSON.stringify({
      success: true,
      transaction: txHash,
      payer: "GBUYER",
      network: "stellar:testnet",
    }),
  ).toString("base64");
}

interface FakeBehavior {
  amountAtomic?: string;
  asset?: string;
  network?: string;
  status?: number;
  txHash?: string;
  delayMs?: number;
}

/**
 * Fake x402 fetch: calls hooks.before like the real adapter, throws a
 * generic SDK-style error when aborted, otherwise returns a Response with a
 * PAYMENT-RESPONSE header.
 */
function fakeCreateX402Fetch(behavior: FakeBehavior = {}): CreateX402Fetch {
  return ({ hooks }: { hooks: BuyerHooks }) => ({
    fetch: (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      const ctx: PaymentContextLite = {
        url,
        method: "GET",
        network: behavior.network ?? "stellar:testnet",
        asset: behavior.asset ?? USDC_TESTNET_SAC,
        amountAtomic: behavior.amountAtomic ?? "10000",
        payTo: PAY_TO,
      };
      if (behavior.delayMs) {
        await new Promise((r) => setTimeout(r, behavior.delayMs));
      }
      const decision = await hooks.before(ctx);
      if (decision?.abort) {
        throw new Error(`Payment creation aborted: ${decision.reason}`);
      }
      const status = behavior.status ?? 200;
      return new Response(JSON.stringify({ ok: status === 200 }), {
        status,
        headers:
          status === 200
            ? { "PAYMENT-RESPONSE": settleHeader(behavior.txHash ?? "txhash123") }
            : {},
      });
    }) as typeof fetch,
  });
}

function makeLeash(
  policy: LeashPolicy,
  behavior: FakeBehavior = {},
  extra: Partial<LeashOptions> = {},
) {
  const store = extra.store ?? new MemoryStore();
  const leash = createLeash(
    {
      agentId: "agent-a",
      secretKey: "SFAKE",
      policy,
      ...extra,
      store,
    },
    { createX402Fetch: fakeCreateX402Fetch(behavior) },
  );
  return { leash, store };
}

describe("createLeash buyer", () => {
  it("allowed payment appends allowed then settled with the tx hash", async () => {
    const { leash, store } = makeLeash({ version: 1, perPaymentMaxUsd: 1 });
    const res = await leash.fetch(URL_OK);
    expect(res.status).toBe(200);

    const events = await store.list();
    expect(events.map((e) => e.type)).toEqual(["allowed", "settled"]);
    expect(events[1].txHash).toBe("txhash123");
    expect(events[1].refId).toBe(events[0].id);
    expect(events[1].payer).toBe("GBUYER");
  });

  it("payment above perPaymentMaxUsd throws LeashDeniedError and logs denied only", async () => {
    const { leash, store } = makeLeash(
      { version: 1, perPaymentMaxUsd: 0.0005 },
      { amountAtomic: "10000" },
    );
    await expect(leash.fetch(URL_OK)).rejects.toMatchObject({
      name: "LeashDeniedError",
      code: "PER_PAYMENT_MAX",
    });

    const events = await store.list();
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("denied");
    expect(events[0].denyCode).toBe("PER_PAYMENT_MAX");
    expect(events[0].message).toContain("$0.0010");
  });

  it("two concurrent payments over a daily cap: exactly one is allowed", async () => {
    const { leash, store } = makeLeash(
      {
        version: 1,
        limits: [{ window: "day", maxUsd: 0.0015, scope: "agent" }],
      },
      { amountAtomic: "10000", delayMs: 5 },
    );
    const results = await Promise.allSettled([
      leash.fetch(URL_OK),
      leash.fetch(URL_OK),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    if (rejected[0].status === "rejected") {
      expect(rejected[0].reason).toBeInstanceOf(LeashDeniedError);
      expect((rejected[0].reason as LeashDeniedError).code).toBe("WINDOW_LIMIT");
    }

    const events = await store.list();
    expect(events.filter((e) => e.type === "allowed")).toHaveLength(1);
    expect(events.filter((e) => e.type === "denied")).toHaveLength(1);
  });

  it("server 500 after allow records failed and refunds the budget", async () => {
    const store = new MemoryStore();
    const policy: LeashPolicy = {
      version: 1,
      limits: [{ window: "day", maxUsd: 0.0015, scope: "agent" }],
    };
    const failing = makeLeash(policy, { status: 500 }, { store });
    const res = await failing.leash.fetch(URL_OK);
    expect(res.status).toBe(500);

    let events = await store.list();
    expect(events.map((e) => e.type)).toEqual(["allowed", "failed"]);

    // Same-size payment now fits again because the failure refunded it.
    const working = makeLeash(policy, {}, { store });
    const res2 = await working.leash.fetch(URL_OK);
    expect(res2.status).toBe(200);
    events = await store.list();
    expect(events.filter((e) => e.type === "settled")).toHaveLength(1);
  });

  it("kill() blocks the next payment and resume() unblocks it", async () => {
    const { leash } = makeLeash({ version: 1 });
    leash.kill();
    await expect(leash.fetch(URL_OK)).rejects.toMatchObject({
      code: "KILL_SWITCH",
    });
    leash.resume();
    const res = await leash.fetch(URL_OK);
    expect(res.status).toBe(200);
  });

  it("store that throws on append fails closed with STORE_ERROR", async () => {
    const brokenStore: LedgerStore = {
      async append() {
        throw new Error("disk full");
      },
      async list() {
        return [];
      },
    };
    const { leash } = makeLeash({ version: 1 }, {}, { store: brokenStore });
    await expect(leash.fetch(URL_OK)).rejects.toMatchObject({
      code: "STORE_ERROR",
    });
  });

  it("approve callback can override NEEDS_APPROVAL", async () => {
    const { leash, store } = makeLeash(
      { version: 1, approvalAboveUsd: 0.0005 },
      {},
      { approve: async () => true },
    );
    const res = await leash.fetch(URL_OK);
    expect(res.status).toBe(200);
    const events = await store.list();
    expect(events[0].type).toBe("allowed");
    expect(events[0].message).toBe("approved");
  });

  it("summary reports spend, payments and denials", async () => {
    const store = new MemoryStore();
    const { leash } = makeLeash(
      { version: 1, perPaymentMaxUsd: 0.001 },
      {},
      { store },
    );
    await leash.fetch(URL_OK);
    const strict = makeLeash(
      { version: 1, perPaymentMaxUsd: 0.0001 },
      {},
      { store },
    );
    await expect(strict.leash.fetch(URL_OK)).rejects.toBeInstanceOf(
      LeashDeniedError,
    );

    const summary = await leash.summary();
    expect(summary.payments).toBe(1);
    expect(summary.denied).toBe(1);
    expect(summary.spentLifetimeUsd).toBeCloseTo(0.001);
    expect(summary.spentTodayUsd).toBeCloseTo(0.001);
  });

  it("onEvent receives every appended event", async () => {
    const seen: LedgerEvent[] = [];
    const { leash } = makeLeash(
      { version: 1 },
      {},
      { onEvent: (e) => seen.push(e) },
    );
    await leash.fetch(URL_OK);
    expect(seen.map((e) => e.type)).toEqual(["allowed", "settled"]);
  });
});

describe("createLeash with an on-chain allowance vault", () => {
  function vault(behaviour: (amount: string) => Promise<{ txHash: string }>) {
    const draws: string[] = [];
    return {
      draws,
      funding: {
        asset: USDC_TESTNET_SAC,
        draw: async (amount: string) => {
          draws.push(amount);
          return behaviour(amount);
        },
      },
    };
  }

  it("draws exactly the payment amount from the vault before paying, and records the draw", async () => {
    const v = vault(async () => ({ txHash: "draw-tx-1" }));
    const { leash, store } = makeLeash({ version: 1, perPaymentMaxUsd: 1 }, { amountAtomic: "10000" }, { vault: v.funding });
    const res = await leash.fetch(URL_OK);
    expect(res.status).toBe(200);
    expect(v.draws).toEqual(["10000"]);
    const events = await store.list();
    expect(events.map((e) => e.type)).toEqual(["allowed", "settled"]);
    expect(events[0].fundingTxHash).toBe("draw-tx-1");
  });

  it("uses money already in the agent wallet first and draws only the shortfall", async () => {
    const v = vault(async () => ({ txHash: "draw-tx-2" }));
    const funding = { ...v.funding, walletBalance: async () => "4000" };
    const { leash, store } = makeLeash({ version: 1, perPaymentMaxUsd: 1 }, { amountAtomic: "10000" }, { vault: funding });
    await leash.fetch(URL_OK);
    expect(v.draws).toEqual(["6000"]);
    expect((await store.list())[0].fundingTxHash).toBe("draw-tx-2");
  });

  it("draws nothing when the wallet already covers the payment, and still pays", async () => {
    const v = vault(async () => ({ txHash: "never" }));
    const funding = { ...v.funding, walletBalance: async () => "10000" };
    const { leash, store } = makeLeash({ version: 1, perPaymentMaxUsd: 1 }, { amountAtomic: "10000" }, { vault: funding });
    const res = await leash.fetch(URL_OK);
    expect(res.status).toBe(200);
    expect(v.draws).toEqual([]);
    const events = await store.list();
    expect(events.map((e) => e.type)).toEqual(["allowed", "settled"]);
    expect(events[0].fundingTxHash).toBeUndefined();
  });

  it("draws the full amount when the wallet balance cannot be read", async () => {
    const v = vault(async () => ({ txHash: "draw-tx-3" }));
    const funding = { ...v.funding, walletBalance: async () => { throw new Error("rpc down"); } };
    const { leash } = makeLeash({ version: 1, perPaymentMaxUsd: 1 }, { amountAtomic: "10000" }, { vault: funding });
    await leash.fetch(URL_OK);
    expect(v.draws).toEqual(["10000"]);
  });

  it("vaultShortfall never asks for a negative draw", () => {
    expect(vaultShortfall("10000", "25000")).toBe("0");
    expect(vaultShortfall("10000", undefined)).toBe("10000");
    expect(vaultShortfall("10000", "1")).toBe("9999");
  });

  it("blocks the payment when the contract refuses the draw, with the contract's reason", async () => {
    const v = vault(async () => {
      throw new Error("Vault draw simulation failed: HostError: Error(Contract, #6)");
    });
    const { leash, store } = makeLeash({ version: 1, perPaymentMaxUsd: 1 }, {}, { vault: v.funding });
    const err = await leash.fetch(URL_OK).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LeashDeniedError);
    expect((err as LeashDeniedError).code).toBe("VAULT_DENIED");
    expect((err as LeashDeniedError).message).toContain("daily cap");
    const events = await store.list();
    expect(events.map((e) => e.type)).toEqual(["denied"]);
    expect(events[0].denyCode).toBe("VAULT_DENIED");
  });

  it("never touches the vault when the off-chain policy already says no", async () => {
    const v = vault(async () => ({ txHash: "should-not-happen" }));
    const { leash } = makeLeash({ version: 1, killSwitch: true }, {}, { vault: v.funding });
    await expect(leash.fetch(URL_OK)).rejects.toBeInstanceOf(LeashDeniedError);
    expect(v.draws).toEqual([]);
  });

  it("denies a payment in an asset the vault does not hold", async () => {
    const v = vault(async () => ({ txHash: "x" }));
    const { leash } = makeLeash({ version: 1, perPaymentMaxUsd: 1 }, {}, { vault: { ...v.funding, asset: "COTHERTOKEN" } });
    const err = await leash.fetch(URL_OK).catch((e: unknown) => e);
    expect((err as LeashDeniedError).code).toBe("VAULT_DENIED");
    expect(v.draws).toEqual([]);
  });
});

describe("testnetUsdAssets: a test token standing in for USDC", () => {
  const DEMO_TOKEN = "CDEMOTOKENSTANDINGINFORUSDC";

  it("prices a listed token at $1 a unit on testnet", async () => {
    const { leash, store } = makeLeash(
      { version: 1, perPaymentMaxUsd: 0.1 },
      { asset: DEMO_TOKEN, amountAtomic: "500000" },
      { testnetUsdAssets: [DEMO_TOKEN] },
    );
    expect((await leash.fetch(URL_OK)).status).toBe(200);
    const events = await store.list();
    expect(events.map((e) => e.type)).toEqual(["allowed", "settled"]);
    expect(events[0].amountUsd).toBe(0.05);
  });

  it("lets the x402 client pay in the listed token, which it refuses by default", async () => {
    let allowed: unknown;
    const create: CreateX402Fetch = (args) => {
      allowed = args.allowedAssets;
      return fakeCreateX402Fetch({ asset: DEMO_TOKEN, amountAtomic: "500000" })(args);
    };
    const leash = createLeash(
      { agentId: "agent-a", secretKey: "SFAKE", policy: { version: 1, perPaymentMaxUsd: 1 }, testnetUsdAssets: [DEMO_TOKEN] },
      { createX402Fetch: create },
    );
    await leash.fetch(URL_OK);
    expect(allowed).toEqual([{ network: "stellar:testnet", asset: DEMO_TOKEN }]);
  });

  it("still runs every policy rule on it", async () => {
    const { leash } = makeLeash(
      { version: 1, perPaymentMaxUsd: 0.01 },
      { asset: DEMO_TOKEN, amountAtomic: "500000" },
      { testnetUsdAssets: [DEMO_TOKEN] },
    );
    await expect(leash.fetch(URL_OK)).rejects.toMatchObject({ code: "PER_PAYMENT_MAX" });
  });

  it("denies a token nobody listed as unpriced", async () => {
    const { leash } = makeLeash({ version: 1, perPaymentMaxUsd: 1 }, { asset: DEMO_TOKEN });
    await expect(leash.fetch(URL_OK)).rejects.toMatchObject({ code: "ASSET_NOT_PRICED" });
  });

  it("ignores the list off testnet, so on mainnet only USDC has a price", async () => {
    const { leash } = makeLeash(
      { version: 1, perPaymentMaxUsd: 1 },
      { asset: DEMO_TOKEN, network: "stellar:pubnet" },
      { network: "stellar:pubnet", testnetUsdAssets: [DEMO_TOKEN] },
    );
    await expect(leash.fetch(URL_OK)).rejects.toMatchObject({ code: "ASSET_NOT_PRICED" });
  });
});

describe("vaultRefusalReason", () => {
  it("names each contract error and keeps unknown errors visible", () => {
    expect(vaultRefusalReason(new Error("Error(Contract, #5)"))).toContain("per-draw maximum");
    expect(vaultRefusalReason(new Error("Error(Contract, #4)"))).toContain("not active");
    expect(vaultRefusalReason(new Error("Error(Contract, #7)"))).toContain("enough funds");
    expect(vaultRefusalReason(new Error("network down"))).toContain("network down");
  });
});
