import { AsyncLocalStorage } from "node:async_hooks";

import { Networks } from "@stellar/stellar-sdk";

import { STELLAR_PUBNET, STELLAR_TESTNET } from "../constants.js";
import { atomicToUsd } from "../core/money.js";
import { evaluatePolicy, solvencyHeadroomUsd } from "../core/policy.js";
import { countAllowed, netSpendUsd } from "../core/window.js";
import { HORIZON_PUBNET, HORIZON_TESTNET } from "../observatory/chain.js";
import { MemoryStore } from "../store/memory-store.js";
import { newEventId } from "../store/store.js";
import type {
  DenyCode,
  EventSource,
  LeashPolicy,
  LedgerEvent,
  LedgerStore,
  PaymentIntent,
} from "../types.js";
import type {
  BuyerHooks,
  CreateX402Fetch,
  PaymentContextLite,
  ResendInfo,
  SettleInfo,
} from "./x402-adapter.js";
import {
  horizonSettlementCheck,
  readSignedPayment,
  type ChainVerdict,
  type SettlementCheck,
  type SignedPayment,
} from "./settlement-check.js";

export interface LeashOptions {
  agentId: string;
  secretKey: string;
  network?: string;
  rpcUrl?: string;
  policy: LeashPolicy;
  store?: LedgerStore;
  approve?: (intent: PaymentIntent) => Promise<boolean>;
  onEvent?: (e: LedgerEvent) => void;
  source?: EventSource;
  /** Revenue this agent has earned as a seller (USD). Feeds the solvency rule. */
  revenue?: () => Promise<number>;
  /**
   * On-chain enforcement. When set, every payment the policy allows is first funded by drawing
   * exactly its amount from the allowance vault contract into the agent wallet. If the contract
   * refuses (per-draw maximum, daily cap, agent revoked, vault empty), the payment is denied.
   * Keep the agent wallet empty of the payment asset so the vault is its only source of funds.
   */
  vault?: VaultFunding;
  /**
   * What happens to a paid call that fails. Default on Stellar: Leash asks the chain (Horizon)
   * whether the agent's signed payment was used. If it was, the payment is recorded as settled with
   * the on-chain hash; it is refunded to the budget only once the signed authorization has expired
   * unused. Until then it counts as spent. `false` refunds at once, as Leash did before 23 Dec 2026.
   */
  chainCheck?: SettlementCheck | false;
  /**
   * Testnet only: token contracts to price at $1 a unit, with 7 decimals like USDC. For a token you
   * issue yourself to stand in for USDC, so a demo needs no USDC faucet (`npm run demo:vault`).
   * Ignored for payments on any other network: there Leash prices only USDC.
   */
  testnetUsdAssets?: string[];
}

export interface VaultFunding {
  /** The token the vault holds (Soroban contract id). Payments in any other asset are denied. */
  asset: string;
  draw: (amountAtomic: string) => Promise<{ txHash: string }>;
  /**
   * Optional: what the agent wallet already holds of the asset. When given, only the shortfall is
   * drawn, so money left by a payment that failed after its draw is used first and never strands.
   * The wallet is filled only by capped vault draws, so the on-chain limit still holds.
   */
  walletBalance?: () => Promise<string>;
}

/** How much to draw from the vault for a payment, given what the wallet already holds. */
export function vaultShortfall(amountAtomic: string, walletAtomic: string | undefined): string {
  const need = BigInt(amountAtomic) - BigInt(walletAtomic ?? "0");
  return need > 0n ? need.toString() : "0";
}

const VAULT_ERRORS: Record<string, string> = {
  "#2": "the vault is not initialised",
  "#3": "invalid amount",
  "#4": "this agent is not active in the vault (revoked or never added)",
  "#5": "above the vault's per-draw maximum",
  "#6": "above the vault's daily cap",
  "#7": "the vault does not hold enough funds",
};

