import { readFileSync } from "node:fs";

import { Networks } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";

import { createLeash } from "../src/buyer/leash-buyer.js";
import {
  horizonSettlementCheck,
  readSignedPayment,
  transactionUsesAuth,
  type ChainVerdict,
  type SettlementCheck,
} from "../src/buyer/settlement-check.js";
import type { CreateX402Fetch, PaymentContextLite } from "../src/buyer/x402-adapter.js";
import { USDC_TESTNET_SAC } from "../src/constants.js";
import { MemoryStore } from "../src/store/memory-store.js";
import type { LeashPolicy } from "../src/types.js";

/**
 * Fixture: public Stellar testnet data from 22 Dec 2026. `encore402` is the settlement Encore402
 * made for our agent before answering HTTP 409; its inner envelope carries the same operation and
 * signed authorization as the x402 payload the agent sent. `pledge` is another settlement by the
 * same agent.
 */
const fx = JSON.parse(
  readFileSync(new URL("./fixtures/settlements.json", import.meta.url), "utf8"),
) as {
  encore402: { hash: string; ledger: number; createdAt: string; envelopeXdr: string; innerEnvelopeXdr: string };
  pledge: { hash: string; ledger: number; createdAt: string; envelopeXdr: string };
  payer: string;
  payTo: string;
  nonce: string;
  expiresAtLedger: number;
};

const PASSPHRASE = Networks.TESTNET;
const HORIZON = "https://horizon.example";
const payload = { x402Version: 2, payload: { transaction: fx.encore402.innerEnvelopeXdr } };
const URL_PAID = "https://encore402.example/api/fee-stats";

describe("readSignedPayment", () => {
  it("reads the payer, nonce and expiry of the authorization the agent signed", () => {
    const signed = readSignedPayment(payload, PASSPHRASE);
    expect(signed).toMatchObject({
      payer: fx.payer,
      nonce: fx.nonce,
      expiresAtLedger: fx.expiresAtLedger,
    });
    expect(signed?.authXdr).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });

  it("returns null for anything that is not a Stellar x402 payload", () => {
    expect(readSignedPayment(undefined, PASSPHRASE)).toBeNull();
    expect(readSignedPayment({ payload: {} }, PASSPHRASE)).toBeNull();
    expect(readSignedPayment({ payload: { transaction: "not-xdr" } }, PASSPHRASE)).toBeNull();
  });
});

describe("transactionUsesAuth", () => {
  const signed = readSignedPayment(payload, PASSPHRASE)!;

  it("finds the signed authorization inside the fee-bumped settlement a facilitator submitted", () => {
    expect(transactionUsesAuth(fx.encore402.envelopeXdr, PASSPHRASE, signed.authXdr)).toBe(true);
  });

  it("does not match another settlement by the same agent", () => {
    expect(transactionUsesAuth(fx.pledge.envelopeXdr, PASSPHRASE, signed.authXdr)).toBe(false);
  });

  it("is false for an envelope it cannot read", () => {
    expect(transactionUsesAuth("AAAA", PASSPHRASE, signed.authXdr)).toBe(false);
  });
});

type Op = Record<string, unknown>;

function op(tx: { hash: string; ledger: number; envelopeXdr: string }, createdAt: string): Op {
  return {
    type: "invoke_host_function",
    transaction_hash: tx.hash,
    created_at: createdAt,
    transaction_successful: true,
    transaction: { hash: tx.hash, ledger: tx.ledger, successful: true, envelope_xdr: tx.envelopeXdr },
  };
}

const encoreOp = op(fx.encore402, fx.encore402.createdAt);
const sinceMs = Date.parse(fx.encore402.createdAt) - 10_000;

