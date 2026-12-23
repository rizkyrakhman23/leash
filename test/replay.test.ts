import { once } from "node:events";
import type { AddressInfo } from "node:net";

import { Keypair } from "@stellar/stellar-sdk";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLeash } from "../src/buyer/leash-buyer.js";
import {
  leashPaymentIdentifier,
  type CreateX402Fetch,
  type PaymentContextLite,
  type ResendInfo,
} from "../src/buyer/x402-adapter.js";
import { USDC_TESTNET_SAC } from "../src/constants.js";
import { readPaymentHeader, withReplay, type ReplayOptions } from "../src/seller/replay.js";
import { buildSellerMiddleware } from "../src/seller/x402-adapter.js";
import { facilitatorRouter } from "../src/server/local-facilitator.js";
import { MemoryStore } from "../src/store/memory-store.js";

const ID = "leash_0123456789abcdef0123";

function paymentHeader(id: string | undefined, signed = "signed-auth-1"): string {
  const payload = {
    x402Version: 2,
    accepted: { scheme: "exact", network: "stellar:testnet" },
    payload: { transaction: signed },
    extensions: id ? { "payment-identifier": { info: { required: false, id } } } : {},
  };
  return Buffer.from(JSON.stringify(payload)).toString("base64");
}

const settleHeader = (tx: string, success = true) =>
  Buffer.from(JSON.stringify({ success, transaction: tx, network: "stellar:testnet", payer: "GPAYER" })).toString("base64");

/** Stands in for the x402 middleware: every request that reaches it settles a new payment. */
function fakeX402(calls: string[], opts: { fail?: boolean; gate?: Promise<void> } = {}): express.RequestHandler {
  return (req, res, next) => {
    calls.push(req.path);
    void (async () => {
      await opts.gate;
      if (opts.fail) {
        res.status(402).json({ error: "settlement_failed" });
        return;
      }
      res.setHeader("PAYMENT-RESPONSE", settleHeader(`tx-${calls.length}`));
      next();
    })();
  };
}