/** Turns a Soroban contract error from the vault into a readable reason. */
export function vaultRefusalReason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const code = /Error\(Contract, (#\d+)\)/.exec(text)?.[1];
  if (code && VAULT_ERRORS[code]) {
    return `The vault contract refused the draw: ${VAULT_ERRORS[code]} (contract error ${code})`;
  }
  return `Vault draw failed, payment blocked: ${text.slice(0, 200)}`;
}

export interface Leash {
  agentId: string;
  fetch: typeof fetch;
  getPolicy(): LeashPolicy;
  setPolicy(p: LeashPolicy): void;
  kill(): void;
  resume(): void;
  /** Remaining spend allowed by the solvency rule (Infinity when no solvency rule is set). */
  solvencyHeadroomUsd(): Promise<number>;
  /** Resolves once every chain check started by a failed paid call has written its outcome. */
  flush(): Promise<void>;
  summary(): Promise<{
    spentTodayUsd: number;
    spentLifetimeUsd: number;
    payments: number;
    denied: number;
  }>;
}

export class LeashDeniedError extends Error {
  code: DenyCode;
  rule: string;
  intent: PaymentIntent;

  constructor(code: DenyCode, rule: string, message: string, intent: PaymentIntent) {
    super(message);
    this.name = "LeashDeniedError";
    this.code = code;
    this.rule = rule;
    this.intent = intent;
  }
}

interface CallContext {
  allowedId?: string;
  intent?: PaymentIntent;
  /** The authorization the agent signed for this call, once the payment payload exists. */
  signed?: SignedPayment;
  /** How to send the same signed payment again, when the seller declared payment ids. */
  resend?: ResendInfo;
  denied?: LeashDeniedError;
  requestUrl: string;
  requestMethod: string;
}

function decodeSettleHeaderLocal(headers: Headers): SettleInfo | null {
  const raw =
    headers.get("PAYMENT-RESPONSE") ?? headers.get("X-PAYMENT-RESPONSE");
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, "base64").toString("utf8"),
    ) as Record<string, unknown>;
    if (typeof parsed.success !== "boolean") {
      return null;
    }
    return {
      success: parsed.success,
      txHash:
        typeof parsed.transaction === "string" && parsed.transaction !== ""
          ? parsed.transaction
          : undefined,
      payer: typeof parsed.payer === "string" ? parsed.payer : undefined,
      network: typeof parsed.network === "string" ? parsed.network : undefined,
      errorReason:
        typeof parsed.errorReason === "string" ? parsed.errorReason : undefined,
    };
  } catch {
    return null;
  }
}

