import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

import { Keypair } from "@stellar/stellar-sdk";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";

import {
  createLocalFacilitator,
  facilitatorRouter,
  LOCAL_FACILITATOR_MAX_FEE_STROOPS,
  type FacilitatorLike,
} from "../src/server/local-facilitator.js";

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

async function serve(f: FacilitatorLike): Promise<string> {
  const app = express();
  app.use(facilitatorRouter(f));
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const PAYLOAD = { x402Version: 2, accepted: { network: "stellar:testnet" }, payload: { transaction: "AAAA" } };
const REQS = { scheme: "exact", network: "stellar:testnet", amount: "10000" };

describe("local facilitator routes", () => {
  it("serves /supported, /verify and /settle from the facilitator", async () => {
    const calls: string[] = [];
    const url = await serve({
      getSupported: () => ({ kinds: [{ x402Version: 2, scheme: "exact", network: "stellar:testnet" }] }),
      verify: async (p, r) => {
        calls.push(`verify ${JSON.stringify(p.payload)} ${r.amount}`);
        return { isValid: true, payer: "GPAYER" };
      },
      settle: async () => {
        calls.push("settle");
        return { success: true, transaction: "abc", network: "stellar:testnet" };
      },
    });

    expect(await (await fetch(`${url}/supported`)).json()).toEqual({
      kinds: [{ x402Version: 2, scheme: "exact", network: "stellar:testnet" }],
    });
    const v = await post(`${url}/verify`, { x402Version: 2, paymentPayload: PAYLOAD, paymentRequirements: REQS });
    expect(v.status).toBe(200);
    expect(await v.json()).toEqual({ isValid: true, payer: "GPAYER" });
    const s = await post(`${url}/settle`, { x402Version: 2, paymentPayload: PAYLOAD, paymentRequirements: REQS });
    expect(await s.json()).toMatchObject({ success: true, transaction: "abc" });
    expect(calls).toEqual([`verify {"transaction":"AAAA"} 10000`, "settle"]);
  });

  it("answers 400 without a payload and 500 when the facilitator throws", async () => {
    const url = await serve({
      getSupported: () => ({ kinds: [] }),
      verify: async () => {
        throw new Error("rpc down");
      },
      settle: async () => ({ success: false }),
    });
    expect((await post(`${url}/verify`, { x402Version: 2 })).status).toBe(400);
    const r = await post(`${url}/verify`, { x402Version: 2, paymentPayload: PAYLOAD, paymentRequirements: REQS });
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual({ error: "rpc down" });
  });

  it("settles one payment at a time, also after one fails", async () => {
    const order: string[] = [];
    let n = 0;
    const url = await serve({
      getSupported: () => ({ kinds: [] }),
      verify: async () => ({ isValid: true }),
      settle: async () => {
        const id = ++n;
        order.push(`start ${id}`);
        await new Promise((r) => setTimeout(r, 30));
        order.push(`end ${id}`);
        if (id === 1) throw new Error("tx_bad_seq");
        return { success: true, transaction: String(id) };
      },
    });
    const body = { x402Version: 2, paymentPayload: PAYLOAD, paymentRequirements: REQS };
    const [a, b, c] = await Promise.all([post(`${url}/settle`, body), post(`${url}/settle`, body), post(`${url}/settle`, body)]);
    // The three requests may reach the server in any order; whichever settles first fails.
    expect([a.status, b.status, c.status].sort((x, y) => x - y)).toEqual([200, 200, 500]);
    expect(order).toEqual(["start 1", "end 1", "start 2", "end 2", "start 3", "end 3"]);
  });
});

describe("createLocalFacilitator", () => {
  it("uses the official Stellar scheme with a configurable fee ceiling", () => {
    const kp = Keypair.random();
    const local = createLocalFacilitator({ secretKey: kp.secret() });
    expect(local.address).toBe(kp.publicKey());
    expect(local.maxTransactionFeeStroops).toBe(LOCAL_FACILITATOR_MAX_FEE_STROOPS);
    const supported = local.facilitator.getSupported() as { kinds: { scheme: string; network: string }[] };
    expect(supported.kinds.some((k) => k.scheme === "exact" && k.network === "stellar:testnet")).toBe(true);

    expect(createLocalFacilitator({ secretKey: kp.secret(), maxTransactionFeeStroops: 200_000 }).maxTransactionFeeStroops).toBe(200_000);
  });
});
