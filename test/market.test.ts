import { describe, expect, it } from "vitest";
import {
  composeMarketNote,
  fetchXlmUsdcQuote,
  quoteFromOrderBook,
  summarizeTrades,
  summarizeX402,
} from "../src/orbit/market.js";

// Shapes copied from real Horizon mainnet answers of 23 Dec 2026.
const BOOK = {
  bids: [
    { price: "0.1125209", amount: "4995.0000000" },
    { price: "0.1125067", amount: "2.2501340" },
  ],
  asks: [
    { price: "0.1126450", amount: "8.5467122" },
    { price: "0.1126731", amount: "999.0000000" },
  ],
};

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-22T06:00:00Z");
function bucket(i: number, open: string, close: string, high: string, low: string, trades: number) {
  return {
    timestamp: String(T0 + i * HOUR),
    trade_count: String(trades),
    base_volume: "1000.0000000",
    counter_volume: "110.0000000",
    avg: close,
    high,
    low,
    open,
    close,
  };
}

const LATEST = {
  generatedAt: "2026-12-23T02:16:20.501Z",
  totals: { payments: 4420, volumeUsd: 12.92, sellers: 45, firstDay: "2026-03-06" },
  daily: [
    { day: "2026-12-10", payments: 121, volumeUsd: 0.0168 },
    { day: "2026-12-17", payments: 1, volumeUsd: 0.001 },
    { day: "2026-12-20", payments: 4, volumeUsd: 0.015 },
    { day: "2026-12-21", payments: 14, volumeUsd: 0.097 },
    { day: "2026-12-23", payments: 1, volumeUsd: 0.002 },
  ],
};

describe("market data for Orbit Analyst", () => {
  it("reads the best bid and ask of the XLM/USDC order book", () => {
    const q = quoteFromOrderBook(BOOK);
    expect(q.pair).toBe("XLM/USDC");
    expect(q.bid).toBe(0.1125209);
    expect(q.ask).toBe(0.112645);
    expect(q.mid).toBeCloseTo(0.11258295, 8);
    expect(q.spreadPct).toBeCloseTo(0.11, 2);
  });

  it("refuses an empty or crossed order book instead of inventing a price", () => {
    expect(() => quoteFromOrderBook({ bids: [], asks: BOOK.asks })).toThrow(/empty/);
    expect(() =>
      quoteFromOrderBook({ bids: [{ price: "0.2", amount: "1" }], asks: [{ price: "0.1", amount: "1" }] }),
    ).toThrow(/crossed/);
  });

  it("summarizes 24 hourly trade buckets", () => {
    const d = summarizeTrades([
      bucket(0, "0.1100000", "0.1105000", "0.1110000", "0.1095000", 10),
      bucket(1, "0.1105000", "0.1120000", "0.1130000", "0.1100000", 20),
      bucket(2, "0.1120000", "0.1111000", "0.1125000", "0.1090000", 30),
    ]);
    expect(d).not.toBeNull();
    expect(d!.open).toBe(0.11);
    expect(d!.close).toBe(0.1111);
    expect(d!.changePct).toBe(1);
    expect(d!.high).toBe(0.113);
    expect(d!.low).toBe(0.109);
    expect(d!.trades).toBe(60);
    expect(d!.volumeXlm).toBe(3000);
    expect(d!.volumeUsdc).toBe(330);
    expect(d!.from).toBe(T0);
    expect(d!.to).toBe(T0 + 3 * HOUR);
    expect(summarizeTrades([])).toBeNull();
  });

  it("counts x402 settlements in the last seven UTC days of the live report", () => {
    const a = summarizeX402(LATEST, 7, Date.parse("2026-12-23T12:00:00Z"));
    expect(a.from).toBe("2026-12-17");
    expect(a.to).toBe("2026-12-23");
    expect(a.payments).toBe(20);
    expect(a.volumeUsd).toBeCloseTo(0.115, 6);
    expect(a.activeDays).toBe(4);
    expect(a.totalPayments).toBe(4420);
    expect(a.asOf).toBe(LATEST.generatedAt);
  });

  it("writes a note only from the numbers it was given", () => {
    const note = composeMarketNote({
      topic: "agent payments on Stellar",
      quote: quoteFromOrderBook(BOOK),
      day: summarizeTrades([bucket(0, "0.1100000", "0.1111000", "0.1130000", "0.1090000", 60)])!,
      x402: summarizeX402(LATEST, 7, Date.parse("2026-12-23T12:00:00Z")),
      nowMs: Date.parse("2026-12-23T12:00:00Z"),
    });
    expect(note.summary).toContain("0.1126 USDC");
    expect(note.summary).toContain("+1.00% over 24 h");
    expect(note.summary).toContain("20 x402 settlements worth $0.115");
    expect(note.summary).toContain("4,420 since 2026-03-06");
    expect(note.sources.length).toBe(3);
  });

  it("fails loudly when Horizon does not answer, so no buyer is charged for nothing", async () => {
    const down = async () => new Response("unavailable", { status: 503 });
    await expect(fetchXlmUsdcQuote("https://horizon.example", down as typeof fetch)).rejects.toThrow(/503/);
  });
});
