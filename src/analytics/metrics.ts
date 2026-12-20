import type { LedgerEvent } from "../types.js";
import { addDays, buildCohorts, utcDay, type CohortRow } from "./cohorts.js";

export type { CohortRow } from "./cohorts.js";

export interface MetricsOptions {
  nowMs: number;
  includeSimulated: boolean;
  days?: number;
}

export interface DayPoint {
  day: string;
  revenueUsd: number;
  payments: number;
  activeAgents: number;
  newAgents: number;
}

export interface RouteRow {
  route: string;
  payments: number;
  revenueUsd: number;
  uniqueAgents: number;
  repeatAgents: number;
}

export interface AgentRow {
  agentId: string;
  payments: number;
  spendUsd: number;
  firstDay: string;
  lastDay: string;
  activeDays: number;
}

export interface BuyerGovernance {
  allowed: number;
  denied: number;
  failed: number;
  blockedUsd: number;
  byDenyCode: { code: string; count: number; usd: number }[];
  byAgent: { agentId: string; allowed: number; denied: number; spentUsd: number }[];
}

export interface Metrics {
  generatedAt: number;
  totals: {
    revenueUsd: number;
    payments: number;
    uniqueAgents: number;
    liveCount: number;
    simulatedCount: number;
  };
  repeat: {
    definition: string;
    repeatAgents: number;
    repeatRatePct: number;
    returningNextDayPct: number | null;
    medianPaymentsPerAgent: number;
  };
  daily: DayPoint[];
  routes: RouteRow[];
  agents: AgentRow[];
  cohorts: CohortRow[];
  governance: BuyerGovernance;
  recent: LedgerEvent[];
}

