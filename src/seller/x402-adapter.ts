import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { paymentMiddleware } from "@x402/express";
import { PAYMENT_IDENTIFIER, declarePaymentIdentifierExtension } from "@x402/extensions/payment-identifier";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import type { RequestHandler } from "express";

import { withReplay, type ReplayOptions } from "./replay.js";

export interface RouteSpec {
  /** "$0.05" for USDC, or an exact amount of any token contract: { amount: "500000", asset: "C..." }. */
  price: string | { amount: string; asset: string };
  description: string;
}

export interface SettledInfo {
  url: string;
  network: string;
  asset: string;
  amountAtomic: string;
  payTo: string;
  payer?: string;
  txHash?: string;
  success: boolean;
}

type Caip2 = `${string}:${string}`;

export function buildSellerMiddleware(args: {
  network: string;
  payTo: string;
  facilitatorUrl: string;
  ozApiKey?: string;
  routes: Record<string, RouteSpec>;
  onSettled: (s: SettledInfo) => Promise<void>;
  appName?: string;
  /**
   * Paid-response replay (on by default): every route declares the official payment-identifier
   * extension, and a buyer that resends a payment this seller already settled gets the stored
   * response instead of a second charge. `false` turns it off.
   */
  replay?: ReplayOptions | false;
}): RequestHandler {
  const facilitator = new HTTPFacilitatorClient({
    url: args.facilitatorUrl,
    ...(args.ozApiKey
      ? {
          createAuthHeaders: async () => {
            const headers = { Authorization: `Bearer ${args.ozApiKey}` };
            return { verify: headers, settle: headers, supported: headers };
          },
        }
      : {}),
  });

  const resourceServer = new x402ResourceServer(facilitator).register(
    args.network as Caip2,
    new ExactStellarScheme(),
  );

  resourceServer.onAfterSettle(async (ctx) => {
    try {
      await args.onSettled({
        url: ctx.paymentPayload.resource?.url ?? "",
        network: ctx.requirements.network,
        asset: ctx.requirements.asset,
        amountAtomic: ctx.requirements.amount,
        payTo: ctx.requirements.payTo,
        payer: ctx.result.payer,
        txHash: ctx.result.transaction || undefined,
        success: ctx.result.success,
      });
    } catch {
      // Metering must never break a paid response.
    }
  });

  const routeConfig: Record<
    string,
    {
      accepts: { scheme: string; price: RouteSpec["price"]; network: Caip2; payTo: string };
      description: string;
      extensions?: Record<string, unknown>;
    }
  > = {};
  for (const [key, spec] of Object.entries(args.routes)) {
    routeConfig[key] = {
      accepts: {
        scheme: "exact",
        price: spec.price,
        network: args.network as Caip2,
        payTo: args.payTo,
      },
      description: spec.description,
      ...(args.replay === false
        ? {}
        : { extensions: { [PAYMENT_IDENTIFIER]: declarePaymentIdentifierExtension(false) } }),
    };
  }

  const middleware = paymentMiddleware(
    routeConfig,
    resourceServer,
    args.appName ? { appName: args.appName } : undefined,
  ) as RequestHandler;
  return args.replay === false ? middleware : withReplay(middleware, args.replay);
}