const servers: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function shop(inner: express.RequestHandler, opts?: ReplayOptions): Promise<string> {
  const app = express();
  app.use(withReplay(inner, opts));
  let n = 0;
  for (const path of ["/report", "/other"]) {
    app.get(path, (_req, res) => {
      n += 1;
      res.json({ item: path, copy: n });
    });
  }
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  servers.push({ close: () => new Promise((resolve) => server.close(() => resolve())) });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const get = (url: string, header?: string) =>
  fetch(url, header ? { headers: { "PAYMENT-SIGNATURE": header } } : undefined);

describe("readPaymentHeader", () => {
  it("reads the payment id and fingerprints the signed payment", () => {
    const a = readPaymentHeader(paymentHeader(ID, "signed-auth-1"));
    expect(a?.id).toBe(ID);
    expect(a?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(readPaymentHeader(paymentHeader(ID, "signed-auth-1"))?.fingerprint).toBe(a?.fingerprint);
    expect(readPaymentHeader(paymentHeader(ID, "signed-auth-2"))?.fingerprint).not.toBe(a?.fingerprint);
  });

  it("ignores a header without a valid id", () => {
    expect(readPaymentHeader(paymentHeader(undefined))).toBeNull();
    expect(readPaymentHeader(paymentHeader("short"))).toBeNull();
    expect(readPaymentHeader("not base64 json")).toBeNull();
  });
});

describe("withReplay (seller)", () => {
  it("answers a resent payment with the stored response, without settling again", async () => {
    const calls: string[] = [];
    const url = await shop(fakeX402(calls));
    const first = await get(`${url}/report`, paymentHeader(ID));
    const body = await first.json();
    expect(first.status).toBe(200);

    const again = await get(`${url}/report`, paymentHeader(ID));
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(body);
    expect(again.headers.get("PAYMENT-RESPONSE")).toBe(first.headers.get("PAYMENT-RESPONSE"));
    expect(again.headers.get("leash-replayed")).toBe(ID);
    expect(calls).toEqual(["/report"]);
  });

  it("refuses an id that comes back with a different signed payment", async () => {
    const calls: string[] = [];
    const url = await shop(fakeX402(calls));
    await (await get(`${url}/report`, paymentHeader(ID, "signed-auth-1"))).text();
    const other = await get(`${url}/report`, paymentHeader(ID, "signed-auth-2"));
    expect(other.status).toBe(409);
    expect(calls).toHaveLength(1);
  });

  it("does not replay a payment on another path", async () => {
    const calls: string[] = [];
    const url = await shop(fakeX402(calls));
    await (await get(`${url}/report`, paymentHeader(ID))).text();
    const other = await get(`${url}/other`, paymentHeader(ID));
    expect(other.headers.get("leash-replayed")).toBeNull();
    expect(calls).toEqual(["/report", "/other"]);
  });

  it("stores nothing when the settlement failed", async () => {
    const calls: string[] = [];
    const url = await shop(fakeX402(calls, { fail: true }));
    expect((await get(`${url}/report`, paymentHeader(ID))).status).toBe(402);
    expect((await get(`${url}/report`, paymentHeader(ID))).status).toBe(402);
    expect(calls).toHaveLength(2);
  });

  it("forgets a response after its time to live", async () => {
    let now = 1_000_000;
    const calls: string[] = [];
    const url = await shop(fakeX402(calls), { ttlMs: 60_000, now: () => now });
    await (await get(`${url}/report`, paymentHeader(ID))).text();
    now += 60_001;
    const later = await get(`${url}/report`, paymentHeader(ID));
    expect(later.headers.get("leash-replayed")).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it("lets requests without a payment id through untouched", async () => {
    const calls: string[] = [];
    const url = await shop(fakeX402(calls));
    await (await get(`${url}/report`, paymentHeader(undefined))).text();
    await (await get(`${url}/report`, paymentHeader(undefined))).text();
    expect(calls).toHaveLength(2);
  });

  it("makes a resend that arrives during settlement wait for it, then replays", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const calls: string[] = [];
    const url = await shop(fakeX402(calls, { gate }));
    const first = get(`${url}/report`, paymentHeader(ID));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const second = get(`${url}/report`, paymentHeader(ID));
    await new Promise((resolve) => setTimeout(resolve, 50));
    open();
    const [a, b] = await Promise.all([first, second]);
    expect(await b.json()).toEqual(await a.json());
    expect(b.headers.get("leash-replayed")).toBe(ID);
    expect(calls).toHaveLength(1);
  });
});

describe("leashPaymentIdentifier (buyer extension)", () => {
  const base = { x402Version: 2, payload: {}, accepted: {}, resource: { url: "https://x" } } as never;

  it("adds a fresh id when the seller declares the extension", async () => {
    const required = {
      x402Version: 2,
      accepts: [],
      resource: { url: "https://x" },
      extensions: { "payment-identifier": { info: { required: false }, schema: { type: "object" } } },
    } as never;
    const out = (await leashPaymentIdentifier.enrichPaymentPayload(base, required)) as unknown as {
      extensions: Record<string, { info: { id: string; required: boolean } }>;
    };
    expect(out.extensions["payment-identifier"].info.id).toMatch(/^leash_[0-9a-f]{32}$/);
    expect(out.extensions["payment-identifier"].info.required).toBe(false);
  });

  it("changes nothing when the seller does not declare it", async () => {
    const required = { x402Version: 2, accepts: [], resource: { url: "https://x" } } as never;
    expect(await leashPaymentIdentifier.enrichPaymentPayload(base, required)).toBe(base);
  });
});

const RESEND: ResendInfo = { paymentId: ID, headers: { "PAYMENT-SIGNATURE": "signed-payment" } };

/** A seller that takes the signed payment, then loses the answer: a dropped connection or a 5xx. */
/** `resend: null` stands for a seller that declared no payment id. */
function lostAnswer(first: "throw" | number, resend: ResendInfo | null = RESEND): CreateX402Fetch {
  return ({ hooks }) => ({
    fetch: (async (input: string | URL | Request) => {
      const ctx: PaymentContextLite = {
        url: typeof input === "string" ? input : input.toString(),
        method: "GET",
        network: "stellar:testnet",
        asset: USDC_TESTNET_SAC,
        amountAtomic: "100000",
        payTo: "GSELLER",
      };
      const decision = await hooks.before(ctx);
      if (decision?.abort) {
        throw new Error(`Payment creation aborted: ${decision.reason}`);
      }
      await hooks.created?.(ctx, {}, resend ?? undefined);
      if (first === "throw") {
        throw new TypeError("fetch failed");
      }
      return new Response("bad gateway", { status: first });
    }) as typeof fetch,
  });
}

function leashWith(create: CreateX402Fetch, raw: typeof fetch) {
  const store = new MemoryStore();
  const leash = createLeash(
    { agentId: "agent-a", secretKey: "SFAKE", policy: { version: 1, perPaymentMaxUsd: 1 }, store, chainCheck: false },
    { createX402Fetch: create, fetch: raw },
  );
  return { leash, store };
}

const paidAnswer = (replayed: boolean) =>
  new Response(JSON.stringify({ item: "/report" }), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "PAYMENT-RESPONSE": settleHeader("T1"),
      ...(replayed ? { "leash-replayed": ID } : {}),
    },
  });

describe("createLeash when the paid answer is lost", () => {
  it("resends the same signed payment once and gets the paid response back", async () => {
    const raw = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(new Request(input, init).headers.get("PAYMENT-SIGNATURE")).toBe("signed-payment");
      return paidAnswer(true);
    });
    const { leash, store } = leashWith(lostAnswer("throw"), raw as typeof fetch);
    const res = await leash.fetch("https://seller.example/report");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ item: "/report" });
    expect(raw).toHaveBeenCalledTimes(1);

    const events = await store.list();
    expect(events.map((e) => e.type)).toEqual(["allowed", "settled"]);
    expect(events[1]).toMatchObject({ refId: events[0].id, txHash: "T1" });
    expect(events[1].message).toContain("replayed");
  });

  it("resends after a 5xx from the seller", async () => {
    const raw = vi.fn(async () => paidAnswer(false));
    const { leash, store } = leashWith(lostAnswer(502), raw as typeof fetch);
    const res = await leash.fetch("https://seller.example/report");
    expect(res.status).toBe(200);
    const events = await store.list();
    expect(events.map((e) => e.type)).toEqual(["allowed", "settled"]);
    expect(events[1].message).toContain("settled on the resend");
  });

  it("keeps the old outcome when the resend does not help", async () => {
    const raw = vi.fn(async () => new Response("payment required", { status: 402 }));
    const { leash, store } = leashWith(lostAnswer("throw"), raw as typeof fetch);
    await expect(leash.fetch("https://seller.example/report")).rejects.toThrow("fetch failed");
    expect(raw).toHaveBeenCalledTimes(1);
    expect((await store.list()).map((e) => e.type)).toEqual(["allowed", "failed"]);
  });

  it("does not resend when the seller declared no payment id", async () => {
    const raw = vi.fn(async () => paidAnswer(true));
    const { leash } = leashWith(lostAnswer("throw", null), raw as typeof fetch);
    await expect(leash.fetch("https://seller.example/report")).rejects.toThrow("fetch failed");
    expect(raw).not.toHaveBeenCalled();
  });

  it("does not resend a request whose body cannot be sent twice", async () => {
    const raw = vi.fn(async () => paidAnswer(true));
    const { leash } = leashWith(lostAnswer("throw"), raw as typeof fetch);
    const body = new ReadableStream({ start: (c) => c.close() });
    await expect(
      leash.fetch("https://seller.example/report", { method: "POST", body, duplex: "half" } as RequestInit),
    ).rejects.toThrow("fetch failed");
    expect(raw).not.toHaveBeenCalled();
  });

  it("does not resend after a 4xx other than 402", async () => {
    const raw = vi.fn(async () => paidAnswer(true));
    const { leash } = leashWith(lostAnswer(404), raw as typeof fetch);
    expect((await leash.fetch("https://seller.example/report")).status).toBe(404);
    expect(raw).not.toHaveBeenCalled();
  });
});