/** A Horizon that answers from scripted state, one entry per round where the state changes. */
function fakeHorizon(state: {
  latest: number[];
  ops?: Op[][];
  txs?: Record<string, unknown>;
  next?: boolean;
  fail?: boolean;
}) {
  const calls: string[] = [];
  let latestRound = 0;
  let opsRound = 0;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push(url);
    if (state.fail) {
      throw new Error("connect ECONNREFUSED");
    }
    const path = url.slice(HORIZON.length);
    if (path === "/" || path === "") {
      const i = Math.min(latestRound++, state.latest.length - 1);
      return json({ history_latest_ledger: state.latest[i] });
    }
    const tx = /^\/transactions\/([0-9a-f]{64})$/.exec(path);
    if (tx) {
      const record = state.txs?.[tx[1]];
      return record ? json(record) : json({ status: 404 }, 404);
    }
    if (path.startsWith(`/accounts/${fx.payer}/operations`)) {
      const pages = state.ops ?? [[]];
      const records = pages[Math.min(opsRound++, pages.length - 1)];
      return json({
        _embedded: { records },
        _links: { next: { href: state.next ? `${HORIZON}/accounts/${fx.payer}/operations?cursor=next` : "" } },
      });
    }
    return json({ status: 404 }, 404);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function checkWith(horizon: ReturnType<typeof fakeHorizon>, extra: { maxWaitMs?: number } = {}) {
  let clock = 0;
  const sleep = vi.fn(async (ms: number) => {
    clock += ms;
  });
  const check = horizonSettlementCheck({
    horizonUrl: HORIZON,
    networkPassphrase: PASSPHRASE,
    fetchImpl: horizon.fetchImpl,
    pollMs: 4000,
    maxWaitMs: extra.maxWaitMs ?? 600_000,
    sleep,
    now: () => clock,
  });
  return { check, sleep };
}

describe("horizonSettlementCheck", () => {
  const signed = readSignedPayment(payload, PASSPHRASE)!;

  it("checks the hash the seller reported first", async () => {
    const horizon = fakeHorizon({
      latest: [fx.encore402.ledger + 2],
      txs: {
        [fx.encore402.hash]: {
          hash: fx.encore402.hash,
          ledger: fx.encore402.ledger,
          successful: true,
          envelope_xdr: fx.encore402.envelopeXdr,
        },
      },
    });
    const { check } = checkWith(horizon);
    await expect(check(signed, { sinceMs, txHash: fx.encore402.hash })).resolves.toEqual({
      status: "paid",
      txHash: fx.encore402.hash,
      ledger: fx.encore402.ledger,
    });
    expect(horizon.calls.some((u) => u.includes("/operations"))).toBe(false);
  });

  it("does not trust a reported hash whose transaction does not carry the agent's authorization", async () => {
    const horizon = fakeHorizon({
      latest: [fx.expiresAtLedger + 1],
      txs: {
        [fx.pledge.hash]: {
          hash: fx.pledge.hash,
          ledger: fx.pledge.ledger,
          successful: true,
          envelope_xdr: fx.pledge.envelopeXdr,
        },
      },
      ops: [[op(fx.pledge, fx.pledge.createdAt)]],
    });
    const { check } = checkWith(horizon);
    const verdict = await check(signed, { sinceMs, txHash: fx.pledge.hash });
    expect(verdict.status).toBe("unpaid");
  });

  it("finds the payment among the payer's operations when the seller gave no hash", async () => {
    const newerOther = op(fx.pledge, "2026-12-22T19:25:30Z");
    const horizon = fakeHorizon({ latest: [fx.encore402.ledger + 2], ops: [[newerOther, encoreOp]] });
    const { check } = checkWith(horizon);
    await expect(check(signed, { sinceMs })).resolves.toEqual({
      status: "paid",
      txHash: fx.encore402.hash,
      ledger: fx.encore402.ledger,
    });
  });

  it("proves the money did not move once the authorization has expired unused", async () => {
    const horizon = fakeHorizon({
      latest: [fx.expiresAtLedger + 1],
      ops: [[op(fx.pledge, fx.encore402.createdAt)]],
    });
    const { check, sleep } = checkWith(horizon);
    await expect(check(signed, { sinceMs })).resolves.toEqual({
      status: "unpaid",
      latestLedger: fx.expiresAtLedger + 1,
    });
    expect(sleep).not.toHaveBeenCalled();
  });

  it("keeps watching while the authorization can still be used", async () => {
    const horizon = fakeHorizon({
      latest: [fx.expiresAtLedger - 3, fx.expiresAtLedger, fx.expiresAtLedger + 1],
      ops: [[]],
    });
    const { check, sleep } = checkWith(horizon);
    const verdict = await check(signed, { sinceMs });
    expect(verdict).toEqual({ status: "unpaid", latestLedger: fx.expiresAtLedger + 1 });
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("catches a settlement that lands while it is watching", async () => {
    const horizon = fakeHorizon({
      latest: [fx.encore402.ledger - 1, fx.encore402.ledger + 1],
      ops: [[], [encoreOp]],
    });
    const { check } = checkWith(horizon);
    await expect(check(signed, { sinceMs })).resolves.toMatchObject({
      status: "paid",
      txHash: fx.encore402.hash,
    });
  });

  it("stops paging at operations older than the payment", async () => {
    const older = op(fx.pledge, "2026-12-20T10:00:00Z");
    const horizon = fakeHorizon({ latest: [fx.expiresAtLedger + 1], ops: [[older]], next: true });
    const { check } = checkWith(horizon);
    await expect(check(signed, { sinceMs })).resolves.toMatchObject({ status: "unpaid" });
    expect(horizon.calls.filter((u) => u.includes("cursor=next"))).toHaveLength(0);
  });

  it("answers unknown, with the reason, when Horizon cannot be read in time", async () => {
    const horizon = fakeHorizon({ latest: [0], fail: true });
    const { check } = checkWith(horizon, { maxWaitMs: 10_000 });
    const verdict = await check(signed, { sinceMs });
    expect(verdict.status).toBe("unknown");
    expect(verdict.status === "unknown" && verdict.reason).toContain("ECONNREFUSED");
  });
});

/** A seller that takes the signed payment and answers with an error, like Encore402 on 22 Dec. */
function failingSeller(opts: {
  status?: number;
  header?: Record<string, unknown>;
  withPayload?: boolean;
  throwAfterPayload?: string;
}): CreateX402Fetch {
  return ({ hooks }) => ({
    fetch: (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      const ctx: PaymentContextLite = {
        url,
        method: "GET",
        network: "stellar:testnet",
        asset: USDC_TESTNET_SAC,
        amountAtomic: "100000",
        payTo: fx.payTo,
      };
      const decision = await hooks.before(ctx);
      if (decision?.abort) {
        throw new Error(`Payment creation aborted: ${decision.reason}`);
      }
      if (opts.withPayload !== false) {
        await hooks.created?.(ctx, payload);
      }
      if (opts.throwAfterPayload) {
        throw new Error(opts.throwAfterPayload);
      }
      return new Response(JSON.stringify({ error: "already_paid_use_recovery" }), {
        status: opts.status ?? 409,
        headers: opts.header
          ? { "PAYMENT-RESPONSE": Buffer.from(JSON.stringify(opts.header)).toString("base64") }
          : {},
      });
    }) as typeof fetch,
  });
}

function leashWith(
  chainCheck: SettlementCheck | false,
  seller: CreateX402Fetch,
  policy: LeashPolicy = { version: 1, perPaymentMaxUsd: 1 },
) {
  const store = new MemoryStore();
  const leash = createLeash(
    { agentId: "agent-a", secretKey: "SFAKE", policy, store, chainCheck },
    { createX402Fetch: seller },
  );
  return { leash, store };
}

const PAID: ChainVerdict = { status: "paid", txHash: fx.encore402.hash, ledger: fx.encore402.ledger };
const UNPAID: ChainVerdict = { status: "unpaid", latestLedger: fx.expiresAtLedger + 1 };

describe("createLeash when a paid call fails", () => {
  it("records a payment the seller took before answering 409 as settled, with the on-chain hash", async () => {
    const check = vi.fn<SettlementCheck>(async () => PAID);
    const { leash, store } = leashWith(check, failingSeller({ status: 409 }));
    const res = await leash.fetch(URL_PAID);
    expect(res.status).toBe(409);
    await leash.flush();

    const events = await store.list();
    expect(events.map((e) => e.type)).toEqual(["allowed", "settled"]);
    expect(events[1]).toMatchObject({ refId: events[0].id, txHash: fx.encore402.hash, payer: fx.payer });
    expect(events[1].message).toContain("HTTP 409");
    expect(events[1].message).toContain("on chain");
    expect(check).toHaveBeenCalledWith(
      expect.objectContaining({ payer: fx.payer, nonce: fx.nonce, expiresAtLedger: fx.expiresAtLedger }),
      expect.objectContaining({ sinceMs: expect.any(Number), txHash: undefined }),
    );
    expect((await leash.summary()).spentLifetimeUsd).toBeCloseTo(0.01);
  });

  it("refunds the budget only after the chain proves the money did not move", async () => {
    const { leash, store } = leashWith(async () => UNPAID, failingSeller({ status: 500 }));
    await leash.fetch(URL_PAID);
    await leash.flush();

    const events = await store.list();
    expect(events.map((e) => e.type)).toEqual(["allowed", "failed"]);
    expect(events[1].message).toContain("HTTP 500");
    expect(events[1].message).toContain(`expired at ledger ${fx.expiresAtLedger}`);
    expect((await leash.summary()).spentLifetimeUsd).toBe(0);
  });

  it("keeps the payment counted against the budget while the check is still running", async () => {
    let finish: (v: ChainVerdict) => void = () => undefined;
    const check: SettlementCheck = () => new Promise((resolve) => (finish = resolve));
    const { leash } = leashWith(check, failingSeller({ status: 409 }), {
      version: 1,
      limits: [{ window: "day", maxUsd: 0.015, scope: "agent" }],
    });

    await leash.fetch(URL_PAID);
    await expect(leash.fetch(URL_PAID)).rejects.toMatchObject({ name: "LeashDeniedError" });

    finish(UNPAID);
    await leash.flush();
    const res = await leash.fetch(URL_PAID);
    expect(res.status).toBe(409);
  });

  it("leaves the payment counted as spent when the chain cannot be read", async () => {
    const unknown = leashWith(async () => ({ status: "unknown", reason: "Horizon down" }), failingSeller({}));
    await unknown.leash.fetch(URL_PAID);
    await unknown.leash.flush();
    expect((await unknown.store.list()).map((e) => e.type)).toEqual(["allowed"]);
    expect((await unknown.leash.summary()).spentLifetimeUsd).toBeCloseTo(0.01);

    const throwing = leashWith(async () => {
      throw new Error("bug in check");
    }, failingSeller({}));
    await throwing.leash.fetch(URL_PAID);
    await throwing.leash.flush();
    expect((await throwing.store.list()).map((e) => e.type)).toEqual(["allowed"]);
  });

  it("hands the hash from a failed settle response to the check", async () => {
    const check = vi.fn<SettlementCheck>(async () => PAID);
    const { leash, store } = leashWith(
      check,
      failingSeller({
        status: 402,
        header: { success: false, transaction: fx.encore402.hash, errorReason: "settle_exact_stellar_transaction_failed" },
      }),
    );
    await leash.fetch(URL_PAID);
    await leash.flush();
    expect(check.mock.calls[0][1].txHash).toBe(fx.encore402.hash);
    expect((await store.list()).map((e) => e.type)).toEqual(["allowed", "settled"]);
  });

  it("checks the chain when the request throws after the payment was signed", async () => {
    const check = vi.fn<SettlementCheck>(async () => PAID);
    const { leash, store } = leashWith(check, failingSeller({ throwAfterPayload: "socket hang up" }));
    await expect(leash.fetch(URL_PAID)).rejects.toThrow("socket hang up");
    await leash.flush();
    const events = await store.list();
    expect(events.map((e) => e.type)).toEqual(["allowed", "settled"]);
    expect(events[1].message).toContain("socket hang up");
  });

  it("records failed at once when no payment was signed, since nothing can move", async () => {
    const check = vi.fn<SettlementCheck>(async () => PAID);
    const { leash, store } = leashWith(check, failingSeller({ withPayload: false }));
    await leash.fetch(URL_PAID);
    expect((await store.list()).map((e) => e.type)).toEqual(["allowed", "failed"]);
    expect(check).not.toHaveBeenCalled();
  });

  it("chainCheck: false keeps the immediate refund", async () => {
    const { leash, store } = leashWith(false, failingSeller({ status: 409 }));
    await leash.fetch(URL_PAID);
    expect((await store.list()).map((e) => e.type)).toEqual(["allowed", "failed"]);
  });
});
