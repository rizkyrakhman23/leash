import { WINDOW_MS } from "../constants.js";
import type {
  Decision,
  DenyCode,
  LedgerEvent,
  LeashPolicy,
  PaymentIntent,
  PolicyContext,
} from "../types.js";
import { formatUsd } from "./money.js";
import { countAllowed, netSpendUsd } from "./window.js";

const EPSILON = 1e-9;

function deny(code: DenyCode, rule: string, message: string): Decision {
  return { allow: false, code, rule, message };
}

export function hostMatches(pattern: string, host: string): boolean {
  const p = pattern.trim().toLowerCase();
  const h = host.trim().toLowerCase();
  if (p.startsWith("*.")) {
    const suffix = p.slice(1); // ".example.com"
    return h.length > suffix.length && h.endsWith(suffix);
  }
  return p === h;
}

function matchesAnyHost(patterns: string[], host: string): boolean {
  return patterns.some((pattern) => hostMatches(pattern, host));
}

/** Maximum lifetime spend allowed by the solvency rule. */
export function solvencyCapUsd(policy: LeashPolicy, revenueUsd: number): number {
  if (policy.solvency === undefined) {
    return Number.POSITIVE_INFINITY;
  }
  return policy.solvency.seedFloatUsd + policy.solvency.maxSpendRatio * Math.max(0, revenueUsd);
}

/** How much more the agent may spend right now under the solvency rule. */
export function solvencyHeadroomUsd(
  policy: LeashPolicy,
  history: LedgerEvent[],
  revenueUsd: number,
): number {
  const spent = netSpendUsd(history, Number.NEGATIVE_INFINITY);
  return solvencyCapUsd(policy, revenueUsd) - spent;
}

/**
 * Pure policy evaluation. `history` is the buyer's own events for this
 * agent, already filtered by the caller. Time comes from `intent.nowMs`;
 * this function does no I/O and never reads the clock.
 */
