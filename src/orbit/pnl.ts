import { computeMetrics } from "../analytics/metrics.js";
import { netSpendUsd } from "../core/window.js";
import type { LedgerEvent } from "../types.js";

export interface Edge {
  from: string;
  to: string;
  usd: number;
  count: number;
}

export interface FlowRow {
  ts: number;
  direction: "in" | "out";
  from: string;
  to: string;
  usd: number;
  txHash: string;
  label: string;
}

export interface HourPoint {
  hour: string; // ISO hour, e.g. 2026-12-20T10
  revenueUsd: number;
  costUsd: number;
}

export interface Pnl {
  generatedAt: number;
  analyst: string;
  revenueUsd: number;
  costUsd: number;
  profitUsd: number;
  marginPct: number | null;
  reportsSold: number;
  avgPriceUsd: number | null;
  avgCostPerReportUsd: number | null;
  customers: number;
  repeatCustomers: number;
  repeatRatePct: number;
  edges: Edge[];
  hourly: HourPoint[];
  recent: FlowRow[];
  denied: { count: number; byCode: Record<string, number> };
}

function hourKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 13);
}

/**
 * Profit and loss of a self-funding agent, computed only from its two ledgers.
 * Every revenue and cost row that has a txHash can be checked on the chain.
 */
export function computePnl(
  analyst: string,
  sellerEvents: LedgerEvent[],
  buyerEvents: LedgerEvent[],
  nowMs: number,
  opts: { includeSimulated?: boolean } = {},
): Pnl {
  const keep = (e: LedgerEvent) => opts.includeSimulated || e.source !== "simulated";
  const sales = sellerEvents.filter((e) => keep(e) && e.role === "seller" && e.type === "settled");
  const buys = buyerEvents.filter((e) => keep(e) && e.role === "buyer");

  const revenueUsd = sales.reduce((s, e) => s + e.amountUsd, 0);
  const costUsd = netSpendUsd(buys, Number.NEGATIVE_INFINITY);
  const profitUsd = revenueUsd - costUsd;

  const metrics = computeMetrics(sales, { nowMs, includeSimulated: true, days: 14 });

  const edgeMap = new Map<string, Edge>();
  function addEdge(from: string, to: string, usd: number): void {
    const key = `${from}>${to}`;
    const edge = edgeMap.get(key);
    if (edge) {
      edge.usd += usd;
      edge.count += 1;
    } else {
      edgeMap.set(key, { from, to, usd, count: 1 });
    }
  }
  for (const e of sales) {
    addEdge(e.payer ?? e.agentId, analyst, e.amountUsd);
  }
  const paidUpstream = buys.filter((e) => e.type === "settled" && e.txHash);
  for (const e of paidUpstream) {
    addEdge(analyst, e.payTo, e.amountUsd);
  }

  const hours = new Map<string, HourPoint>();
  function hourPoint(ts: number): HourPoint {
    const key = hourKey(ts);
    let p = hours.get(key);
    if (!p) {
      p = { hour: key, revenueUsd: 0, costUsd: 0 };
      hours.set(key, p);
    }
    return p;
  }
  for (const e of sales) {
    hourPoint(e.ts).revenueUsd += e.amountUsd;
  }
  for (const e of paidUpstream) {
    hourPoint(e.ts).costUsd += e.amountUsd;
  }

  const recent: FlowRow[] = [
    ...sales.map<FlowRow>((e) => ({
      ts: e.ts,
      direction: "in",
      from: e.payer ?? e.agentId,
      to: analyst,
      usd: e.amountUsd,
      txHash: e.txHash ?? "",
      label: e.route ?? e.url,
    })),
    ...paidUpstream.map<FlowRow>((e) => ({
      ts: e.ts,
      direction: "out",
      from: analyst,
      to: e.payTo,
      usd: e.amountUsd,
      txHash: e.txHash ?? "",
      label: new URL(e.url, "http://x").pathname,
    })),
  ]
    .filter((r) => r.txHash)
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 40);

  const deniedEvents = buys.filter((e) => e.type === "denied");
  const byCode: Record<string, number> = {};
  for (const e of deniedEvents) {
    const code = e.denyCode ?? "UNKNOWN";
    byCode[code] = (byCode[code] ?? 0) + 1;
  }

  const reportsSold = sales.length;
  return {
    generatedAt: nowMs,
    analyst,
    revenueUsd,
    costUsd,
    profitUsd,
    marginPct: revenueUsd > 0 ? Math.round((profitUsd / revenueUsd) * 1000) / 10 : null,
    reportsSold,
    avgPriceUsd: reportsSold ? revenueUsd / reportsSold : null,
    avgCostPerReportUsd: reportsSold ? costUsd / reportsSold : null,
    customers: metrics.totals.uniqueAgents,
    repeatCustomers: metrics.repeat.repeatAgents,
    repeatRatePct: metrics.repeat.repeatRatePct,
    edges: [...edgeMap.values()].sort((a, b) => b.usd - a.usd),
    hourly: [...hours.values()].sort((a, b) => a.hour.localeCompare(b.hour)).slice(-48),
    recent,
    denied: { count: deniedEvents.length, byCode },
  };
}
