import type { LedgerEvent } from "../types.js";

export interface CohortRow {
  cohortDay: string;
  size: number;
  retained: { d1: number | null; d3: number | null; d7: number | null };
}

const DAY_MS = 86_400_000;

export function utcDay(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

export function dayStartMs(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`);
}

export function addDays(day: string, days: number): string {
  return utcDay(dayStartMs(day) + days * DAY_MS);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * Cohort retention for seller settled events. A cohort is the set of agents
 * whose first paid day is `cohortDay`; dN is the share (percent) that paid
 * again on exactly cohortDay + N. dN is null until that target day has fully
 * elapsed relative to `nowMs`. Only cohorts whose first day falls inside the
 * last `days` UTC days (ending today) are returned, oldest first.
 */
export function buildCohorts(
  sellerSettled: LedgerEvent[],
  nowMs: number,
  days: number,
): CohortRow[] {
  const firstDayByAgent = new Map<string, string>();
  const paidDaysByAgent = new Map<string, Set<string>>();

  const sorted = [...sellerSettled].sort((a, b) => a.ts - b.ts);
  for (const event of sorted) {
    const day = utcDay(event.ts);
    if (!firstDayByAgent.has(event.agentId)) {
      firstDayByAgent.set(event.agentId, day);
    }
    let paidDays = paidDaysByAgent.get(event.agentId);
    if (!paidDays) {
      paidDays = new Set();
      paidDaysByAgent.set(event.agentId, paidDays);
    }
    paidDays.add(day);
  }

  const windowStartDay = addDays(utcDay(nowMs), -(days - 1));
  const cohorts = new Map<string, string[]>();
  for (const [agentId, firstDay] of firstDayByAgent) {
    if (firstDay < windowStartDay) {
      continue;
    }
    const members = cohorts.get(firstDay) ?? [];
    members.push(agentId);
    cohorts.set(firstDay, members);
  }

  const rows: CohortRow[] = [];
  for (const cohortDay of [...cohorts.keys()].sort()) {
    const members = cohorts.get(cohortDay) ?? [];
    const retention = (offset: number): number | null => {
      const targetDay = addDays(cohortDay, offset);
      const targetEndMs = dayStartMs(targetDay) + DAY_MS;
      if (nowMs < targetEndMs) {
        return null;
      }
      if (members.length === 0) {
        return 0;
      }
      const retained = members.filter((agentId) =>
        paidDaysByAgent.get(agentId)?.has(targetDay),
      ).length;
      return round1((retained / members.length) * 100);
    };
    rows.push({
      cohortDay,
      size: members.length,
      retained: { d1: retention(1), d3: retention(3), d7: retention(7) },
    });
  }
  return rows;
}
