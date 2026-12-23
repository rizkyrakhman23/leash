import { x402Client } from "@x402/core/client";
import { decodePaymentResponseHeader } from "@x402/core/http";
import { wrapFetchWithPayment } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";

export interface PaymentContextLite {
  url: string;
  method: string;
  network: string;
  asset: string;
  amountAtomic: string;
  payTo: string;
}

export interface BuyerHooks {
  /** Return { abort: true, reason } to stop the payment. */
  before(p: PaymentContextLite): Promise<void | { abort: true; reason: string }>;
  /** The signed payment payload, once it exists and before it is sent. */
  created?(p: PaymentContextLite, paymentPayload: unknown): Promise<void>;
  failed(p: PaymentContextLite, error: Error): Promise<void>;
}

export interface SettleInfo {
  success: boolean;
  txHash?: string;
  payer?: string;
  network?: string;
  errorReason?: string;
}

export interface X402FetchHandle {
  fetch: typeof fetch;
}

export type CreateX402Fetch = (args: {
  secretKey: string;
  network: string;
  rpcUrl?: string;
  hooks: BuyerHooks;
}) => X402FetchHandle;

type Caip2 = `${string}:${string}`;

function toLite(ctx: {
  paymentRequired: { resource?: { url?: string } };
  selectedRequirements: {
    network: string;
    asset: string;
    amount?: string;
    maxAmountRequired?: string;
    payTo: string;
  };
}): PaymentContextLite {
  const req = ctx.selectedRequirements;
  return {
    url: ctx.paymentRequired.resource?.url ?? "",
    method: "GET",
    network: req.network,
    asset: req.asset,
    amountAtomic: req.amount ?? req.maxAmountRequired ?? "0",
    payTo: req.payTo,
  };
}

export const createX402Fetch: CreateX402Fetch = ({ secretKey, network, rpcUrl, hooks }) => {
  const signer = createEd25519Signer(secretKey, network as Caip2);
  const scheme = new ExactStellarScheme(
    signer,
    rpcUrl ? { url: rpcUrl } : undefined,
  );
  const client = new x402Client().register("stellar:*", scheme);

  client.onBeforePaymentCreation(async (ctx) => {
    return hooks.before(toLite(ctx));
  });

  client.onAfterPaymentCreation(async (ctx) => {
    await hooks.created?.(toLite(ctx), ctx.paymentPayload);
  });

  client.onPaymentCreationFailure(async (ctx) => {
    await hooks.failed(toLite(ctx), ctx.error);
  });

  return { fetch: wrapFetchWithPayment(fetch, client) };
};

export function decodeSettleHeader(headers: Headers): SettleInfo | null {
  const raw =
    headers.get("PAYMENT-RESPONSE") ?? headers.get("X-PAYMENT-RESPONSE");
  if (!raw) {
    return null;
  }
  try {
    const decoded = decodePaymentResponseHeader(raw);
    return {
      success: decoded.success,
      txHash: decoded.transaction || undefined,
      payer: decoded.payer,
      network: decoded.network,
      errorReason: decoded.errorReason,
    };
  } catch {
    return null;
  }
}
