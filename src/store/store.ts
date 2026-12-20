import type { LedgerEvent, LedgerFilter } from "../types.js";

export type { LedgerStore } from "../types.js";

let counter = 0;

export function newEventId(ts: number): string {
  counter += 1;
  const random = Math.random().toString(36).slice(2, 10);
  return `${ts}-${counter.toString(36)}${random}`;
}

/** Shared filter logic so every store returns identical results. */
export function applyFilter(
  events: LedgerEvent[],
  filter?: LedgerFilter,
): LedgerEvent[] {
  const filtered = events.filter((event) => {
    if (filter === undefined) return true;
    if (filter.sinceMs !== undefined && event.ts < filter.sinceMs) return false;
    if (filter.untilMs !== undefined && event.ts > filter.untilMs) return false;
    if (filter.role !== undefined && event.role !== filter.role) return false;
    if (filter.type !== undefined && event.type !== filter.type) return false;
    if (filter.agentId !== undefined && event.agentId !== filter.agentId) return false;
    if (filter.source !== undefined && event.source !== filter.source) return false;
    return true;
  });
  return filtered.sort((a, b) => a.ts - b.ts);
}