export const REPEAT_DEFINITION =
  "Repeat agent = an agent that paid at least 2 times on at least 2 different UTC days.";

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function median(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export function computeMetrics(events: LedgerEvent[], opts: MetricsOptions): Metrics {
  const days = opts.days ?? 14;
  const nowMs = opts.nowMs;

  const liveCount = events.filter((e) => e.source === "live").length;
  const simulatedCount = events.filter((e) => e.source === "simulated").length;

  const included = opts.includeSimulated
    ? events
    : events.filter((e) => e.source !== "simulated");

  const sellerSettled = included.filter(
    (e) => e.role === "seller" && e.type === "settled",
  );
  const buyerEvents = included.filter((e) => e.role === "buyer");

  // Per-agent seller aggregates.
  interface AgentAgg {
    payments: number;
    spendUsd: number;
    days: Set<string>;
    firstDay: string;
    lastDay: string;
  }
  const agentAgg = new Map<string, AgentAgg>();
  for (const event of sellerSettled) {
    const day = utcDay(event.ts);
    let agg = agentAgg.get(event.agentId);
    if (!agg) {
      agg = {
        payments: 0,
        spendUsd: 0,
        days: new Set(),
        firstDay: day,
        lastDay: day,
      };
      agentAgg.set(event.agentId, agg);
    }
    agg.payments += 1;
    agg.spendUsd += event.amountUsd;
    agg.days.add(day);
    if (day < agg.firstDay) agg.firstDay = day;
    if (day > agg.lastDay) agg.lastDay = day;
  }

  const revenueUsd = sellerSettled.reduce((sum, e) => sum + e.amountUsd, 0);
  const uniqueAgents = agentAgg.size;

  const repeatAgents = [...agentAgg.values()].filter(
    (agg) => agg.payments >= 2 && agg.days.size >= 2,
  ).length;
  const repeatRatePct =
    uniqueAgents === 0 ? 0 : round1((repeatAgents / uniqueAgents) * 100);

  // Returning next day or later, among agents first seen at least 1 day ago.
  const today = utcDay(nowMs);
  const eligible = [...agentAgg.values()].filter(
    (agg) => agg.firstDay < today,
  );
  let returningNextDayPct: number | null = null;
  if (eligible.length > 0) {
    const returned = eligible.filter((agg) =>
      [...agg.days].some((day) => day > agg.firstDay),
    ).length;
    returningNextDayPct = round1((returned / eligible.length) * 100);
  }

  const medianPaymentsPerAgent = median(
    [...agentAgg.values()].map((agg) => agg.payments),
  );

  // Daily series, zero-filled, oldest first.
  const daily: DayPoint[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const day = addDays(today, -offset);
    const dayEvents = sellerSettled.filter((e) => utcDay(e.ts) === day);
    const active = new Set(dayEvents.map((e) => e.agentId));
    let newAgents = 0;
    for (const agg of agentAgg.values()) {
      if (agg.firstDay === day) {
        newAgents += 1;
      }
    }
    daily.push({
      day,
      revenueUsd: dayEvents.reduce((sum, e) => sum + e.amountUsd, 0),
      payments: dayEvents.length,
      activeAgents: active.size,
      newAgents,
    });
  }

  // Routes.
  interface RouteAgg {
    payments: number;
    revenueUsd: number;
    agents: Map<string, { payments: number; days: Set<string> }>;
  }
  const routeAgg = new Map<string, RouteAgg>();
  for (const event of sellerSettled) {
    const route = event.route ?? `${event.method} ${safePath(event.url)}`;
    let agg = routeAgg.get(route);
    if (!agg) {
      agg = { payments: 0, revenueUsd: 0, agents: new Map() };
      routeAgg.set(route, agg);
    }
    agg.payments += 1;
    agg.revenueUsd += event.amountUsd;
    let agent = agg.agents.get(event.agentId);
    if (!agent) {
      agent = { payments: 0, days: new Set() };
      agg.agents.set(event.agentId, agent);
    }
    agent.payments += 1;
    agent.days.add(utcDay(event.ts));
  }
  const routes: RouteRow[] = [...routeAgg.entries()]
    .map(([route, agg]) => ({
      route,
      payments: agg.payments,
      revenueUsd: agg.revenueUsd,
      uniqueAgents: agg.agents.size,
      repeatAgents: [...agg.agents.values()].filter(
        (a) => a.payments >= 2 && a.days.size >= 2,
      ).length,
    }))
    .sort((a, b) => b.revenueUsd - a.revenueUsd);

  const agents: AgentRow[] = [...agentAgg.entries()]
    .map(([agentId, agg]) => ({
      agentId,
      payments: agg.payments,
      spendUsd: agg.spendUsd,
      firstDay: agg.firstDay,
      lastDay: agg.lastDay,
      activeDays: agg.days.size,
    }))
    .sort((a, b) => b.spendUsd - a.spendUsd)
    .slice(0, 20);

  // Buyer governance.
  const deniedEvents = buyerEvents.filter((e) => e.type === "denied");
  const byCode = new Map<string, { count: number; usd: number }>();
  for (const event of deniedEvents) {
    const code = event.denyCode ?? "UNKNOWN";
    const row = byCode.get(code) ?? { count: 0, usd: 0 };
    row.count += 1;
    row.usd += event.amountUsd;
    byCode.set(code, row);
  }

  const failedRefIds = new Set(
    buyerEvents
      .filter((e) => e.type === "failed" && e.refId !== undefined)
      .map((e) => e.refId as string),
  );
  const govByAgent = new Map<
    string,
    { allowed: number; denied: number; spentUsd: number }
  >();
  for (const event of buyerEvents) {
    let row = govByAgent.get(event.agentId);
    if (!row) {
      row = { allowed: 0, denied: 0, spentUsd: 0 };
      govByAgent.set(event.agentId, row);
    }
    if (event.type === "allowed") {
      row.allowed += 1;
      if (!failedRefIds.has(event.id)) {
        row.spentUsd += event.amountUsd;
      }
    } else if (event.type === "denied") {
      row.denied += 1;
    }
  }

  const governance: BuyerGovernance = {
    allowed: buyerEvents.filter((e) => e.type === "allowed").length,
    denied: deniedEvents.length,
    failed: buyerEvents.filter((e) => e.type === "failed").length,
    blockedUsd: deniedEvents.reduce((sum, e) => sum + e.amountUsd, 0),
    byDenyCode: [...byCode.entries()]
      .map(([code, row]) => ({ code, count: row.count, usd: row.usd }))
      .sort((a, b) => b.count - a.count),
    byAgent: [...govByAgent.entries()]
      .map(([agentId, row]) => ({ agentId, ...row }))
      .sort((a, b) => b.spentUsd - a.spentUsd),
  };

  const recent = [...included].sort((a, b) => b.ts - a.ts).slice(0, 50);

  return {
    generatedAt: nowMs,
    totals: {
      revenueUsd,
      payments: sellerSettled.length,
      uniqueAgents,
      liveCount,
      simulatedCount,
    },
    repeat: {
      definition: REPEAT_DEFINITION,
      repeatAgents,
      repeatRatePct,
      returningNextDayPct,
      medianPaymentsPerAgent,
    },
    daily,
    routes,
    agents,
    cohorts: buildCohorts(sellerSettled, nowMs, days),
    governance,
    recent,
  };
}

function safePath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}
