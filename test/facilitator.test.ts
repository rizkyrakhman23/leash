import { describe, expect, it } from "vitest";

import type { HorizonOperation } from "../src/observatory/chain.js";
import {
  fetchFacilitatorTxs,
  isFacilitatorSettlementTx,
  parseSettlement,
  USDC_ISSUER_PUBNET,
} from "../src/observatory/facilitator.js";

const FEE = "GFEE" + "F".repeat(52);
const PAYER = "GPAYER" + "P".repeat(50);
const SELLER = "GSELLER" + "S".repeat(49);
const TX = { hash: "abc", ts: Date.parse("2026-12-20T10:00:00Z") };

function op(over: Partial<HorizonOperation> = {}, amount = "0.0020000", issuer = USDC_ISSUER_PUBNET): HorizonOperation {
  return {
    type: "invoke_host_function",
    transaction_successful: true,
    asset_balance_changes: [{ type: "transfer", from: PAYER, to: SELLER, amount, asset_code: "USDC", asset_issuer: issuer }],
    ...over,
  } as HorizonOperation;
}

describe("parseSettlement", () => {
  it("reads payer, seller and the exact atomic amount", () => {
    expect(parseSettlement([op()], TX, USDC_ISSUER_PUBNET)).toEqual({
      txHash: "abc",
      ts: TX.ts,
      payer: PAYER,
      payTo: SELLER,
      amountAtomic: "20000",
    });
  });

  it("ignores a token called USDC from another issuer", () => {
    expect(parseSettlement([op({}, "1.0000000", "GFAKEISSUER")], TX, USDC_ISSUER_PUBNET)).toBeNull();
  });

  it("ignores multi-operation transactions and failed calls", () => {
    expect(parseSettlement([op(), op()], TX, USDC_ISSUER_PUBNET)).toBeNull();
    expect(parseSettlement([op({ transaction_successful: false })], TX, USDC_ISSUER_PUBNET)).toBeNull();
  });

  it("keeps a seller paying itself, so the Observatory can flag it instead of hiding it", () => {
    const self = op();
    self.asset_balance_changes![0].from = SELLER;
    expect(parseSettlement([self], TX, USDC_ISSUER_PUBNET)).toMatchObject({ payer: SELLER, payTo: SELLER });
  });

  it("ignores a contract call that moves more than one amount", () => {
    const two = op();
    two.asset_balance_changes!.push({ ...two.asset_balance_changes![0], to: "GOTHER" + "O".repeat(50) });
    expect(parseSettlement([two], TX, USDC_ISSUER_PUBNET)).toBeNull();
  });
});

describe("isFacilitatorSettlementTx", () => {
  const base = { hash: "h", created_at: "2026-12-20T10:00:00Z", paging_token: "1", operation_count: 1 };
  it("needs a fee bump paid by the facilitator", () => {
    expect(isFacilitatorSettlementTx({ ...base, fee_account: FEE, fee_bump_transaction: {} }, FEE)).toBe(true);
    expect(isFacilitatorSettlementTx({ ...base, fee_account: FEE }, FEE)).toBe(false);
    expect(isFacilitatorSettlementTx({ ...base, fee_account: "GOTHER", fee_bump_transaction: {} }, FEE)).toBe(false);
    expect(isFacilitatorSettlementTx({ ...base, fee_account: FEE, fee_bump_transaction: {}, successful: false }, FEE)).toBe(false);
  });
});

describe("fetchFacilitatorTxs", () => {
  it("pages newest first and stops at the last token already seen", async () => {
    const all = Array.from({ length: 7 }, (_, i) => ({
      hash: `h${i}`,
      created_at: new Date(TX.ts - i * 60_000).toISOString(),
      paging_token: String(100 - i),
      operation_count: 1,
      fee_account: FEE,
      fee_bump_transaction: {},
    }));
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      const cursor = new URL(url).searchParams.get("cursor");
      const start = cursor ? all.findIndex((r) => r.paging_token === cursor) + 1 : 0;
      return new Response(JSON.stringify({ _embedded: { records: all.slice(start, start + 3) } }), { status: 200 });
    }) as typeof fetch;
    const txs = await fetchFacilitatorTxs(FEE, { baseUrl: "https://h", fetchImpl }, { pageSize: 3, stopAtToken: "95", sleep: async () => {} });
    expect(txs.map((t) => t.hash)).toEqual(["h0", "h1", "h2", "h3", "h4"]);
    expect(urls).toHaveLength(2);
  });

  it("retries when Horizon refuses a page", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) return new Response("", { status: 429 });
      return new Response(JSON.stringify({ _embedded: { records: [] } }), { status: 200 });
    }) as typeof fetch;
    expect(await fetchFacilitatorTxs(FEE, { baseUrl: "https://h", fetchImpl }, { sleep: async () => {} })).toEqual([]);
    expect(calls).toBe(2);
  });
});

import { badgeSvg, badgeValue } from "../src/observatory/badge.js";

describe("badge", () => {
  it("colours by what the numbers support", () => {
    expect(badgeValue(0, 0)).toEqual({ text: "no independent buyers", color: "#9f9f9f" });
    expect(badgeValue(1, 1).color).toBe("#dfb317");
    expect(badgeValue(2, 5)).toEqual({ text: "2 of 5 independent", color: "#4c1" });
    expect(badgeValue(0, 3).color).toBe("#fe7d37");
  });

  it("is a well-formed svg with the value in it", () => {
    const svg = badgeSvg(2, 5);
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain("2 of 5 independent");
    expect(svg.trim().endsWith("</svg>")).toBe(true);
  });
});
