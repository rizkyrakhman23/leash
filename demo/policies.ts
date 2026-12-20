import type { LeashPolicy } from "../src/index.js";

/**
 * Thrifty research agent: small per-payment cap, a modest daily budget,
 * a per-host burst cap, a rate limit, and a host allow-list so it can only
 * ever pay the demo seller.
 */
export const researchBotPolicy: LeashPolicy = {
  version: 1,
  perPaymentMaxUsd: 0.05,
  limits: [
    { window: "day", maxUsd: 0.5, scope: "agent" },
    { window: "minute", maxUsd: 0.1, scope: "host" },
  ],
  maxPaymentsPerMinute: 20,
  allowHosts: ["localhost:4021"],
};

/**
 * Greedy scraper: same shape as the research bot but a tiny daily cap of
 * $0.03, so its back-to-back quote calls hit WINDOW_LIMIT quickly.
 */
export const scraperBotPolicy: LeashPolicy = {
  version: 1,
  perPaymentMaxUsd: 0.05,
  limits: [
    { window: "day", maxUsd: 0.03, scope: "agent" },
    { window: "minute", maxUsd: 0.1, scope: "host" },
  ],
  maxPaymentsPerMinute: 20,
  allowHosts: ["localhost:4021"],
};

/**
 * Rogue agent: a $0.02 per-payment cap blocks the expensive premium route
 * with PER_PAYMENT_MAX, and the host allow-list blocks the shady seller on
 * port 4022 with HOST_NOT_ALLOWED.
 */
export const rogueBotPolicy: LeashPolicy = {
  version: 1,
  allowHosts: ["localhost:4021"],
  perPaymentMaxUsd: 0.02,
};
