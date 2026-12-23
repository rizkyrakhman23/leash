import { Address, TransactionBuilder, xdr } from "@stellar/stellar-sdk";

import { getJson, type HorizonConfig } from "../observatory/chain.js";

/**
 * Did the money move? Asked of the chain before Leash refunds a paid call that failed.
 *
 * An x402 payment on Stellar is a Soroban authorization the agent signs: "move this amount of
 * this token from me to this seller", usable until a given ledger. The facilitator copies that
 * signed authorization unchanged into the transaction it submits. So the chain answers exactly:
 *
 *   paid    a successful transaction carries the agent's signed authorization, byte for byte;
 *   unpaid  the authorization has expired and no transaction carried it.
 *
 * Until one of the two is true, Leash keeps the payment counted as spent.
 */

export interface SignedPayment {
  /** The agent address that signed. */
  payer: string;
  /** Base64 XDR of the signed SorobanAuthorizationEntry. */
  authXdr: string;
  /** Soroban nonce of the authorization; the network accepts each one once. */
  nonce: string;
  /** Last ledger in which the authorization can still be used. */
  expiresAtLedger: number;
}

export type ChainVerdict =
  | { status: "paid"; txHash: string; ledger: number }
  | { status: "unpaid"; latestLedger: number }
  | { status: "unknown"; reason: string };

export type SettlementCheck = (
  payment: SignedPayment,
  hint: { sinceMs: number; txHash?: string },
) => Promise<ChainVerdict>;

function addressCredentials(entry: xdr.SorobanAuthorizationEntry): xdr.SorobanAddressCredentials | null {
  const c = entry.credentials;
  switch (c.type) {
    case "sorobanCredentialsAddress":
      return c.address;
    case "sorobanCredentialsAddressV2":
      return c.addressV2;
    case "sorobanCredentialsAddressWithDelegates":
      return c.addressWithDelegates.addressCredentials;
    default:
      return null;
  }
}

/** The signed authorizations in every InvokeHostFunction operation of an envelope (fee bumps unwrapped). */
function authEntries(envelopeXdr: string, networkPassphrase: string): xdr.SorobanAuthorizationEntry[] {
  const parsed = TransactionBuilder.fromXDR(envelopeXdr, networkPassphrase);
  const tx = "innerTransaction" in parsed ? parsed.innerTransaction : parsed;
  const entries: xdr.SorobanAuthorizationEntry[] = [];
  for (const op of tx.operations) {
    if (op.type === "invokeHostFunction") {
      entries.push(...(op.auth ?? []));
    }
  }
  return entries;
}

/**
 * Reads the authorization the agent signed out of an x402 payment payload
 * (`payload.transaction`, as built by @x402/stellar). Null when it is not one.
 */
export function readSignedPayment(paymentPayload: unknown, networkPassphrase: string): SignedPayment | null {
  const transaction = (paymentPayload as { payload?: { transaction?: unknown } } | undefined)?.payload
    ?.transaction;
  if (typeof transaction !== "string") {
    return null;
  }
  try {
    for (const entry of authEntries(transaction, networkPassphrase)) {
      const creds = addressCredentials(entry);
      if (creds) {
        return {
          payer: Address.fromScAddress(creds.address).toString(),
          authXdr: entry.toXdr("base64"),
          nonce: creds.nonce.toString(),
          expiresAtLedger: creds.signatureExpirationLedger,
        };
      }
    }
  } catch {
    // Not a transaction this network can read.
  }
  return null;
}

/** True when the envelope carries this exact signed authorization. */
export function transactionUsesAuth(envelopeXdr: string, networkPassphrase: string, authXdr: string): boolean {
  try {
    return authEntries(envelopeXdr, networkPassphrase).some((entry) => entry.toXdr("base64") === authXdr);
  } catch {
    return false;
  }
}

interface HorizonTx {
  hash?: string;
  ledger?: number;
  successful?: boolean;
  envelope_xdr?: string;
}

