/**
 * Real market data for Orbit Analyst, read from public sources at no cost:
 * the XLM/USDC order book and trades on the Stellar mainnet DEX (Horizon), and x402
 * settlements on Stellar mainnet from the Leash live report. Nothing here is simulated:
 * when a source does not answer, the functions throw, and the seller answers with an
 * error, so x402 does not settle and the buyer is not charged.
 */

export const HORIZON_PUBNET = "https://horizon.stellar.org";
export const USDC_ISSUER_PUBNET = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
export const LIVE_REPORT_URL = "https://rizkyrakhman23.github.io/leash/live/latest.json";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const TIMEOUT_MS = 10_000;

type Fetch = typeof fetch;

export interface BookQuote {
  pair: "XLM/USDC";
  /** USDC per XLM. */
  bid: number;
  ask: number;
  mid: number;
  spreadPct: number;
}

export interface DaySummary {
  pair: "XLM/USDC";
  /** USDC per XLM. */
  open: number;
  close: number;
  changePct: number;
  high: number;
  low: number;
  volumeXlm: number;
  volumeUsdc: number;
  trades: number;
  /** Start of the first hourly bucket and end of the last, in ms. */
  from: number;
  to: number;
}

export interface X402Activity {
  days: number;
  /** First and last UTC day of the window, inclusive. */
  from: string;
  to: string;
  payments: number;
  volumeUsd: number;
  activeDays: number;
  totalPayments: number;
  totalVolumeUsd: number;
  sellers: number;
  firstDay?: string;
  /** When the live report that these numbers come from was generated. */
  asOf: string;
}

interface OrderBook {
  bids: { price: string; amount: string }[];
  asks: { price: string; amount: string }[];
}

interface TradeBucket {
  timestamp: string;
  trade_count: string;
  base_volume: string;
  counter_volume: string;
  high: string;
  low: string;
  open: string;
  close: string;
}