export function evaluatePolicy(
  policy: LeashPolicy,
  intent: PaymentIntent,
  history: LedgerEvent[],
  ctx: PolicyContext = {},
): Decision {
  const checked: string[] = [];
  const amount = intent.amountUsd;

  // 1. Kill switch.
  if (policy.killSwitch) {
    return deny(
      "KILL_SWITCH",
      "killSwitch",
      `Kill switch is on: payment of ${formatUsd(amount)} to ${intent.host} blocked`,
    );
  }
  checked.push("killSwitch");

  // 2. Network allow-list.
  if (policy.allowNetworks !== undefined) {
    if (!policy.allowNetworks.includes(intent.network)) {
      return deny(
        "NETWORK_NOT_ALLOWED",
        "allowNetworks",
        `Network ${intent.network} is not allowed (allowed: ${policy.allowNetworks.join(", ") || "none"})`,
      );
    }
    checked.push("allowNetworks");
  }

  // 3. Asset must be priced in USD.
  if (!Number.isFinite(amount) || amount < 0) {
    return deny(
      "ASSET_NOT_PRICED",
      "assetPriced",
      `Asset ${intent.asset} has no USD price Leash can enforce (amountAtomic ${intent.amountAtomic})`,
    );
  }
  checked.push("assetPriced");

  // 4. Host deny-list, then allow-list.
  if (policy.denyHosts !== undefined) {
    if (matchesAnyHost(policy.denyHosts, intent.host)) {
      return deny(
        "HOST_DENIED",
        "denyHosts",
        `Host ${intent.host} is on the deny list`,
      );
    }
    checked.push("denyHosts");
  }
  if (policy.allowHosts !== undefined) {
    if (!matchesAnyHost(policy.allowHosts, intent.host)) {
      return deny(
        "HOST_NOT_ALLOWED",
        "allowHosts",
        `Host ${intent.host} is not on the allow list (${policy.allowHosts.join(", ") || "empty"})`,
      );
    }
    checked.push("allowHosts");
  }

  // 5. Payee deny-list, then allow-list.
  if (policy.denyPayTo !== undefined) {
    if (policy.denyPayTo.includes(intent.payTo)) {
      return deny(
        "PAYTO_DENIED",
        "denyPayTo",
        `Payee ${intent.payTo} is on the deny list`,
      );
    }
    checked.push("denyPayTo");
  }
  if (policy.allowPayTo !== undefined) {
    if (!policy.allowPayTo.includes(intent.payTo)) {
      return deny(
        "PAYTO_NOT_ALLOWED",
        "allowPayTo",
        `Payee ${intent.payTo} is not on the allow list (${policy.allowPayTo.length} allowed)`,
      );
    }
    checked.push("allowPayTo");
  }

  // 6. Per-payment maximum.
  if (policy.perPaymentMaxUsd !== undefined) {
    if (amount > policy.perPaymentMaxUsd + EPSILON) {
      return deny(
        "PER_PAYMENT_MAX",
        "perPaymentMaxUsd",
        `Payment ${formatUsd(amount)} exceeds the per-payment max ${formatUsd(policy.perPaymentMaxUsd)}`,
      );
    }
    checked.push("perPaymentMaxUsd");
  }

  // 7. Rate limit: allowed payments in the last 60 seconds.
  if (policy.maxPaymentsPerMinute !== undefined) {
    const recent = countAllowed(history, intent.nowMs - WINDOW_MS.minute);
    if (recent >= policy.maxPaymentsPerMinute) {
      return deny(
        "RATE_LIMIT",
        "maxPaymentsPerMinute",
        `Rate limit reached: ${recent} payments in the last minute (max ${policy.maxPaymentsPerMinute})`,
      );
    }
    checked.push("maxPaymentsPerMinute");
  }

  // 8. Lifetime budget over all history.
  if (policy.lifetimeBudgetUsd !== undefined) {
    const spent = netSpendUsd(history, Number.NEGATIVE_INFINITY);
    if (spent + amount > policy.lifetimeBudgetUsd + EPSILON) {
      return deny(
        "LIFETIME_BUDGET",
        "lifetimeBudgetUsd",
        `Lifetime budget ${formatUsd(policy.lifetimeBudgetUsd)} would be exceeded: spent ${formatUsd(spent)} + ${formatUsd(amount)}`,
      );
    }
    checked.push("lifetimeBudgetUsd");
  }

  // 8b. Solvency: spend is capped by what the agent has earned.
  if (policy.solvency !== undefined) {
    const spent = netSpendUsd(history, Number.NEGATIVE_INFINITY);
    const cap = solvencyCapUsd(policy, ctx.revenueUsd ?? 0);
    if (spent + amount > cap + EPSILON) {
      return deny(
        "INSOLVENT",
        "solvency",
        `Solvency cap ${formatUsd(cap)} (float ${formatUsd(policy.solvency.seedFloatUsd)} + ${policy.solvency.maxSpendRatio * 100}% of revenue ${formatUsd(ctx.revenueUsd ?? 0)}) would be exceeded: spent ${formatUsd(spent)} + ${formatUsd(amount)}`,
      );
    }
    checked.push("solvency");
  }

  // 9. Rolling window limits.
  if (policy.limits !== undefined) {
    for (const limit of policy.limits) {
      const rule = `limits:${limit.window}:${limit.scope}`;
      const sinceMs = intent.nowMs - WINDOW_MS[limit.window];
      const match =
        limit.scope === "host"
          ? (event: LedgerEvent) => event.host.toLowerCase() === intent.host.toLowerCase()
          : limit.scope === "payTo"
            ? (event: LedgerEvent) => event.payTo === intent.payTo
            : undefined;
      const spent = netSpendUsd(history, sinceMs, match);
      if (spent + amount > limit.maxUsd + EPSILON) {
        const scopeLabel =
          limit.scope === "host"
            ? ` for host ${intent.host}`
            : limit.scope === "payTo"
              ? ` for payee ${intent.payTo}`
              : "";
        return deny(
          "WINDOW_LIMIT",
          rule,
          `${limit.window} cap ${formatUsd(limit.maxUsd)}${scopeLabel} would be exceeded: spent ${formatUsd(spent)} + ${formatUsd(amount)}`,
        );
      }
      checked.push(rule);
    }
  }

  // 10. Approval threshold. The buyer layer may override with approve().
  if (policy.approvalAboveUsd !== undefined) {
    if (amount > policy.approvalAboveUsd + EPSILON) {
      return deny(
        "NEEDS_APPROVAL",
        "approvalAboveUsd",
        `Payment ${formatUsd(amount)} is above the approval threshold ${formatUsd(policy.approvalAboveUsd)} and needs approval`,
      );
    }
    checked.push("approvalAboveUsd");
  }

  return { allow: true, checked };
}
