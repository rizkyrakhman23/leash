import { x402Client, x402HTTPClient } from "@x402/core/client";
import { decodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequired } from "@x402/core/types";
import {
  PAYMENT_IDENTIFIER,
  extractPaymentIdentifier,
  generatePaymentId,
  isPaymentIdentifierExtension,
} from "@x402/extensions/payment-identifier";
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

/**
 * What it takes to send the same signed payment again: its payment id and the exact headers that
 * carried it. Present only when the seller declared the payment-identifier extension.
 */
export interface ResendInfo {
  paymentId: string;
  headers: Record<string, string>;
}

export interface BuyerHooks {
  /** Return { abort: true, reason } to stop the payment. */
  before(p: PaymentContextLite): Promise<void | { abort: true; reason: string }>;
  /** The signed payment payload, once it exists and before it is sent. */
  created?(p: PaymentContextLite, paymentPayload: unknown, resend?: ResendInfo): Promise<void>;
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
  /**
   * Tokens the x402 client may pay in besides its default assets (USDC). The client's own spend
   * controls refuse any other token before a payment is created.
   */
  allowedAssets?: { network: string; asset: string }[];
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

/**
 * The official payment-identifier extension, client side: when a seller declares it, each payment
 * gets a fresh id, so a lost answer can be asked for again with the same signed payment.
 */
export const leashPaymentIdentifier = {
  key: PAYMENT_IDENTIFIER,
  async enrichPaymentPayload(payload: PaymentPayload, required: PaymentRequired): Promise<PaymentPayload> {
    const declared = required.extensions?.[PAYMENT_IDENTIFIER];
    if (!isPaymentIdentifierExtension(declared)) {
      return payload;
    }
    return {
      ...payload,
      extensions: {
        ...payload.extensions,
        [PAYMENT_IDENTIFIER]: { ...declared, info: { ...declared.info, id: generatePaymentId("leash_") } },
      },
    };
  },
};

export const createX402Fetch: CreateX402Fetch = ({ secretKey, network, rpcUrl, hooks, allowedAssets }) => {
  const signer = createEd25519Signer(secretKey, network as Caip2);
  const scheme = new ExactStellarScheme(
    signer,
    rpcUrl ? { url: rpcUrl } : undefined,
  );
  const client = new x402Client().register("stellar:*", scheme).registerExtension(leashPaymentIdentifier);
  const http = new x402HTTPClient(client);
  if (allowedAssets?.length) {
    client.setSpendControls({
      allowedAssets: allowedAssets.map((a) => ({ network: a.network as Caip2, asset: a.asset })),
    });
  }

  client.onBeforePaymentCreation(async (ctx) => {
    return hooks.before(toLite(ctx));
  });

  client.onAfterPaymentCreation(async (ctx) => {
    const paymentId = extractPaymentIdentifier(ctx.paymentPayload);
    await hooks.created?.(
      toLite(ctx),
      ctx.paymentPayload,
      paymentId ? { paymentId, headers: http.encodePaymentSignatureHeader(ctx.paymentPayload) } : undefined,
    );
  });

  client.onPaymentCreationFailure(async (ctx) => {
    await hooks.failed(toLite(ctx), ctx.error);
  });

  return { fetch: wrapFetchWithPayment(fetch, http) };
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
