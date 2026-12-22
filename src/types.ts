export type Network = string; // CAIP-2, e.g. "stellar:testnet" | "stellar:pubnet"
export type WindowName = "minute" | "hour" | "day" | "week" | "month"; // rolling windows
export type LimitScope = "agent" | "host" | "payTo";

export type DenyCode =
  | "KILL_SWITCH" | "PER_PAYMENT_MAX" | "WINDOW_LIMIT" | "LIFETIME_BUDGET"
  | "RATE_LIMIT" | "HOST_NOT_ALLOWED" | "HOST_DENIED"
  | "PAYTO_NOT_ALLOWED" | "PAYTO_DENIED" | "NETWORK_NOT_ALLOWED"
  | "ASSET_NOT_PRICED" | "NEEDS_APPROVAL" | "STORE_ERROR" | "INSOLVENT"
  // The on-chain allowance vault refused to fund the payment.
  | "VAULT_DENIED";

export interface WindowLimit { window: WindowName; maxUsd: number; scope: LimitScope; }

export interface LeashPolicy {
  version: 1;
  killSwitch?: boolean;
  perPaymentMaxUsd?: number;
  lifetimeBudgetUsd?: number;
  limits?: WindowLimit[];
  maxPaymentsPerMinute?: number;
  allowHosts?: string[];   // exact host or "*.example.com"; if set, host must match
  denyHosts?: string[];
  allowPayTo?: string[];   // Stellar G... addresses; if set, payTo must match
  denyPayTo?: string[];
  allowNetworks?: string[];
  approvalAboveUsd?: number; // payments above this need an approve() callback to return true
  /**
   * Solvency rule: lifetime spend may never exceed seedFloatUsd + maxSpendRatio * revenueUsd.
   * An agent that sells a service can only spend what it has earned (plus a small float).
   */
  solvency?: { seedFloatUsd: number; maxSpendRatio: number };
}

/** Facts the policy needs that are not in the buyer's own history. */
export interface PolicyContext {
  /** Revenue earned by this agent as a seller, in USD. Used by the solvency rule. */
  revenueUsd?: number;
}

export interface PaymentIntent {
  agentId: string; url: string; host: string; method: string;
  network: Network; asset: string; amountAtomic: string; amountUsd: number;
  payTo: string; nowMs: number;
}

export type Decision =
  | { allow: true; checked: string[] }
  | { allow: false; code: DenyCode; rule: string; message: string };

export type LedgerEventType = "allowed" | "denied" | "settled" | "failed";
export type EventSource = "live" | "simulated";

export interface LedgerEvent {
  id: string;                 // unique, e.g. `${ts}-${random}`
  refId?: string;             // links settled/failed back to the "allowed" event id
  ts: number;                 // epoch ms
  type: LedgerEventType;
  role: "buyer" | "seller";
  agentId: string;            // buyer: configured agent id. seller: payer G... address
  url: string; host: string; method: string; route?: string; // route = seller route key e.g. "GET /api/report"
  network: Network; asset: string;
  amountAtomic: string; amountUsd: number;
  payTo: string; payer?: string;
  txHash?: string;
  fundingTxHash?: string;     // buyer: the vault draw that funded this payment, when a vault is used
  denyCode?: DenyCode; message?: string;
  source: EventSource;
}

export interface LedgerFilter {
  sinceMs?: number; untilMs?: number;
  role?: "buyer" | "seller"; type?: LedgerEventType;
  agentId?: string; source?: EventSource;
}
export interface LedgerStore {
  append(e: LedgerEvent): Promise<void>;
  list(f?: LedgerFilter): Promise<LedgerEvent[]>;
}
