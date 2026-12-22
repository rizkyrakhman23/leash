// Read x402 settlements straight from a facilitator's own account.
//
// A facilitator pays the network fee of every settlement it submits (as the fee account of a
// fee-bump transaction). Walking that account's transactions therefore lists every payment it
// settled, for every seller, without relying on a third-party seller list and without the
// per-seller scan window of fetchPaymentsTo.
import type { HorizonConfig, HorizonOperation } from "./chain.js";

/** Circle's USDC issuer on Stellar mainnet. Tokens called "USDC" from other issuers are ignored. */
export const USDC_ISSUER_PUBNET = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

/** Fee account of the Built on Stellar (OpenZeppelin Channels) facilitator on mainnet. */
export const BUILT_ON_STELLAR_FEE_ACCOUNT = "GA5SXMFJTUPTZRIEKM6XZLCYOZRMUEE6KGAHL3GXDBG64DYOUIWYIF3M";

export interface FacilitatorTx {
  hash: string;
  ts: number;
  pagingToken: string;
  operationCount: number;
}

export interface Settlement {
  txHash: string;
  ts: number;
  payer: string;
  payTo: string;
  amountAtomic: string;
}

interface HorizonTxRecord {
  hash: string;
  created_at: string;
  paging_token: string;
  operation_count: number;
  fee_account?: string;
  successful?: boolean;
  fee_bump_transaction?: unknown;
}

/** True for a successful fee-bump transaction whose fee this facilitator paid. */
export function isFacilitatorSettlementTx(tx: HorizonTxRecord, feeAccount: string): boolean {
  return tx.fee_bump_transaction !== undefined && tx.fee_account === feeAccount && tx.successful !== false;
}

function toAtomic(amount: string): string {
  const [whole, frac = ""] = amount.split(".");
  return (BigInt(whole) * 10_000_000n + BigInt((frac + "0000000").slice(0, 7))).toString();
}

/**
 * The payment inside a settlement: exactly one successful contract call that moves exactly one
 * USDC amount (of the given issuer) from a payer to a payTo. Anything else is skipped.
 */
export function parseSettlement(ops: HorizonOperation[], tx: Pick<FacilitatorTx, "hash" | "ts">, issuer: string): Settlement | null {
  if (ops.length !== 1) {
    return null;
  }
  const op = ops[0];
  if (op.type !== "invoke_host_function" || op.transaction_successful === false) {
    return null;
  }
  const transfers = (op.asset_balance_changes ?? []).filter((c) => c.type === "transfer");
  if (transfers.length !== 1) {
    return null;
  }
  const t = transfers[0];
  // A payer that is the seller itself is kept on purpose: the Observatory flags it as SELF_PAYMENT.
  if (t.asset_code !== "USDC" || t.asset_issuer !== issuer || !t.from || !t.to || !t.amount) {
    return null;
  }
  return { txHash: tx.hash, ts: tx.ts, payer: t.from, payTo: t.to, amountAtomic: toAtomic(t.amount) };
}

async function getJson(url: string, cfg: HorizonConfig, sleep: (ms: number) => Promise<void>): Promise<any> {
  const f = cfg.fetchImpl ?? fetch;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const res = await f(url, { headers: { accept: "application/json" } });
    if (res.status === 429 || res.status >= 500) {
      await sleep(1500 * (attempt + 1));
      continue;
    }
    if (!res.ok) {
      throw new Error(`Horizon ${res.status} for ${url.split("?")[0]}`);
    }
    return res.json();
  }
  throw new Error(`Horizon kept refusing ${url.split("?")[0]}`);
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Settlement transactions of a facilitator, newest first, stopping at stopAtToken (exclusive).
 * Pages are small on purpose: Horizon refuses large pages for very busy accounts.
 */
export async function fetchFacilitatorTxs(
  feeAccount: string,
  cfg: HorizonConfig,
  opts: { stopAtToken?: string; pageSize?: number; maxPages?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<FacilitatorTx[]> {
  const sleep = opts.sleep ?? realSleep;
  const pageSize = opts.pageSize ?? 20;
  const out: FacilitatorTx[] = [];
  let cursor = "";
  for (let page = 0; page < (opts.maxPages ?? 100_000); page += 1) {
    const url = `${cfg.baseUrl}/accounts/${feeAccount}/transactions?order=desc&limit=${pageSize}${cursor ? `&cursor=${cursor}` : ""}`;
    const body = await getJson(url, cfg, sleep);
    const records: HorizonTxRecord[] = body?._embedded?.records ?? [];
    for (const r of records) {
      if (opts.stopAtToken && r.paging_token === opts.stopAtToken) {
        return out;
      }
      if (isFacilitatorSettlementTx(r, feeAccount)) {
        out.push({ hash: r.hash, ts: Date.parse(r.created_at), pagingToken: r.paging_token, operationCount: r.operation_count });
      }
    }
    if (records.length < pageSize) {
      return out;
    }
    cursor = records[records.length - 1].paging_token;
    await sleep(250);
  }
  return out;
}

/** Fetch and parse the payment inside one settlement transaction. */
export async function fetchSettlement(
  tx: FacilitatorTx,
  cfg: HorizonConfig,
  issuer: string,
  sleep: (ms: number) => Promise<void> = realSleep,
): Promise<Settlement | null> {
  if (tx.operationCount !== 1) {
    return null;
  }
  const body = await getJson(`${cfg.baseUrl}/transactions/${tx.hash}/operations`, cfg, sleep);
  return parseSettlement(body?._embedded?.records ?? [], tx, issuer);
}
