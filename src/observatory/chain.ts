import { USDC_DECIMALS } from "../constants.js";

/** One USDC transfer to a seller address that looks like an x402 settlement. */
export interface ChainPayment {
  txHash: string;
  ts: number;
  payer: string;
  payTo: string;
  amountAtomic: string;
  amountUsd: number;
  assetIssuer?: string;
  feeAccount?: string;
  /** True when the transaction has the x402 shape: one invoke op, one transfer, fees paid by a third party. */
  x402Like: boolean;
}

export interface HorizonConfig {
  baseUrl: string;
  fetchImpl?: typeof fetch;
}

export const HORIZON_TESTNET = "https://horizon-testnet.stellar.org";
export const HORIZON_PUBNET = "https://horizon.stellar.org";

export function horizonFor(network: "testnet" | "pubnet"): HorizonConfig {
  return { baseUrl: network === "pubnet" ? HORIZON_PUBNET : HORIZON_TESTNET };
}

interface BalanceChange {
  type?: string;
  from?: string;
  to?: string;
  amount?: string;
  asset_code?: string;
  asset_issuer?: string;
}

export interface HorizonOperation {
  type?: string;
  transaction_hash?: string;
  created_at?: string;
  transaction_successful?: boolean;
  from?: string;
  to?: string;
  amount?: string;
  asset_code?: string;
  asset_issuer?: string;
  asset_balance_changes?: BalanceChange[];
  transaction?: {
    fee_account?: string;
    source_account?: string;
    operation_count?: number;
    successful?: boolean;
  };
  [key: string]: unknown;
}

function amountToAtomic(amount: string): string {
  const [whole, frac = ""] = amount.split(".");
  const padded = (frac + "0".repeat(USDC_DECIMALS)).slice(0, USDC_DECIMALS);
  return (BigInt(whole || "0") * 10n ** BigInt(USDC_DECIMALS) + BigInt(padded || "0")).toString();
}

/**
 * Turn one Horizon operation into a payment to `payTo`, or null when it is not
 * a successful USDC transfer to that address. Pure; no network access.
 */
export function parseOperation(op: HorizonOperation, payTo: string): ChainPayment | null {
  if (op.transaction_successful === false || op.transaction?.successful === false) {
    return null;
  }
  const txHash = op.transaction_hash;
  const ts = op.created_at ? Date.parse(op.created_at) : Number.NaN;
  if (!txHash || !Number.isFinite(ts)) {
    return null;
  }

  // Soroban token transfers (what x402 uses) show up as balance changes.
  if (op.type === "invoke_host_function") {
    const transfers = (op.asset_balance_changes ?? []).filter(
      (c) => c.type === "transfer" && c.asset_code === "USDC",
    );
    const mine = transfers.filter((c) => c.to === payTo && c.from && c.amount);
    if (mine.length !== 1) {
      return null;
    }
    const change = mine[0];
    const payer = change.from as string;
    const feeAccount = op.transaction?.fee_account;
    const x402Like =
      transfers.length === 1 &&
      op.transaction?.operation_count === 1 &&
      feeAccount !== undefined &&
      feeAccount !== payer &&
      // A seller that pays the fee of a transfer to itself is a plain transfer, not a facilitator settlement.
      feeAccount !== payTo;
    const amountAtomic = amountToAtomic(change.amount as string);
    return {
      txHash,
      ts,
      payer,
      payTo,
      amountAtomic,
      amountUsd: Number(amountAtomic) / 10 ** USDC_DECIMALS,
      assetIssuer: change.asset_issuer,
      feeAccount,
      x402Like,
    };
  }

  // Classic payments are real transfers but not x402 settlements.
  if (op.type === "payment" && op.to === payTo && op.asset_code === "USDC" && op.from && op.amount) {
    const amountAtomic = amountToAtomic(op.amount);
    return {
      txHash,
      ts,
      payer: op.from,
      payTo,
      amountAtomic,
      amountUsd: Number(amountAtomic) / 10 ** USDC_DECIMALS,
      assetIssuer: op.asset_issuer,
      feeAccount: op.transaction?.fee_account,
      x402Like: false,
    };
  }
  return null;
}

/** GET a Horizon resource: null on 404, retries on 429 and 5xx, throws on anything else. */
export async function getJson(url: string, cfg: HorizonConfig): Promise<any> {
  const f = cfg.fetchImpl ?? fetch;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await f(url, { headers: { accept: "application/json" } });
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      continue;
    }
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      throw new Error(`Horizon ${res.status} for ${url.split("?")[0]}`);
    }
    return res.json();
  }
  throw new Error("Horizon is rate limiting or unavailable, try again shortly");
}

export interface FetchResult {
  payments: ChainPayment[];
  operationsScanned: number;
  pages: number;
  truncated: boolean;
  accountExists: boolean;
}

/** Page through an account's operations (newest first) and collect transfers to it. */
export async function fetchPaymentsTo(
  address: string,
  cfg: HorizonConfig,
  opts: { maxPages?: number } = {},
): Promise<FetchResult> {
  const maxPages = opts.maxPages ?? 5;
  let url: string | null =
    `${cfg.baseUrl}/accounts/${address}/operations?order=desc&limit=200&join=transactions`;
  const payments: ChainPayment[] = [];
  let operationsScanned = 0;
  let pages = 0;
  let truncated = false;
  let accountExists = true;

  while (url && pages < maxPages) {
    const body = await getJson(url, cfg);
    if (body === null) {
      accountExists = false;
      break;
    }
    const records: HorizonOperation[] = body?._embedded?.records ?? [];
    pages += 1;
    operationsScanned += records.length;
    for (const op of records) {
      const p = parseOperation(op, address);
      if (p) {
        payments.push(p);
      }
    }
    const next: string | undefined = body?._links?.next?.href;
    if (records.length < 200 || !next) {
      url = null;
    } else {
      url = next;
      if (pages >= maxPages) {
        truncated = true;
      }
    }
  }
  return { payments, operationsScanned, pages, truncated, accountExists };
}

/**
 * Who first sent USDC to `payer`? Used to cluster agents that share a funder.
 * Returns undefined when it cannot be determined.
 */
export async function fetchUsdcFunder(
  payer: string,
  cfg: HorizonConfig,
): Promise<string | undefined> {
  const body = await getJson(
    `${cfg.baseUrl}/accounts/${payer}/operations?order=asc&limit=60`,
    cfg,
  );
  const records: HorizonOperation[] = body?._embedded?.records ?? [];
  for (const op of records) {
    if (op.transaction_successful === false) {
      continue;
    }
    if (op.type === "invoke_host_function") {
      const hit = (op.asset_balance_changes ?? []).find(
        (c) => c.type === "transfer" && c.asset_code === "USDC" && c.to === payer && c.from,
      );
      if (hit?.from) {
        return hit.from;
      }
    }
    if (op.type === "payment" && op.to === payer && op.asset_code === "USDC" && op.from) {
      return op.from;
    }
  }
  return undefined;
}