interface HorizonOp {
  type?: string;
  created_at?: string;
  transaction_successful?: boolean;
  transaction?: HorizonTx;
}

export interface HorizonCheckOptions {
  horizonUrl: string;
  networkPassphrase: string;
  fetchImpl?: typeof fetch;
  /** Wait between looks while the authorization can still be used. Default 4 s. */
  pollMs?: number;
  /** Give up and answer "unknown" after this long. Default 10 minutes. */
  maxWaitMs?: number;
  /** Operations this much older than the payment are not looked at. Default 2 minutes. */
  skewMs?: number;
  /** At most this many pages of the payer's operations per look. Default 10. */
  maxPages?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const PAGE = 50;

/**
 * The settlement check over Horizon. It reads the latest ledger Horizon has ingested before it
 * searches, so "not found, and that ledger is past the expiry" proves the authorization was never
 * used: any use would sit in a ledger Horizon had already ingested.
 */
export function horizonSettlementCheck(opts: HorizonCheckOptions): SettlementCheck {
  const cfg: HorizonConfig = { baseUrl: opts.horizonUrl, fetchImpl: opts.fetchImpl };
  const pollMs = opts.pollMs ?? 4000;
  const maxWaitMs = opts.maxWaitMs ?? 600_000;
  const skewMs = opts.skewMs ?? 120_000;
  const maxPages = opts.maxPages ?? 10;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;

  const carries = (tx: HorizonTx | undefined, authXdr: string): boolean =>
    tx?.successful === true &&
    typeof tx.envelope_xdr === "string" &&
    transactionUsesAuth(tx.envelope_xdr, opts.networkPassphrase, authXdr);

  async function searchPayer(payment: SignedPayment, sinceMs: number): Promise<HorizonTx | null> {
    let url: string | null =
      `${opts.horizonUrl}/accounts/${payment.payer}/operations?order=desc&limit=${PAGE}&join=transactions`;
    for (let page = 0; url; page += 1) {
      if (page === maxPages) {
        throw new Error(`more than ${maxPages * PAGE} operations since the payment; not all were searched`);
      }
      const body = await getJson(url, cfg);
      const records: HorizonOp[] = body?._embedded?.records ?? [];
      let reachedOlder = false;
      for (const op of records) {
        const ts = op.created_at ? Date.parse(op.created_at) : Number.NaN;
        if (ts < sinceMs - skewMs) {
          reachedOlder = true;
          break;
        }
        if (op.type === "invoke_host_function" && op.transaction_successful !== false && carries(op.transaction, payment.authXdr)) {
          return op.transaction ?? null;
        }
      }
      const next: string | undefined = body?._links?.next?.href;
      url = !reachedOlder && records.length === PAGE && next ? next : null;
    }
    return null;
  }

  return async (payment, hint) => {
    const started = now();
    let lastError = "";
    for (;;) {
      try {
        const root = await getJson(`${opts.horizonUrl}/`, cfg);
        const latest = Number(root?.history_latest_ledger);
        if (!Number.isFinite(latest)) {
          throw new Error("Horizon did not report its latest ledger");
        }
        if (hint.txHash) {
          const tx: HorizonTx | null = await getJson(`${opts.horizonUrl}/transactions/${hint.txHash}`, cfg);
          if (tx && carries(tx, payment.authXdr)) {
            return { status: "paid", txHash: tx.hash ?? hint.txHash, ledger: Number(tx.ledger) };
          }
        }
        const found = await searchPayer(payment, hint.sinceMs);
        if (found?.hash) {
          return { status: "paid", txHash: found.hash, ledger: Number(found.ledger) };
        }
        if (latest > payment.expiresAtLedger) {
          return { status: "unpaid", latestLedger: latest };
        }
        lastError = "";
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
      if (now() - started + pollMs > maxWaitMs) {
        return {
          status: "unknown",
          reason:
            lastError ||
            `the authorization was still usable (until ledger ${payment.expiresAtLedger}) after ${Math.round(maxWaitMs / 1000)} s`,
        };
      }
      await sleep(pollMs);
    }
  };
}
