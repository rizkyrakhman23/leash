import { WINDOW_MS } from "../constants.js";
import type { LedgerEvent, WindowName } from "../types.js";

export type EventMatch = (event: LedgerEvent) => boolean;

function allowedInWindow(
  events: LedgerEvent[],
  sinceMs: number,
  match?: EventMatch,
): LedgerEvent[] {
  return events.filter(
    (event) =>
      event.type === "allowed" &&
      event.ts >= sinceMs &&
      (match === undefined || match(event)),
  );
}

function refundedIds(events: LedgerEvent[], allowed: LedgerEvent[]): Set<string> {
  const allowedIds = new Set(allowed.map((event) => event.id));
  const refunded = new Set<string>();
  for (const event of events) {
    if (
      event.type === "failed" &&
      event.refId !== undefined &&
      allowedIds.has(event.refId)
    ) {
      refunded.add(event.refId);
    }
  }
  return refunded;
}

/**
 * Net spend in USD since `sinceMs`, using the spend accounting rule:
 * sum of `allowed` events minus the `allowed` events that a `failed`
 * event points back at via `refId`. `settled` and `denied` never count.
 */
export function netSpendUsd(
  events: LedgerEvent[],
  sinceMs: number,
  match?: EventMatch,
): number {
  const allowed = allowedInWindow(events, sinceMs, match);
  const refunded = refundedIds(events, allowed);
  let total = 0;
  for (const event of allowed) {
    if (!refunded.has(event.id)) {
      total += event.amountUsd;
    }
  }
  return total;
}

/** Number of allowed payments since `sinceMs`, excluding refunded failures. */
export function countAllowed(
  events: LedgerEvent[],
  sinceMs: number,
  match?: EventMatch,
): number {
  const allowed = allowedInWindow(events, sinceMs, match);
  const refunded = refundedIds(events, allowed);
  return allowed.filter((event) => !refunded.has(event.id)).length;
}

/** Net spend inside the rolling window that ends at `nowMs`. */
export function spendInWindow(
  events: LedgerEvent[],
  nowMs: number,
  window: WindowName,
  match?: EventMatch,
): number {
  return netSpendUsd(events, nowMs - WINDOW_MS[window], match);
}