describe("a Leash seller with the official x402 middleware", () => {
  it("declares payment ids and settles a resent payment only once", async () => {
    const settles: string[] = [];
    const facilitator = express();
    facilitator.use(
      facilitatorRouter({
        getSupported: () => ({ kinds: [{ x402Version: 2, scheme: "exact", network: "stellar:testnet" }] }),
        verify: async () => ({ isValid: true, payer: "GPAYER" }),
        settle: async () => {
          settles.push("settle");
          return { success: true, transaction: `TX-${settles.length}`, network: "stellar:testnet", payer: "GPAYER" };
        },
      }),
    );
    const fs = facilitator.listen(0, "127.0.0.1");
    await once(fs, "listening");
    servers.push({ close: () => new Promise((resolve) => fs.close(() => resolve())) });

    const app = express();
    app.use(
      buildSellerMiddleware({
        network: "stellar:testnet",
        payTo: Keypair.random().publicKey(),
        facilitatorUrl: `http://127.0.0.1:${(fs.address() as AddressInfo).port}`,
        routes: { "GET /report": { price: "$0.05", description: "A market report" } },
        onSettled: async () => undefined,
      }),
    );
    let copies = 0;
    app.get("/report", (_req, res) => {
      copies += 1;
      res.json({ report: "paid content", copy: copies });
    });
    const ss = app.listen(0, "127.0.0.1");
    await once(ss, "listening");
    servers.push({ close: () => new Promise((resolve) => ss.close(() => resolve())) });
    const url = `http://127.0.0.1:${(ss.address() as AddressInfo).port}/report`;

    const unpaid = await fetch(url);
    expect(unpaid.status).toBe(402);
    const required = JSON.parse(Buffer.from(unpaid.headers.get("PAYMENT-REQUIRED") ?? "", "base64").toString("utf8"));
    expect(required.extensions["payment-identifier"].info).toEqual({ required: false });

    const declared = required.extensions["payment-identifier"];
    const header = Buffer.from(
      JSON.stringify({
        x402Version: 2,
        resource: required.resource,
        accepted: required.accepts[0],
        payload: { transaction: "signed-auth" },
        extensions: { ...required.extensions, "payment-identifier": { ...declared, info: { ...declared.info, id: ID } } },
      }),
    ).toString("base64");

    const first = await get(url, header);
    expect(first.status).toBe(200);
    const body = await first.json();
    const again = await get(url, header);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(body);
    expect(again.headers.get("leash-replayed")).toBe(ID);
    expect(again.headers.get("PAYMENT-RESPONSE")).toBe(first.headers.get("PAYMENT-RESPONSE"));
    expect(settles).toEqual(["settle"]);
    expect(copies).toBe(1);
  });
});