export function createLeash(
  opts: LeashOptions,
  deps?: { createX402Fetch?: CreateX402Fetch; fetch?: typeof fetch },
): Leash {
  const agentId = opts.agentId;
  const network = opts.network ?? STELLAR_TESTNET;
  const store = opts.store ?? new MemoryStore();
  const source = opts.source ?? "live";
  let policy: LeashPolicy = { ...opts.policy };

  const storage = new AsyncLocalStorage<CallContext>();

  const PASSPHRASE: Record<string, string> = {
    [STELLAR_TESTNET]: Networks.TESTNET,
    [STELLAR_PUBNET]: Networks.PUBLIC,
  };
  const HORIZON: Record<string, string> = {
    [STELLAR_TESTNET]: HORIZON_TESTNET,
    [STELLAR_PUBNET]: HORIZON_PUBNET,
  };
  const defaultChecks = new Map<string, SettlementCheck>();
  function checkFor(paymentNetwork: string): SettlementCheck | undefined {
    if (opts.chainCheck === false) {
      return undefined;
    }
    if (opts.chainCheck) {
      return opts.chainCheck;
    }
    const passphrase = PASSPHRASE[paymentNetwork];
    if (!passphrase) {
      return undefined;
    }
    let check = defaultChecks.get(paymentNetwork);
    if (!check) {
      check = horizonSettlementCheck({ horizonUrl: HORIZON[paymentNetwork], networkPassphrase: passphrase });
      defaultChecks.set(paymentNetwork, check);
    }
    return check;
  }
  const pendingChecks = new Set<Promise<void>>();

  // Single in-process mutex: policy check + ledger append are atomic with
  // respect to other calls from this Leash instance, so concurrent payments
  // cannot both pass a budget check against the same history.
  let tail: Promise<unknown> = Promise.resolve();
  function withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = tail.then(fn, fn);
    tail = run.catch(() => undefined);
    return run;
  }

  async function appendEvent(event: LedgerEvent): Promise<void> {
    await store.append(event);
    if (opts.onEvent) {
      try {
        opts.onEvent(event);
      } catch {
        // Listener errors never affect payments.
      }
    }
  }

  function baseEvent(
    intent: PaymentIntent,
    type: LedgerEvent["type"],
  ): LedgerEvent {
    return {
      id: newEventId(Date.now()),
      ts: Date.now(),
      type,
      role: "buyer",
      agentId,
      url: intent.url,
      host: intent.host,
      method: intent.method,
      network: intent.network,
      asset: intent.asset,
      amountAtomic: intent.amountAtomic,
      amountUsd: Number.isFinite(intent.amountUsd) ? intent.amountUsd : 0,
      payTo: intent.payTo,
      source,
    };
  }

  const hooks: BuyerHooks = {
    async before(p: PaymentContextLite) {
      const ctx = storage.getStore();
      const url = p.url || ctx?.requestUrl || "";
      let host = "";
      try {
        host = new URL(url).host;
      } catch {
        host = "";
      }
      const intent: PaymentIntent = {
        agentId,
        url,
        host,
        method: ctx?.requestMethod ?? p.method ?? "GET",
        network: p.network,
        asset: p.asset,
        amountAtomic: p.amountAtomic,
        amountUsd:
          atomicToUsd(
            p.amountAtomic,
            p.asset,
            p.network === STELLAR_TESTNET ? opts.testnetUsdAssets : undefined,
          ) ?? Number.NaN,
        payTo: p.payTo,
        nowMs: Date.now(),
      };
      if (ctx) {
        ctx.intent = intent;
      }

      return withLock(async () => {
        try {
          const history = await store.list({ role: "buyer", agentId });
          const revenueUsd = opts.revenue ? await opts.revenue() : undefined;
          let decision = evaluatePolicy(policy, intent, history, { revenueUsd });
          let approved = false;

          if (
            !decision.allow &&
            decision.code === "NEEDS_APPROVAL" &&
            opts.approve
          ) {
            let ok = false;
            try {
              ok = await opts.approve(intent);
            } catch {
              ok = false;
            }
            if (ok) {
              approved = true;
              decision = { allow: true, checked: ["approvalAboveUsd"] };
            }
          }

          if (!decision.allow) {
            const error = new LeashDeniedError(
              decision.code,
              decision.rule,
              decision.message,
              intent,
            );
            if (ctx) {
              ctx.denied = error;
            }
            await appendEvent({
              ...baseEvent(intent, "denied"),
              denyCode: decision.code,
              message: decision.message,
            });
            return { abort: true as const, reason: `[${decision.code}] ${decision.message}` };
          }

          // On-chain step: the vault contract must agree to fund this exact amount.
          let fundingTxHash: string | undefined;
          if (opts.vault) {
            let refusal: string | undefined;
            if (intent.asset !== opts.vault.asset) {
              refusal = `The vault holds ${opts.vault.asset}; this payment asks for ${intent.asset}.`;
            } else {
              try {
                // A failed balance read only means a larger draw; it never lets a payment skip the vault.
                const held = opts.vault.walletBalance ? await opts.vault.walletBalance().catch(() => "0") : "0";
                const shortfall = vaultShortfall(intent.amountAtomic, held);
                if (shortfall !== "0") {
                  fundingTxHash = (await opts.vault.draw(shortfall)).txHash;
                }
              } catch (error) {
                refusal = vaultRefusalReason(error);
              }
            }
            if (refusal !== undefined) {
              const error = new LeashDeniedError("VAULT_DENIED", "vault", refusal, intent);
              if (ctx) {
                ctx.denied = error;
              }
              await appendEvent({
                ...baseEvent(intent, "denied"),
                denyCode: "VAULT_DENIED",
                message: refusal,
              });
              return { abort: true as const, reason: `[VAULT_DENIED] ${refusal}` };
            }
          }

          const event = baseEvent(intent, "allowed");
          if (approved) {
            event.message = "approved";
          }
          if (fundingTxHash) {
            event.fundingTxHash = fundingTxHash;
          }
          await appendEvent(event);
          if (ctx) {
            ctx.allowedId = event.id;
          }
          return undefined;
        } catch (error) {
          if (error instanceof LeashDeniedError) {
            throw error;
          }
          // Fail closed: never pay when the ledger cannot be written.
          const message = `Ledger store failed, payment blocked: ${
            error instanceof Error ? error.message : String(error)
          }`;
          const denied = new LeashDeniedError(
            "STORE_ERROR",
            "store",
            message,
            intent,
          );
          if (ctx) {
            ctx.denied = denied;
          }
          return { abort: true as const, reason: `[STORE_ERROR] ${message}` };
        }
      });
    },

    async created(p: PaymentContextLite, paymentPayload: unknown, resend?: ResendInfo) {
      const ctx = storage.getStore();
      const passphrase = PASSPHRASE[p.network];
      if (ctx?.allowedId && passphrase) {
        ctx.signed = readSignedPayment(paymentPayload, passphrase) ?? undefined;
      }
      if (ctx?.allowedId) {
        ctx.resend = resend;
      }
    },

    async failed() {
      // The outer fetch wrapper records the failed event with full context.
    },
  };

  let paidFetchPromise: Promise<typeof fetch> | null = null;
  function getPaidFetch(): Promise<typeof fetch> {
    if (!paidFetchPromise) {
      paidFetchPromise = (async () => {
        const create =
          deps?.createX402Fetch ??
          (await import("./x402-adapter.js")).createX402Fetch;
        return create({
          secretKey: opts.secretKey,
          network,
          rpcUrl: opts.rpcUrl,
          hooks,
          ...(opts.testnetUsdAssets?.length
            ? { allowedAssets: opts.testnetUsdAssets.map((asset) => ({ network: STELLAR_TESTNET, asset })) }
            : {}),
        }).fetch;
      })();
    }
    return paidFetchPromise;
  }

  async function recordOutcome(
    ctx: CallContext,
    type: "settled" | "failed",
    settle?: SettleInfo | null,
    message?: string,
  ): Promise<void> {
    if (!ctx.allowedId || !ctx.intent) {
      return;
    }
    const event = baseEvent(ctx.intent, type);
    event.refId = ctx.allowedId;
    if (type === "settled" && settle) {
      event.txHash = settle.txHash;
      event.payer = settle.payer;
    }
    if (message) {
      event.message = message;
    }
    try {
      await appendEvent(event);
    } catch {
      // The payment already happened; a ledger write failure here must not
      // turn a completed HTTP response into an exception for the caller.
    }
  }

  /**
   * A paid call failed. With nothing signed, no money can move: refund now. Otherwise ask the chain,
   * in the background, and write the outcome when it is known; until then the payment counts as
   * spent. If the chain cannot be read, it stays counted.
   */
  async function settleFailure(ctx: CallContext, reason: string, reportedTxHash?: string): Promise<void> {
    const signed = ctx.signed;
    const intent = ctx.intent;
    const check = signed && intent ? checkFor(intent.network) : undefined;
    if (!signed || !intent || !check) {
      await recordOutcome(ctx, "failed", null, reason);
      return;
    }
    const job = (async () => {
      let verdict: ChainVerdict;
      try {
        verdict = await check(signed, { sinceMs: intent.nowMs, txHash: reportedTxHash });
      } catch (error) {
        verdict = { status: "unknown", reason: error instanceof Error ? error.message : String(error) };
      }
      if (verdict.status === "paid") {
        await recordOutcome(
          ctx,
          "settled",
          { success: true, txHash: verdict.txHash, payer: signed.payer },
          `${reason}; the payment is on chain (ledger ${verdict.ledger})`,
        );
      } else if (verdict.status === "unpaid") {
        await recordOutcome(
          ctx,
          "failed",
          null,
          `${reason}; not on chain, and the signed authorization expired at ledger ${signed.expiresAtLedger}`,
        );
      }
    })();
    pendingChecks.add(job);
    void job.finally(() => pendingChecks.delete(job));
  }

  /**
   * The paid answer was lost (a dropped connection, a 402 or a 5xx after paying). Send the same
   * signed payment once more, with its payment id: a seller that settled it replays the answer, and
   * one that did not can settle it now. The chain settles a signed authorization at most once, so
   * this can never pay twice. Returns the paid response, or null.
   */
  async function resendSamePayment(
    ctx: CallContext,
    input: Parameters<typeof fetch>[0],
    init: Parameters<typeof fetch>[1],
    reason: string,
  ): Promise<Response | null> {
    const resend = ctx.resend;
    const body = init?.body;
    const reusable =
      body === undefined ||
      body === null ||
      typeof body === "string" ||
      body instanceof URLSearchParams ||
      body instanceof ArrayBuffer ||
      ArrayBuffer.isView(body);
    if (!resend || !reusable || (input instanceof Request && input.body !== null)) {
      return null;
    }
    const request = new Request(input, init);
    for (const [name, value] of Object.entries(resend.headers)) {
      request.headers.set(name, value);
    }
    let response: Response;
    try {
      response = await (deps?.fetch ?? fetch)(request);
    } catch {
      return null;
    }
    const settle = decodeSettleHeaderLocal(response.headers);
    if (!response.ok || !settle?.success) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const how = response.headers.has("leash-replayed")
      ? "the seller replayed the paid response"
      : "it settled on the resend";
    await recordOutcome(ctx, "settled", settle, `${reason}; sent the same signed payment again (${resend.paymentId}) and ${how}`);
    return response;
  }

  const leashFetch: typeof fetch = async (input, init) => {
    const requestUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const requestMethod =
      init?.method ??
      (typeof input === "object" && "method" in input ? input.method : "GET");
    const ctx: CallContext = { requestUrl, requestMethod };

    return storage.run(ctx, async () => {
      const paidFetch = await getPaidFetch();
      let response: Response;
      try {
        response = await paidFetch(input, init);
      } catch (error) {
        if (ctx.denied) {
          throw ctx.denied;
        }
        if (ctx.allowedId) {
          const reason = error instanceof Error ? error.message : String(error);
          const recovered = await resendSamePayment(ctx, input, init, reason);
          if (recovered) {
            return recovered;
          }
          await settleFailure(ctx, reason);
        }
        throw error;
      }

      if (ctx.denied) {
        throw ctx.denied;
      }

      if (ctx.allowedId) {
        const settle = decodeSettleHeaderLocal(response.headers);
        if (settle?.success) {
          await recordOutcome(ctx, "settled", settle);
        } else if (!response.ok || settle?.success === false) {
          if (response.status === 402 || response.status >= 500) {
            const recovered = await resendSamePayment(ctx, input, init, `HTTP ${response.status}`);
            if (recovered) {
              await response.body?.cancel().catch(() => undefined);
              return recovered;
            }
          }
          await settleFailure(
            ctx,
            settle?.errorReason ? `HTTP ${response.status} (${settle.errorReason})` : `HTTP ${response.status}`,
            settle?.txHash,
          );
        }
      }
      return response;
    });
  };

  return {
    agentId,
    fetch: leashFetch,
    getPolicy() {
      return { ...policy };
    },
    setPolicy(p: LeashPolicy) {
      policy = { ...p };
    },
    kill() {
      policy = { ...policy, killSwitch: true };
    },
    resume() {
      policy = { ...policy, killSwitch: false };
    },
    async flush() {
      while (pendingChecks.size > 0) {
        await Promise.allSettled([...pendingChecks]);
      }
    },
    async solvencyHeadroomUsd() {
      if (policy.solvency === undefined) {
        return Number.POSITIVE_INFINITY;
      }
      const history = await store.list({ role: "buyer", agentId });
      const revenueUsd = opts.revenue ? await opts.revenue() : 0;
      return solvencyHeadroomUsd(policy, history, revenueUsd);
    },
    async summary() {
      const history = await store.list({ role: "buyer", agentId });
      const now = Date.now();
      return {
        spentTodayUsd: netSpendUsd(history, now - 86_400_000),
        spentLifetimeUsd: netSpendUsd(history, Number.NEGATIVE_INFINITY),
        payments: countAllowed(history, Number.NEGATIVE_INFINITY),
        denied: history.filter((event) => event.type === "denied").length,
      };
    },
  };
}