interface LiveReport {
  generatedAt: string;
  totals: { payments: number; volumeUsd: number; sellers: number; firstDay?: string | null };
  daily: { day: string; payments: number; volumeUsd: number }[];
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

/** Best bid and ask of the XLM/USDC book. Throws on an empty or crossed book. */
export function quoteFromOrderBook(book: OrderBook): BookQuote {
  const bid = Number(book.bids?.[0]?.price);
  const ask = Number(book.asks?.[0]?.price);
  if (!(bid > 0) || !(ask > 0)) {
    throw new Error("The XLM/USDC order book is empty on one side.");
  }
  if (bid > ask) {
    throw new Error("The XLM/USDC order book is crossed; not quoting it.");
  }
  const mid = (bid + ask) / 2;
  return { pair: "XLM/USDC", bid, ask, mid, spreadPct: round(((ask - bid) / mid) * 100, 4) };
}

/** Open, close, range, volume and trade count over hourly buckets, oldest first. */
export function summarizeTrades(records: TradeBucket[]): DaySummary | null {
  if (records.length === 0) {
    return null;
  }
  const sorted = [...records].sort((a, b) => Number(a.timestamp) - Number(b.timestamp));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const open = Number(first.open);
  const close = Number(last.close);
  return {
    pair: "XLM/USDC",
    open,
    close,
    changePct: round((close / open - 1) * 100, 2),
    high: Math.max(...sorted.map((r) => Number(r.high))),
    low: Math.min(...sorted.map((r) => Number(r.low))),
    volumeXlm: round(sorted.reduce((n, r) => n + Number(r.base_volume), 0), 7),
    volumeUsdc: round(sorted.reduce((n, r) => n + Number(r.counter_volume), 0), 7),
    trades: sorted.reduce((n, r) => n + Number(r.trade_count), 0),
    from: Number(first.timestamp),
    to: Number(last.timestamp) + HOUR_MS,
  };
}

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** x402 settlements in the last `days` UTC days (today included), from the live report. */
export function summarizeX402(report: LiveReport, days: number, nowMs: number): X402Activity {
  const to = utcDay(nowMs);
  const from = utcDay(nowMs - (days - 1) * DAY_MS);
  const inWindow = report.daily.filter((d) => d.day >= from && d.day <= to);
  return {
    days,
    from,
    to,
    payments: inWindow.reduce((n, d) => n + d.payments, 0),
    volumeUsd: round(inWindow.reduce((n, d) => n + d.volumeUsd, 0), 4),
    activeDays: inWindow.filter((d) => d.payments > 0).length,
    totalPayments: report.totals.payments,
    totalVolumeUsd: report.totals.volumeUsd,
    sellers: report.totals.sellers,
    ...(report.totals.firstDay ? { firstDay: report.totals.firstDay } : {}),
    asOf: report.generatedAt,
  };
}

const usd = (value: number) => `$${value.toFixed(value < 1 ? 3 : 2)}`;
const signedPct = (value: number) => `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;

/** The note Orbit Analyst sells. Every number in it comes from the three inputs. */
export function composeMarketNote(input: {
  topic: string;
  quote: BookQuote;
  day: DaySummary;
  x402: X402Activity;
  nowMs: number;
}) {
  const { quote, day, x402 } = input;
  const since = x402.firstDay ? `since ${x402.firstDay}` : "in total";
  const summary =
    `XLM trades at ${quote.mid.toFixed(4)} USDC on the Stellar DEX (spread ${quote.spreadPct.toFixed(2)}%), ` +
    `${signedPct(day.changePct)} over 24 h on ${day.trades.toLocaleString("en-US")} trades. ` +
    `Through the Built on Stellar facilitator, mainnet saw ${x402.payments} x402 settlements worth ${usd(x402.volumeUsd)} ` +
    `in the ${x402.days} days to ${x402.to}, and ${x402.totalPayments.toLocaleString("en-US")} ${since}.`;
  return {
    topic: input.topic,
    summary,
    market: { ...quote, day },
    x402,
    sources: [
      "XLM/USDC order book, Stellar mainnet DEX (Horizon /order_book)",
      "XLM/USDC hourly trades over 24 h, Stellar mainnet DEX (Horizon /trade_aggregations)",
      `x402 settlements on Stellar mainnet, Leash live report generated ${x402.asOf}`,
    ],
    ts: input.nowMs,
  };
}

async function getJson(url: string, fetchImpl: Fetch): Promise<unknown> {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "application/json" } });
  if (!res.ok) {
    throw new Error(`${url.split("?")[0]} answered ${res.status}`);
  }
  return res.json();
}

const USDC_COUNTER = `credit_alphanum4&counter_asset_code=USDC&counter_asset_issuer=${USDC_ISSUER_PUBNET}`;

export async function fetchXlmUsdcQuote(horizon = HORIZON_PUBNET, fetchImpl: Fetch = fetch): Promise<BookQuote> {
  const url =
    `${horizon}/order_book?selling_asset_type=native&buying_asset_type=credit_alphanum4` +
    `&buying_asset_code=USDC&buying_asset_issuer=${USDC_ISSUER_PUBNET}&limit=5`;
  return quoteFromOrderBook((await getJson(url, fetchImpl)) as OrderBook);
}

export async function fetchXlmUsdcDay(horizon = HORIZON_PUBNET, nowMs = Date.now(), fetchImpl: Fetch = fetch): Promise<DaySummary> {
  const end = Math.floor(nowMs / HOUR_MS) * HOUR_MS;
  const url =
    `${horizon}/trade_aggregations?base_asset_type=native&counter_asset_type=${USDC_COUNTER}` +
    `&resolution=${HOUR_MS}&start_time=${end - 24 * HOUR_MS}&end_time=${end}&limit=24&order=asc`;
  const body = (await getJson(url, fetchImpl)) as { _embedded?: { records?: TradeBucket[] } };
  const day = summarizeTrades(body._embedded?.records ?? []);
  if (!day) {
    throw new Error("No XLM/USDC trades in the last 24 hours.");
  }
  return day;
}

export async function fetchX402Activity(
  url = LIVE_REPORT_URL,
  days = 7,
  nowMs = Date.now(),
  fetchImpl: Fetch = fetch,
): Promise<X402Activity> {
  return summarizeX402((await getJson(url, fetchImpl)) as LiveReport, days, nowMs);
}
